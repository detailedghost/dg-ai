import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMMANDS } from "../../../src/pw/commands/index";
import { normalize, parse } from "../../../src/pw/core/args";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { dispatch } from "../../../src/pw/core/dispatch";
import { fakePhiList } from "../../../src/pw/test-support";
import { openSession, prepareVerb } from "../../../src/pw/core/session";
import { launchLocal } from "../../../src/demo/player-process";
import { verifyLocal } from "../../../src/demo/verify-local";
import { openPlaywrightCapturer } from "../../../src/verify/playwright-capturer";
import { headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";

const executablePath = headlessShell();

const html = (body: string) => new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html", "access-control-allow-origin": "*" } });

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
				if (url.pathname === "/r") return Response.redirect(`http://ehr.test${url.searchParams.get("p") ?? "/"}`, 302);
				if (url.pathname === "/shared.js") return new Response(`onconnect=(e)=>{const p=e.ports[0];fetch("http://ehr.test/").then((r)=>r.text()).then((t)=>p.postMessage(t),()=>p.postMessage("blocked"))}`, { headers: { "content-type": "text/javascript" } });
				return html(`ok ${url.pathname}`);
			}
			if (url.pathname === "/file")
				return new Response(`${SECRET}-PROXY-FILE`, { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=Jane.bin", "access-control-allow-origin": "*" } });
			return html(`${SECRET}-PROXY`);
		},
	});
	return { port: server.port as number, seen, stop: () => void server.stop(true) };
}

