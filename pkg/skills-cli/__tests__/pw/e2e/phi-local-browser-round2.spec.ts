import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { proveBlock } from "../../../src/utils/phi-block";
import { fullChromium, headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";
import { openRig, type Rig, type RigOptions, savedBytes } from "./phi-rig-fixture";

const executablePath = headlessShell();
const full = fullChromium();

const html = (body: string): Response => new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html", "access-control-allow-origin": "*" } });

type Proxy = { port: number; seen: string[]; stop(): void };

function startProxy(): Proxy {
	const seen: string[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			const url = new URL(request.url);
			seen.push(url.host);
			if (url.hostname === "ok.test") {
				if (url.pathname === "/r") return Response.redirect(url.searchParams.get("to") ?? "/", 302);
				return html(`ok ${url.pathname}`);
			}
			return html(`${SECRET}-PROXY`);
		},
	});
	return { port: server.port as number, seen, stop: () => void server.stop(true) };
}

describe.skipIf(executablePath === undefined)("round 2 of the PHI block in dg's own browser (real Chromium)", () => {
	let root: string;
	let sites: Sites;
	let counter = 0;

	beforeAll(async () => {
		root = mkdtempSync(path.join(tmpdir(), "ph2-"));
		sites = await startSites();
	});

	afterAll(() => {
		sites.stop();
		rmSync(root, { recursive: true, force: true });
	});

	const ok = () => `http://ok.localhost:${sites.port}`;
	const settle = (ms = 700) => Bun.sleep(ms);
	const rig = (initial: string[], options: Partial<RigOptions> = {}): Promise<Rig> => openRig(root, counter++, initial, { executable: executablePath as string, ...options });
	const reaches = (seen: string[], host: string): boolean => seen.some((value) => value === host || value.startsWith(`${host}:`) || value.endsWith(`.${host}`) || value.endsWith(`.${host}.`) || value === `${host}.`);

	describe("A: a proxy from the environment and the other spellings of a listed host", () => {
		const CASES: [string, string, string][] = [
			["http://ehr.test", "http://ehr.test./", "ehr.test"],
			["http://ehr.test", "http://a.ehr.test./", "ehr.test"],
			["http://10.9.8.7", "http://[::ffff:10.9.8.7]/", "[::ffff:a09:807]"],
		];

		for (const [entry, target, host] of CASES) {
			test(`entry ${entry}: a redirect to ${target} does not reach the proxy`, async () => {
				const proxy = startProxy();
				const r = await rig([entry], { env: { http_proxy: `http://127.0.0.1:${proxy.port}` } });
				try {
					await r.run("goto", `http://ok.test/r?to=${encodeURIComponent(target)}`);
					await settle();
					expect(reaches(proxy.seen, host)).toBe(false);
				} finally {
					await r.close();
					proxy.stop();
				}
			}, 60_000);
		}

		test("a fetch that follows a redirect to the dotted host does not reach the proxy", async () => {
			const proxy = startProxy();
			const r = await rig(["http://ehr.test"], { env: { http_proxy: `http://127.0.0.1:${proxy.port}` } });
			try {
				await r.run("goto", "http://ok.test/x");
				const reply = await r.run("eval", `fetch("/r?to=" + encodeURIComponent("http://ehr.test./")).then((x) => x.text()).catch((e) => "blocked " + e)`);
				expect(reply).not.toContain(SECRET);
				expect(reaches(proxy.seen, "ehr.test")).toBe(false);
			} finally {
				await r.close();
				proxy.stop();
			}
		}, 60_000);

		test("an entry that is an IPv4-mapped IPv6 address blocks the IPv4 spelling of the same address", async () => {
			sites.reset();
			const r = await rig(["http://[::ffff:7f00:1]"]);
			try {
				await r.run("goto", `${ok()}/c/fetch?to=${encodeURIComponent(`http://127.0.0.1:${sites.listedPort}/file`)}`);
				await settle();
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		const probeBrowser = async (noProxy: string, proxy: Proxy) =>
			chromium.launch({
				executablePath: executablePath as string,
				args: ["--host-resolver-rules=MAP ehr.test ~NOTFOUND,MAP ehr.test. ~NOTFOUND,MAP *.ehr.test ~NOTFOUND,MAP *.ehr.test. ~NOTFOUND,MAP 10.9.8.7 ~NOTFOUND,MAP ::ffff:a09:807 ~NOTFOUND"],
				env: { ...(process.env as Record<string, string>), http_proxy: `http://127.0.0.1:${proxy.port}`, no_proxy: noProxy, NO_PROXY: noProxy },
			});

		test("the probe fails the start when the dotted name goes through a proxy", async () => {
			const proxy = startProxy();
			const browser = await probeBrowser("ehr.test,.ehr.test", proxy);
			try {
				await expect(proveBlock(await browser.newContext(), ["http://ehr.test"])).rejects.toThrow(/proxy/i);
			} finally {
				await browser.close();
				proxy.stop();
			}
		}, 60_000);

		test("the probe fails the start when the mapped IPv6 form of an IPv4 entry goes through a proxy", async () => {
			const proxy = startProxy();
			const browser = await probeBrowser("10.9.8.7", proxy);
			try {
				await expect(proveBlock(await browser.newContext(), ["http://10.9.8.7"])).rejects.toThrow(/proxy/i);
			} finally {
				await browser.close();
				proxy.stop();
			}
		}, 60_000);
	});

	describe.skipIf(full === undefined)("B: the new tab page of the browser", () => {
		const NEW_TAB_PAGES = ["chrome://newtab", "chrome://new-tab-page", "CHROME://NEWTAB", "chrome-untrusted://new-tab-page/"];
		let tiles: ReturnType<typeof Bun.serve>;
		let profile: string;
		const tile = () => `http://ehr.localhost:${tiles.port}`;
		const NAME = "Jane Doe chart";
		const leaksTile = (text: string) => /Jane Doe|ehr\.localhost|\/url:|chrome(?:-untrusted)?:\/\/|Page Title: New Tab|\[New Tab\]/i.test(text);

		beforeAll(async () => {
			tiles = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(`<!doctype html><title>${NAME}</title><h1>${NAME}</h1>`, { headers: { "content-type": "text/html" } }) });
			profile = path.join(root, "ntp-profile");
			mkdirSync(profile, { recursive: true });
			const first = await openRig(root, counter++, [], { executable: full as string, profile });
			for (let visit = 0; visit < 6; visit++) {
				await first.run("goto", `${tile()}/`);
				await first.run("goto", "about:blank");
			}
			await Bun.sleep(1500);
			await first.close();
		}, 90_000);

		afterAll(() => void tiles.stop(true));

		const fullRig = () => openRig(root, counter++, [tile()], { executable: full as string, profile });

		for (const address of NEW_TAB_PAGES) {
			test(`goto ${address} is refused while the list is not empty`, async () => {
				const r = await fullRig();
				try {
					const reply = await r.run("goto", address);
					await settle(1500);
					expect(reply).toMatch(/phi_sites/);
					expect(r.session.ctx.context.pages().some((page) => /new-?tab/i.test(page.url()))).toBe(false);
					expect(leaksTile(await r.run("press", "Tab"))).toBe(false);
				} finally {
					await r.close();
				}
			}, 60_000);

			test(`tab-new ${address} is refused while the list is not empty`, async () => {
				const r = await fullRig();
				try {
					const before = r.session.ctx.context.pages().length;
					const reply = await r.run("tab-new", address);
					await settle(1500);
					expect(reply).toMatch(/phi_sites/);
					expect(r.session.ctx.context.pages().length).toBe(before);
					expect(r.session.ctx.context.pages().some((page) => /new-?tab/i.test(page.url()))).toBe(false);
				} finally {
					await r.close();
				}
			}, 60_000);
		}

		test("a new tab page that the person opened stays open and shows no snapshot, title or address", async () => {
			const r = await fullRig();
			try {
				const page = await r.session.ctx.context.newPage();
				await page.goto("chrome://newtab");
				await settle(1500);
				const replies: string[] = [];
				for (const verb of [["press", "Tab"], ["snapshot"], ["tab-list"], ["reload"], ["press", "Enter"]]) replies.push(await r.run(...verb));
				for (const reply of replies) {
					expect(leaksTile(reply)).toBe(false);
					expect(reply).not.toContain("[Snapshot]");
				}
				expect(r.session.ctx.context.pages().some((candidate) => /newtab|new-tab-page/.test(candidate.url()))).toBe(true);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("a text lookup on the new tab page is refused", async () => {
			const r = await fullRig();
			try {
				const page = await r.session.ctx.context.newPage();
				await page.goto("chrome://newtab");
				await settle(1500);
				const reply = await r.run("click", "getByText('Jane Doe chart')");
				expect(leaksTile(reply)).toBe(false);
				expect(reply).toMatch(/phi_sites|hidden|refused/i);
			} finally {
				await r.close();
			}
		}, 90_000);
	});

	describe("F: a verb that began before the host joined the list", () => {
		const readThroughWorker = (): string => {
			const worker = `const w = new WebSocket(${JSON.stringify(`ws://ehr.localhost:${sites.listedPort}/ws`)}); w.onopen = () => w.send("x"); w.onmessage = (e) => postMessage(e.data); w.onerror = () => postMessage("blocked");`;
			return `new Promise((resolve) => setTimeout(resolve, 1500)).then(() => new Promise((resolve) => {
				const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}])));
				worker.onmessage = (e) => resolve(e.data);
				setTimeout(() => resolve("timeout"), 3000);
			}))`;
		};

		test("an eval that reads a host that joined the list during the verb returns no data", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				const pending = r.run("eval", readThroughWorker());
				await settle(300);
				r.set([`http://ehr.localhost:${sites.listedPort}`]);
				const reply = await pending;
				expect(reply).not.toContain(SECRET);
				expect(reply).toMatch(/close this browser and open it again/);
				expect(savedBytes(r)).not.toContain(SECRET);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("the same eval with the host on the list at launch is blocked by the flag", async () => {
			const r = await rig([`http://ehr.localhost:${sites.listedPort}`]);
			try {
				await r.run("goto", `${ok()}/x`);
				expect(await r.run("eval", readThroughWorker())).not.toContain(SECRET);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});

	describe("D: a listed site with preloaded HSTS", () => {
		test.each(["https://ehr.fixture-zz.dev", "https://portal.fixture-zz.app"])("the browser starts with %s on the list", async (entry) => {
			const r = await rig([entry]);
			try {
				expect(await r.run("goto", `${ok()}/x`)).not.toContain("Error");
			} finally {
				await r.close();
			}
		}, 60_000);
	});
});
