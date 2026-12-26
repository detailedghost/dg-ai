import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchCdpBrowser } from "../../../src/utils/cdp-harness";
import { fullChromium, headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";
import { chromium } from "playwright-core";
import { phiLaunchArgs, proveBlock } from "../../../src/utils/phi-block";
import { openRig, type Rig, type RigOptions, savedBytes } from "./phi-rig-fixture";

const executablePath = headlessShell();
const full = fullChromium();

describe.skipIf(executablePath === undefined)("round 3 of the PHI block in dg's own browser (real Chromium)", () => {
	let root: string;
	let sites: Sites;
	let counter = 0;

	beforeAll(async () => {
		root = mkdtempSync(path.join(tmpdir(), "ph3-"));
		sites = await startSites();
	});

	afterAll(() => {
		sites.stop();
		rmSync(root, { recursive: true, force: true });
	});

	const ok = () => `http://ok.localhost:${sites.port}`;
	const listedUrl = () => `http://ehr.localhost:${sites.listedPort}`;
	const settle = (ms = 700) => Bun.sleep(ms);
	const rig = (initial: string[], options: Partial<RigOptions> = {}): Promise<Rig> => openRig(root, counter++, initial, { executable: executablePath as string, ...options });

	describe("N1: a list that cannot be read in a running browser", () => {
		test("a page of a site that the person just added with a typo does not open and no verb reads it", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				r.fail("bad toml at line 2");
				const opened = await r.run("goto", `${listedUrl()}/`);
				const read = await r.run("eval", "document.body.innerText");
				const title = await r.run("snapshot");
				for (const reply of [opened, read, title]) {
					expect(reply).not.toContain(SECRET);
					expect(reply).toContain("bad toml at line 2");
				}
				expect(savedBytes(r)).not.toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a trace that runs while the list cannot be read is stopped and deleted", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				await r.run("tracing-start");
				expect(r.session.ctx.state.tracing).toBe(true);
				r.fail("bad toml");
				await r.run("snapshot");
				expect(r.session.ctx.state.tracing).toBe(false);
			} finally {
				await r.close();
			}
		}, 60_000);

		test("the verbs work again after the file is fixed", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				r.fail("bad toml");
				expect(await r.run("snapshot")).toContain("bad toml");
				r.fail(undefined);
				expect(await r.run("snapshot")).not.toContain("bad toml");
			} finally {
				await r.close();
			}
		}, 60_000);
	});

	describe("N5: an entry that is an IPv4-mapped IPv6 address", () => {
		test("pw stays usable and the listed server sees nothing in either spelling", async () => {
			const r = await rig(["http://[::ffff:7f00:1]"]);
			try {
				const opened = await r.run("goto", `${ok()}/x`);
				expect(opened).not.toContain("close this browser and open it again");
				expect(opened).toContain("ok /x");
				for (const host of ["127.0.0.1", "[::ffff:7f00:1]"]) {
					const target = `http://${host}:${sites.listedPort}/file`;
					await r.run("goto", `${ok()}/c/fetch?to=${encodeURIComponent(target)}`);
					await settle();
				}
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});

	describe("N7 and the exact host: the probe", () => {
		type Seen = { port: number; seen: string[]; stop(): void };
		const proxy = (): Seen => {
			const seen: string[] = [];
			const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (seen.push(new URL(request.url).host), new Response("x")) });
			return { port: server.port as number, seen, stop: () => void server.stop(true) };
		};

		test("fails when the browser runs without the launch flag", async () => {
			const browser = await chromium.launch({ executablePath: executablePath as string });
			try {
				await expect(proveBlock(await browser.newContext(), ["http://ehr.test"])).rejects.toThrow(/--host-resolver-rules/);
			} finally {
				await browser.close();
			}
		}, 60_000);

		test("fails without the flag also when a proxy from the environment is set and skipped for the listed host", async () => {
			const p = proxy();
			const browser = await chromium.launch({ executablePath: executablePath as string, env: { ...(process.env as Record<string, string>), http_proxy: `http://127.0.0.1:${p.port}`, no_proxy: "ehr.test,.ehr.test,dg-flag-canary.invalid" } });
			try {
				await expect(proveBlock(await browser.newContext(), ["http://ehr.test"])).rejects.toThrow(/--host-resolver-rules/);
			} finally {
				await browser.close();
				p.stop();
			}
		}, 60_000);

		test("passes with the flag", async () => {
			const browser = await chromium.launch({ executablePath: executablePath as string, args: phiLaunchArgs(["http://ehr.test"]) });
			try {
				await proveBlock(await browser.newContext(), ["http://ehr.test"]);
			} finally {
				await browser.close();
			}
		}, 60_000);

		test("finds a PAC file that names only the exact listed host", async () => {
			const p = proxy();
			const pac = `data:application/x-ns-proxy-autoconfig,function FindProxyForURL(u,h){return h==="ehr.test"?"PROXY 127.0.0.1:${p.port}":"DIRECT"}`;
			const browser = await chromium.launch({ executablePath: executablePath as string, args: [...phiLaunchArgs(["http://ehr.test"]), `--proxy-pac-url=${pac}`] });
			try {
				await expect(proveBlock(await browser.newContext(), ["http://ehr.test"])).rejects.toThrow(/proxy/i);
			} finally {
				await browser.close();
				p.stop();
			}
		}, 60_000);

		test("sends no request to the exact listed host while the block works", async () => {
			const p = proxy();
			const browser = await chromium.launch({ executablePath: executablePath as string, args: phiLaunchArgs(["http://ehr.test"]), env: { ...(process.env as Record<string, string>), http_proxy: `http://127.0.0.1:${p.port}`, no_proxy: "ehr.test,.ehr.test,ehr.test.,.ehr.test.,dg-flag-canary.invalid" } });
			try {
				await proveBlock(await browser.newContext(), ["http://ehr.test"]);
				expect(p.seen).toEqual([]);
			} finally {
				await browser.close();
				p.stop();
			}
		}, 60_000);
	});

	describe.skipIf(full === undefined)("the probe over raw CDP: ssms and dg demo --verify --ext", () => {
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
		const home = (): string => {
			const dir = path.join(root, `cdp-home${counter++}`);
			mkdirSync(path.join(dir, "config"), { recursive: true });
			writeFileSync(path.join(dir, "config", "config.toml"), `[pw]\nphi_sites = ["http://ehr.test"]\n`);
			return dir;
		};
		const gnome = (port: number): Record<string, string> => {
			const dir = path.join(root, `cdp-gn${counter++}`);
			mkdirSync(path.join(dir, "glib-2.0", "settings"), { recursive: true });
			writeFileSync(path.join(dir, "glib-2.0", "settings", "keyfile"), `[system/proxy]\nmode='manual'\n\n[system/proxy/http]\nhost='127.0.0.1'\nport=${port}\n`);
			return { XDG_CURRENT_DESKTOP: "GNOME", DESKTOP_SESSION: "gnome", GSETTINGS_BACKEND: "keyfile", XDG_CONFIG_HOME: dir };
		};
		const launch = (env: Record<string, string>) =>
			withEnv({ DG_HOME: home(), DG_BROWSER: full as string, DG_VERIFY_NO_SANDBOX: "1", ...env }, () =>
				launchCdpBrowser({ profileDir: path.join(root, `cdp-prof${counter++}`), url: `${ok()}/x`, headless: true }),
			);

		test("a system proxy stops the start", async () => {
			const seen: string[] = [];
			const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (seen.push(new URL(request.url).host), new Response("x")) });
			try {
				await expect(launch(gnome(proxy.port as number))).rejects.toThrow(/proxy/i);
				expect(seen.filter((host) => host.includes("ehr.test") && !host.includes("dg-probe-") && !host.endsWith(":5"))).toEqual([]);
			} finally {
				proxy.stop(true);
			}
		}, 90_000);

		test("a browser with no proxy starts", async () => {
			const page = await launch({});
			await page.close();
		}, 90_000);
	});
});