describe.skipIf(executablePath === undefined)("the PHI block behind a proxy, in the demo browsers and through the CLI (real Chromium)", () => {
	let root: string;
	let sites: Sites;
	let counter = 0;

	beforeAll(async () => {
		root = mkdtempSync(path.join(tmpdir(), "phs-"));
		sites = await startSites();
	});

	afterAll(() => {
		sites.stop();
		rmSync(root, { recursive: true, force: true });
	});

	const listed = () => `http://ehr.localhost:${sites.listedPort}`;
	const ok = () => `http://ok.localhost:${sites.port}`;
	const settle = (ms = 700) => Bun.sleep(ms);

	const withEnv = async <T>(env: Record<string, string>, work: () => Promise<T>): Promise<T> => {
		const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
		Object.assign(process.env, env);
		try {
			return await work();
		} finally {
			for (const [key, value] of Object.entries(before)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	};

	async function session(initial: string[], env: Record<string, string>) {
		let current = initial;
		const list = fakePhiList(() => current);
		const out = path.join(root, `o${counter++}`);
		mkdirSync(out, { recursive: true });
		const spec: LaunchSpec = {
			name: "surfaces",
			key: `surfaces-${counter}`,
			socketPath: path.join(out, "s.sock"),
			cwd: out,
			outputDir: out,
			mode: "local",
			browser: "chromium",
			executablePath: executablePath as string,
			headless: true,
			scratch: true,
			codegen: false,
			profileDir: null,
		};
		const opened = await withEnv(env, () => openSession(spec, list));
		const run = async (...argv: string[]): Promise<string> => {
			const args = normalize(argv);
			const entry = COMMANDS.find((candidate) => candidate.spec.name === args[0]);
			if (!entry) throw new Error(`no verb ${args[0]}`);
			const gate = await prepareVerb(opened, list);
			const result = await dispatch((await entry.load()).default as never, entry.spec, parse(args, entry.spec), opened.ctx, { raw: false, codegen: false, state: opened.state, ...gate });
			return result.text;
		};
		const saved = () =>
			readdirSync(out)
				.map((name) => {
					try {
						return readFileSync(path.join(out, name), "utf8");
					} catch {
						return "";
					}
				})
				.join("\n");
		return { run, out, saved, set: (next: string[]) => void (current = next), close: () => opened.handle.close() };
	}

	describe("finding 3: a proxy does not remove the block", () => {
		const PROXY_ENVS: Record<string, (port: number) => Record<string, string>> = {
			"http_proxy": (port) => ({ http_proxy: `http://127.0.0.1:${port}` }),
			"HTTP_PROXY": (port) => ({ HTTP_PROXY: `http://127.0.0.1:${port}` }),
			"all_proxy": (port) => ({ all_proxy: `http://127.0.0.1:${port}` }),
		};

		for (const [name, make] of Object.entries(PROXY_ENVS)) {
			test(`a redirect through a proxy from ${name} to a listed host saves no file`, async () => {
				const proxy = startProxy();
				const s = await session(["http://ehr.test"], make(proxy.port));
				try {
					await s.run("goto", "http://ok.test/r?p=/file");
					await settle();
					expect(`${await s.run("tab-list")}${s.saved()}`).not.toContain(SECRET);
					expect(proxy.seen).not.toContain("ehr.test");
				} finally {
					await s.close();
					proxy.stop();
				}
			}, 60_000);
		}

		test("a fetch that follows a redirect and a SharedWorker fetch through a proxy get nothing", async () => {
			const proxy = startProxy();
			const s = await session(["http://ehr.test"], { http_proxy: `http://127.0.0.1:${proxy.port}` });
			try {
				await s.run("goto", "http://ok.test/x");
				const viaFetch = await s.run("eval", `fetch("/r?p=/").then((r) => r.text()).catch((e) => "blocked " + e)`);
				const viaWorker = await s.run("eval", `new Promise((resolve) => { const w = new SharedWorker("/shared.js"); w.port.onmessage = (e) => resolve(e.data); setTimeout(() => resolve("timeout"), 3000); })`);
				expect(`${viaFetch}${viaWorker}`).not.toContain(SECRET);
				expect(proxy.seen).not.toContain("ehr.test");
			} finally {
				await s.close();
				proxy.stop();
			}
		}, 60_000);

		test("the proxy stays in use for every other host while the list is not empty", async () => {
			const proxy = startProxy();
			const s = await session(["http://ehr.test"], { http_proxy: `http://127.0.0.1:${proxy.port}` });
			try {
				expect(await s.run("goto", "http://ok.test/y")).not.toContain("Error");
				expect(proxy.seen).toContain("ok.test");
			} finally {
				await s.close();
				proxy.stop();
			}
		}, 60_000);

		test("an empty list and a proxy: the browser goes through the proxy and reaches every host", async () => {
			const proxy = startProxy();
			const s = await session([], { http_proxy: `http://127.0.0.1:${proxy.port}` });
			try {
				await s.run("goto", "http://ehr.test/");
				expect(proxy.seen).toContain("ehr.test");
				expect(await s.run("eval", "document.body.textContent")).toContain(`${SECRET}-PROXY`);
			} finally {
				await s.close();
				proxy.stop();
			}
		}, 60_000);

		const gnome = (port: number): Record<string, string> => {
			const home = path.join(root, `gn${counter++}`);
			mkdirSync(path.join(home, "glib-2.0", "settings"), { recursive: true });
			writeFileSync(path.join(home, "glib-2.0", "settings", "keyfile"), `[system/proxy]\nmode='manual'\n\n[system/proxy/http]\nhost='127.0.0.1'\nport=${port}\n`);
			return { XDG_CURRENT_DESKTOP: "GNOME", DESKTOP_SESSION: "gnome", GSETTINGS_BACKEND: "keyfile", XDG_CONFIG_HOME: home };
		};

		test("a system proxy that dg cannot bypass: the browser does not start while the list is not empty", async () => {
			const proxy = startProxy();
			try {
				await expect(session(["http://ehr.test"], gnome(proxy.port))).rejects.toThrow(/proxy/i);
				expect(proxy.seen).not.toContain("ehr.test");
				expect(proxy.seen.filter((host) => host.includes("ehr.test") && !host.includes("dg-probe-") && !host.endsWith(":5"))).toEqual([]);
			} finally {
				proxy.stop();
			}
		}, 60_000);

		test("a system proxy with an empty list still works", async () => {
			const proxy = startProxy();
			const s = await session([], gnome(proxy.port));
			try {
				await s.run("goto", "http://ok.test/z");
				expect(proxy.seen).toContain("ok.test");
			} finally {
				await s.close();
				proxy.stop();
			}
		}, 60_000);

		test("a PAC file that dg cannot bypass is found by the probe", async () => {
			const proxy = startProxy();
			const { chromium } = await import("playwright-core");
			const { phiLaunchArgs } = await import("../../../src/utils/phi-block");
			const { proveBlock } = await import("../../../src/utils/phi-probe");
			const pac = `data:application/x-ns-proxy-autoconfig,function FindProxyForURL(u,h){return "PROXY 127.0.0.1:${proxy.port}"}`;
			const browser = await chromium.launch({ executablePath: executablePath as string, args: [...phiLaunchArgs(["http://ehr.test"]), `--proxy-pac-url=${pac}`] });
			try {
				const context = await browser.newContext();
				await expect(proveBlock(context, ["http://ehr.test"])).rejects.toThrow(/proxy/i);
			} finally {
				await browser.close();
				proxy.stop();
			}
		}, 60_000);

		test("a browser with no proxy passes the probe", async () => {
			const { chromium } = await import("playwright-core");
			const { phiLaunchArgs } = await import("../../../src/utils/phi-block");
			const { proveBlock } = await import("../../../src/utils/phi-probe");
			const browser = await chromium.launch({ executablePath: executablePath as string, args: phiLaunchArgs(["http://ehr.test"]) });
			try {
				await proveBlock(await browser.newContext(), ["http://ehr.test"]);
			} finally {
				await browser.close();
			}
		}, 60_000);
	});

	describe("finding 5: the browser of dg demo", () => {
		const script = (startUrl: string, navigate?: string) =>
			({ title: "x", startUrl, steps: [{ selector: "body", title: "a", body: "b", ...(navigate ? { navigate } : {}) }] }) as never;

		const configured = async <T>(work: () => Promise<T>, site = listed()): Promise<T> => {
			const home = path.join(root, `dgh${counter++}`);
			mkdirSync(path.join(home, "config"), { recursive: true });
			writeFileSync(path.join(home, "config", "config.toml"), `[pw]\nphi_sites = ["${site}"]\n`);
			return withEnv({ DG_HOME: home, DG_BROWSER: executablePath as string }, work);
		};

		test("--verify refuses a plan whose start address is listed", async () => {
			sites.reset();
			const result = await configured(() => verifyLocal(script(`${listed()}/`)));
			expect(result.ok).toBe(false);
			expect(JSON.stringify(result)).toMatch(/phi_sites/);
			expect(sites.leaked()).toBe(false);
		}, 60_000);

		test("--verify refuses a plan with a listed navigate step", async () => {
			sites.reset();
			const result = await configured(() => verifyLocal(script(`${ok()}/x`, `${listed()}/chart`)));
			expect(result.ok).toBe(false);
			expect(sites.leaked()).toBe(false);
		}, 60_000);

		test("--verify does not follow a redirect from an open page to a listed host", async () => {
			sites.reset();
			await configured(() => verifyLocal(script(`${ok()}/r/302?to=${encodeURIComponent(`http://ehr.localhost.:${sites.listedPort}/`)}`)));
			expect(sites.leaked()).toBe(false);
		}, 60_000);

		const job = (profile: string) =>
			({ slug: "x", planPath: "x", dir: path.join(root, `job${counter++}`), startUrl: `${ok()}/x`, script: script(`${ok()}/x`), profile, phiSites: [listed()] }) as never;

		test("the recorder browser does not follow a redirect to a listed host", async () => {
			sites.reset();
			const profile = path.join(root, `pr${counter++}`);
			const player = await configured(() => launchLocal(job(profile), { mode: "local", headless: true, pick: { executablePath: executablePath as string }, label: "chromium" }));
			const context = await configured(() => player.open(false));
			try {
				const page = await context.newPage();
				await page.goto(`${ok()}/r/302?to=${encodeURIComponent(`http://ehr.localhost.:${sites.listedPort}/`)}`).catch(() => undefined);
				await settle();
				expect(sites.leaked()).toBe(false);
			} finally {
				await player.close();
			}
		}, 60_000);

		test.each([
			["an iframe", "document.body.append(Object.assign(document.createElement('iframe'), { src: address }))"],
			["a popup", "window.open(address)"],
			["a move of the page", "location.href = address"],
		])("the recorder browser sends nothing to a listed host for %s, and does without the list", async (_name, code) => {
			for (const phiSites of [[listed()], []]) {
				sites.reset();
				const profile = path.join(root, `pr${counter++}`);
				const plan = { mode: "local" as const, headless: true, pick: { executablePath: executablePath as string }, label: "chromium" };
				const player = await launchLocal({ ...(job(profile) as object), phiSites } as never, plan);
				const context = await player.open(true);
				try {
					const page = await context.newPage();
					await page.goto(`${ok()}/x`);
					await page.evaluate(`{ const address = ${JSON.stringify(`${listed()}/`)}; ${code}; }`).catch(() => undefined);
					await settle();
					expect(sites.leaked()).toBe(phiSites.length === 0);
				} finally {
					await player.close();
				}
			}
		}, 60_000);

		test("the recorder does not put cookies of a listed host into the browser", async () => {
			const profile = path.join(root, `pr${counter++}`);
			const player = await configured(() => launchLocal(job(profile), { mode: "local", headless: true, pick: { executablePath: executablePath as string }, label: "chromium" }));
			const state = { cookies: [{ name: "sid", value: "TOKEN", domain: "ehr.localhost", path: "/", expires: 4_102_444_800, httpOnly: true, secure: false, sameSite: "Lax" as const }], origins: [] };
			const context = await configured(() => player.open(false, state));
			try {
				expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain("sid");
			} finally {
				await player.close();
			}
		}, 60_000);

		test("the recorder browser drops a login that a listed site shares through a parent domain", async () => {
			const profile = path.join(root, `pr${counter++}`);
			const plan = { mode: "local" as const, headless: true, pick: { executablePath: executablePath as string }, label: "chromium" };
			const sibling = `http://ehr.clinic.localhost:${sites.listedPort}`;
			const cookie = { name: "sso", value: "PARENT", domain: ".clinic.localhost", path: "/", expires: 4_102_444_800 };
			const first = await launchLocal({ ...(job(profile) as object), phiSites: [] } as never, plan);
			const before = await first.open(false);
			await before.addCookies([cookie]);
			await first.close();
			const player = await configured(() => launchLocal({ ...(job(profile) as object), phiSites: [sibling] } as never, plan), sibling);
			const context = await configured(() => player.open(false), sibling);
			try {
				expect((await context.cookies()).map((c) => c.value)).not.toContain("PARENT");
			} finally {
				await player.close();
			}
		}, 60_000);

		test("the recorder does not touch its profile while its last browser is still open", async () => {
			const profile = path.join(root, `pr${counter++}`);
			const player = await configured(() => launchLocal(job(profile), { mode: "local", headless: true, pick: { executablePath: executablePath as string }, label: "chromium" }));
			const context = await configured(() => player.open(false));
			const stored = path.join(profile, "Default", "Service Worker", "kept");
			mkdirSync(path.dirname(stored), { recursive: true });
			writeFileSync(stored, "x");
			try {
				await expect(configured(() => player.open(true))).rejects.toThrow(/did not close/);
				expect(existsSync(stored)).toBe(true);
				await context.close();
				await configured(() => player.open(true));
				expect(existsSync(stored)).toBe(false);
			} finally {
				await player.close();
			}
		}, 60_000);

		test("a capture does not load a listed loopback site", async () => {
			sites.reset();
			const site = `http://localhost:${sites.listedPort}`;
			const capturer = await configured(() => openPlaywrightCapturer({ noSandbox: true, executablePath: executablePath as string }), site);
			try {
				await capturer
					.shot({ url: `${site}/`, headers: {}, cookies: [], width: 400, height: 300, theme: "light", state: "default", menuSelector: "[data-verify-menu]" })
					.catch(() => undefined);
				expect(sites.leaked()).toBe(false);
			} finally {
				await (capturer as unknown as { close?(): Promise<void> }).close?.();
			}
		}, 60_000);
	});

	describe("finding 8 and finding 2 through the CLI and the daemon", () => {
		const ENTRY = path.resolve(import.meta.dir, "../../../src/index.ts");
		let env: Record<string, string>;
		let home: string;
		let scratch: string;

		const run = async (command: string, ...args: string[]) => {
			const proc = Bun.spawn([process.execPath, "run", ENTRY, command, ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
			const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
			return { code, text: `${out}${err}` };
		};
		const setList = (list: string[]) => writeFileSync(path.join(home, "config", "config.toml"), `[pw]\nphi_sites = [${list.map((site) => `"${site}"`).join(", ")}]\n`);
		const records = (dir: string): string[] =>
			existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? records(path.join(dir, entry.name)) : /sessions\/.*\.json$/.test(path.join(dir, entry.name)) ? [path.join(dir, entry.name)] : [])) : [];

		beforeAll(() => {
			home = path.join(root, "cli-home");
			scratch = path.join(root, "cli-scratch");
			mkdirSync(path.join(home, "config"), { recursive: true });
			env = {
				...(process.env as Record<string, string>),
				DG_HOME: home,
				DG_BROWSER: executablePath as string,
				AI_STATE_DIR: path.join(root, "cli-state"),
				AI_SCRATCH_DIR: scratch,
				XDG_CACHE_HOME: path.join(root, "cli-cache"),
			};
		});

		test("a host that joins the list after the browser opened refuses every verb but close", async () => {
			setList([]);
			try {
				expect((await run("pw", "-s=stale", "open", "--headless", "--scratch", `${ok()}/x`)).code).toBe(0);
				setList([listed()]);
				const refused = await run("pw", "-s=stale", "goto", `${ok()}/y`);
				expect(refused.code).toBe(1);
				expect(refused.text).toMatch(/close this browser and open it again/);
				const closed = await run("pw", "-s=stale", "close");
				expect(closed.code).toBe(0);
			} finally {
				await run("pw", "-s=stale", "close");
			}
		}, 120_000);

		test("a daemon that has no guard version is refused while the list is not empty, and close still works", async () => {
			setList([]);
			try {
				expect((await run("pw", "-s=old", "open", "--headless", "--scratch", `${ok()}/x`)).code).toBe(0);
				const file = records(scratch).find((candidate) => readFileSync(candidate, "utf8").includes('"name":"old"') || readFileSync(candidate, "utf8").includes('"name": "old"'));
				expect(file).toBeDefined();
				const record = JSON.parse(readFileSync(file as string, "utf8")) as Record<string, unknown>;
				delete record["guard"];
				writeFileSync(file as string, JSON.stringify(record));
				expect((await run("pw", "-s=old", "goto", `${ok()}/y`)).code).toBe(0);
				setList([`http://never.localhost:1`]);
				const refused = await run("pw", "-s=old", "goto", `${ok()}/z`);
				expect(refused.code).toBe(1);
				expect(refused.text).toMatch(/could not yet keep a browser off/);
				expect((await run("pw", "-s=old", "close")).code).toBe(0);
			} finally {
				await run("pw", "-s=old", "close");
			}
		}, 120_000);
	});
});
