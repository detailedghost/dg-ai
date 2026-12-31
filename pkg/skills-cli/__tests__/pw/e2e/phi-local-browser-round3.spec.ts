import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { launchCdpBrowser } from "../../../src/utils/cdp-harness";
import { fullChromium, headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";
import { chromium } from "playwright-core";
import { describeError } from "../../../src/pw/core/dispatch";
import { savePlan } from "../../../src/demo/plan-file";
import { phiLaunchArgs } from "../../../src/utils/phi-block";
import { proveBlock } from "../../../src/utils/phi-probe";
import { holdProfile } from "../../../src/utils/profile-lock";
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

		test.each(["https://invalid", "https://dg-flag-canary.invalid"])("a browser starts with %s on the list", async (site) => {
			const r = await rig([site]);
			try {
				expect(await r.run("goto", `${ok()}/x`)).not.toMatch(/error/i);
			} finally {
				await r.close();
			}
		}, 60_000);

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
		const home = (entry = "http://ehr.test"): string => {
			const dir = path.join(root, `cdp-home${counter++}`);
			mkdirSync(path.join(dir, "config"), { recursive: true });
			writeFileSync(path.join(dir, "config", "config.toml"), `[pw]\nphi_sites = ["${entry}"]\n`);
			return dir;
		};
		const gnome = (port: number, ignored = "@as []"): Record<string, string> => {
			const dir = path.join(root, `cdp-gn${counter++}`);
			mkdirSync(path.join(dir, "glib-2.0", "settings"), { recursive: true });
			writeFileSync(path.join(dir, "glib-2.0", "settings", "keyfile"), `[system/proxy]\nmode='manual'\nignore-hosts=${ignored}\n\n[system/proxy/http]\nhost='127.0.0.1'\nport=${port}\n`);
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

		test("a system proxy that answers with a redirect to an address that has no name stops the start", async () => {
			const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => (new URL(url).hostname.includes("ehr.test") ? new Response(null, { status: 302, headers: { location: "http://nowhere.invalid/" } }) : new Response("x")) });
			try {
				await expect(launch(gnome(proxy.port as number, "['*.invalid']"))).rejects.toThrow(/proxy/i);
			} finally {
				proxy.stop(true);
			}
		}, 90_000);

		test.each(["http://ehr.test", "https://ehr.fixture-zz.dev"])("a browser with no proxy starts with %s on the list", async (entry) => {
			const page = await launch({ DG_HOME: home(entry) });
			await page.close();
		}, 90_000);
	});

	describe("N2 and N3: a profile that stored a listed response before the site was listed", () => {
		const sharedWorkerRead = (url: string) =>
			`new Promise((resolve) => {
				const source = ${JSON.stringify(`onconnect=(e)=>{const p=e.ports[0];fetch(${JSON.stringify(url)},{cache:"force-cache"}).then((r)=>r.text()).then((t)=>p.postMessage(t),()=>p.postMessage("blocked"))}`)};
				const w = new SharedWorker(URL.createObjectURL(new Blob([source])));
				w.port.onmessage = (e) => resolve(e.data);
				setTimeout(() => resolve("timeout"), 3000);
			})`;

		const warm = async (profile: string, path: string) => {
			const before = await rig([], { profile });
			try {
				await before.run("goto", `${ok()}/x`);
				await before.run("eval", `fetch(${JSON.stringify(`${listedUrl()}${path}`)}).then((r) => r.text())`);
			} finally {
				await before.close();
			}
		};

		test("a SharedWorker does not read the HTTP cache of the profile after the site is listed", async () => {
			const profile = path.join(root, `cache-prof${counter++}`);
			await warm(profile, "/cache");
			sites.reset();
			const r = await rig([listedUrl()], { profile });
			try {
				await r.run("goto", `${ok()}/x`);
				const reply = await r.run("eval", sharedWorkerRead(`${listedUrl()}/cache`));
				expect(reply).not.toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("a script of the listed host that the profile cached does not run after the site is listed", async () => {
			const profile = path.join(root, `cache-prof${counter++}`);
			const load = `new Promise((resolve) => { const s = document.createElement("script"); s.src = ${JSON.stringify(`${listedUrl()}/cache.js`)}; s.onload = () => resolve(String(self.cachedLeak)); s.onerror = () => resolve("blocked"); document.head.append(s); })`;
			const before = await rig([], { profile });
			try {
				await before.run("goto", `${ok()}/x`);
				expect(await before.run("eval", load)).toContain(SECRET);
				await before.run("goto", `${ok()}/y`);
				expect(await before.run("eval", load)).toContain(SECRET);
			} finally {
				await before.close();
			}
			sites.reset();
			const r = await rig([listedUrl()], { profile });
			try {
				await r.run("goto", `${ok()}/x`);
				expect(await r.run("eval", load)).not.toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("the cache directory of a start is gone after the browser closes", async () => {
			const before = readdirSync(tmpdir()).filter((name) => name.startsWith("dg-phi-cache-"));
			const r = await rig([listedUrl()], { profile: path.join(root, `cache-prof${counter++}`) });
			const during = readdirSync(tmpdir()).filter((name) => name.startsWith("dg-phi-cache-"));
			expect(during.length).toBe(before.length + 1);
			await r.close();
			expect(readdirSync(tmpdir()).filter((name) => name.startsWith("dg-phi-cache-"))).toEqual(before);
		}, 90_000);

		test("an empty list starts the browser with the cache of the profile", async () => {
			const before = readdirSync(tmpdir()).filter((name) => name.startsWith("dg-phi-cache-"));
			const r = await rig([], { profile: path.join(root, `cache-prof${counter++}`) });
			try {
				expect(readdirSync(tmpdir()).filter((name) => name.startsWith("dg-phi-cache-"))).toEqual(before);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("without the list the same SharedWorker does read it, so the test sees the cache", async () => {
			const profile = path.join(root, `cache-prof${counter++}`);
			await warm(profile, "/cache");
			sites.reset();
			const r = await rig([], { profile });
			try {
				await r.run("goto", `${ok()}/x`);
				expect(await r.run("eval", sharedWorkerRead(`${listedUrl()}/cache`))).toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
			}
		}, 90_000);
	});

	describe("N2 and N3: a service worker that the profile stored for the listed origin", () => {
		let stored: ReturnType<typeof Bun.serve>;
		const ran: string[] = [];
		const PAGE = `<title>PHI-T</title><h1>PHI-SW-PAGE</h1><script>navigator.sendBeacon("//ok.localhost:"+location.port+"/ran?page-"+location.hostname.split(".")[0])</script>`;
		const SW = `self.oninstall=()=>self.skipWaiting();self.onactivate=(e)=>e.waitUntil(clients.claim());self.onfetch=(e)=>{const u=new URL(e.request.url);if(u.pathname!=="/pg")return;fetch("http://ok.localhost:"+u.port+"/ran?worker-"+u.hostname.split(".")[0],{mode:"no-cors"}).catch(()=>0);e.respondWith(new Response(${JSON.stringify(PAGE)},{headers:{"content-type":"text/html"}}))}`;
		const listed = () => `http://ehr.localhost:${stored.port}`;
		const open = () => `http://ok.localhost:${stored.port}`;

		beforeAll(() => {
			stored = Bun.serve({
				port: 0,
				hostname: "127.0.0.1",
				fetch(request) {
					const url = new URL(request.url);
					const html = { "content-type": "text/html" };
					if (url.pathname === "/ran") ran.push(url.search.slice(1));
					if (!(request.headers.get("host") ?? "").startsWith("ehr")) return new Response("ok", { headers: html });
					if (url.pathname === "/sw.js") return new Response(SW, { headers: { "content-type": "text/javascript" } });
					return new Response(`<script>navigator.serviceWorker.register("/sw.js").then(()=>navigator.serviceWorker.ready).then(()=>document.title="ready")</script>`, { headers: html });
				},
			});
		});

		afterAll(() => void stored.stop(true));

		test("control: with an empty list the stored worker answers the page, so the test sees the worker", async () => {
			const profile = path.join(root, `sw-prof${counter++}`);
			const before = await rig([], { profile });
			try {
				await before.run("goto", `${listed()}/reg`);
				await settle(1500);
				await before.run("goto", `${listed()}/pg`);
				expect(await before.run("snapshot")).toContain("PHI-SW-PAGE");
			} finally {
				await before.close();
			}
		}, 90_000);

		const VECTORS: [string, (address: string) => string][] = [
			["a popup", (address) => `(() => { window.open(${JSON.stringify(address)}); return 1; })()`],
			["a frame", (address) => `(() => { const f = document.createElement("iframe"); f.src = ${JSON.stringify(address)}; document.body.append(f); return 1; })()`],
			["a navigation of the page", (address) => `(() => { setTimeout(() => (location = ${JSON.stringify(address)}), 50); return 1; })()`],
		];

		test.each(VECTORS)("neither the worker nor its document runs for %s after the site is listed, and another site loads", async (_name, open_) => {
			const profile = path.join(root, `sw-prof${counter++}`);
			const other = `http://ehr-other.localhost:${stored.port}`;
			const before = await rig([], { profile });
			try {
				for (const site of [listed(), other]) {
					await before.run("goto", `${site}/reg`);
					await settle(1500);
				}
				ran.length = 0;
				await before.run("goto", `${open()}/x`);
				await before.run("eval", open_(`${listed()}/pg`));
				await settle(1000);
				expect(ran).toContain("worker-ehr");
				expect(ran).toContain("page-ehr");
			} finally {
				await before.close();
			}
			ran.length = 0;
			const r = await rig([listed()], { profile });
			try {
				await r.run("goto", `${open()}/x`);
				await r.run("eval", open_(`${listed()}/pg`));
				await settle(1000);
				expect(ran).toEqual([]);
				await r.run("goto", `${other}/reg`);
				await settle(1500);
				await r.run("goto", `${other}/pg`);
				await settle(500);
				expect(ran).toContain("page-ehr-other");
			} finally {
				await r.close();
			}
		}, 90_000);

		test("the browser process of a listed start finds no stored worker, so a restored tab cannot run one", async () => {
			const profile = path.join(root, `sw-prof${counter++}`);
			const seen = path.join(root, `sw-seen${counter++}`);
			const workers = path.join(profile, "Default", "Service Worker", "Database");
			const script = path.join(root, `sw-start${counter++}.sh`);
			writeFileSync(script, `#!/bin/sh\nif [ -e '${workers}' ]; then echo stored >> '${seen}'; else echo none >> '${seen}'; fi\nexec '${executablePath}' "$@"\n`, { mode: 0o755 });
			for (const list of [[], [], [listed()]]) {
				const r = await rig(list, { profile, executable: script });
				try {
					await r.run("goto", list.length === 0 ? `${listed()}/reg` : `${open()}/x`);
					await settle(1500);
				} finally {
					await r.close();
				}
			}
			expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual(["none", "stored", "none"]);
		}, 90_000);

		test("no verb shows the page that the worker answers for a popup or a frame after the site is listed", async () => {
			const profile = path.join(root, `sw-prof${counter++}`);
			const before = await rig([], { profile });
			try {
				await before.run("goto", `${listed()}/reg`);
				await settle(1500);
			} finally {
				await before.close();
			}
			const r = await rig([listed()], { profile });
			try {
				await r.run("goto", `${open()}/x`);
				await r.run("eval", `(() => { const f = document.createElement("iframe"); f.src = ${JSON.stringify(`${listed()}/pg`)}; document.body.append(f); window.open(${JSON.stringify(`${listed()}/pg`)}); return 1; })()`);
				await settle(1000);
				for (const verb of [["snapshot"], ["tab-list"], ["eval", "document.documentElement.innerHTML"]]) expect(await r.run(...verb)).not.toContain("PHI-");
				expect(savedBytes(r)).not.toContain("PHI-");
			} finally {
				await r.close();
			}
		}, 90_000);
	});

	describe("N8: the demo player command and the profile it deletes data in", () => {
		const ENTRY = path.resolve(import.meta.dir, "../../../src/index.ts");

		test("a profile in the job argv is ignored and none of its data is deleted", async () => {
			const home = path.join(root, `n8-home${counter++}`);
			mkdirSync(path.join(home, "config"), { recursive: true });
			writeFileSync(path.join(home, "config", "config.toml"), `[pw]\nphi_sites = ["${listedUrl()}"]\n`);
			const victim = path.join(root, `n8-victim${counter++}`);
			const stores = ["Cache", "Code Cache", "Service Worker", "Shared Dictionary"];
			for (const name of stores) {
				mkdirSync(path.join(victim, "Default", name), { recursive: true });
				writeFileSync(path.join(victim, "Default", name, "keep.txt"), "mine");
			}
			const dir = path.join(root, `n8-dir${counter++}`);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			const startUrl = `${ok()}/x`;
			const planPath = savePlan({ title: "x", startUrl, steps: [{ selector: "body", title: "a", body: "b" }] } as never, dir);
			const job = { slug: "x", planPath, dir, startUrl, profile: victim, plan: { mode: "local", headless: true, pick: { executablePath: executablePath as string }, label: "chromium" }, timeoutMin: 1 };
			const proc = Bun.spawn([process.execPath, "run", ENTRY, "demo", "player", JSON.stringify(job)], {
				cwd: root,
				env: { ...(process.env as Record<string, string>), DG_HOME: home, DG_BROWSER: executablePath as string, PLAYWRIGHT_BROWSERS_PATH: path.join(homedir(), ".cache", "ms-playwright"), AI_STATE_DIR: path.join(root, `n8-state${counter}`), AI_SCRATCH_DIR: path.join(root, `n8-scratch${counter}`) },
				stdout: "pipe",
				stderr: "pipe",
			});
			await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
			for (const name of stores) expect(readdirSync(path.join(victim, "Default", name))).toEqual(["keep.txt"]);
		}, 120_000);
	});

	describe.skipIf(full === undefined)("N6: a trace or a video and the new tab page", () => {
		const fullRig = (list: string[]) => openRig(root, counter++, list, { executable: full as string, profile: path.join(root, `n6-prof${counter++}`) });

		test("a trace that runs is stopped when the person opens a new tab page, before any verb", async () => {
			const r = await fullRig([listedUrl()]);
			try {
				await r.run("goto", `${ok()}/x`);
				r.set([]);
				await r.run("tracing-start");
				expect(r.session.ctx.state.tracing).toBe(true);
				r.set([listedUrl()]);
				const page = await r.session.ctx.context.newPage();
				await page.goto("chrome://newtab");
				await settle(500);
				expect(r.session.ctx.state.tracing).toBe(false);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("a trace does not start while a new tab page is open", async () => {
			const r = await fullRig([listedUrl()]);
			try {
				const page = await r.session.ctx.context.newPage();
				await page.goto("chrome://newtab");
				await settle(500);
				expect(await r.run("tracing-start")).toContain("new tab page");
				expect(r.session.ctx.state.tracing).toBe(false);
			} finally {
				await r.close();
			}
		}, 90_000);

		test("with an empty list a trace starts beside a new tab page", async () => {
			const r = await fullRig([]);
			try {
				const page = await r.session.ctx.context.newPage();
				await page.goto("chrome://newtab");
				await settle(500);
				expect(await r.run("tracing-start")).not.toContain("new tab page");
				expect(r.session.ctx.state.tracing).toBe(true);
			} finally {
				await r.close();
			}
		}, 90_000);
	});

	test("a scratch browser that starts from a saved state gets no cookie and no storage of a listed site", async () => {
		const file = path.join(root, `seed${counter++}.json`);
		const cookie = (name: string, domain: string) => ({ name, value: name, domain, path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" });
		const origin = (url: string) => ({ origin: url, localStorage: [{ name: "token", value: url }] });
		writeFileSync(file, JSON.stringify({ cookies: [cookie("OWN", "ehr.clinic.localhost"), cookie("SHARED", ".clinic.localhost"), cookie("KEPT", "ok.localhost")], origins: [origin(`http://ehr.clinic.localhost:${sites.listedPort}`), origin(ok())] }));
		const r = await rig(["http://ehr.clinic.localhost"], { storageState: file });
		try {
			const state = await r.session.ctx.context.storageState({ indexedDB: true });
			expect(state.cookies.map(({ name }) => name)).toEqual(["KEPT"]);
			expect(state.origins.map((stored) => stored.origin)).toEqual([ok()]);
			expect(await r.run("goto", `${ok()}/x`)).toContain("A shared login was withheld");
		} finally {
			await r.close();
			sites.reset();
		}
	}, 60_000);

	describe("a tab that starts downloads while the block is proved", () => {
		const open = async (name: string, dropped = "about:blank") => {
			let served = 0;
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: (request) =>
					new URL(request.url).pathname === "/file" && ++served
						? new Response("x", { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" } })
						: new Response(`${Array.from({ length: 10 }, (_, n) => `<iframe name="f${n}"></iframe><a href="/file" target="f${n}">x</a>`).join("")}<script>onload = () => { const links = [...document.links]; const timer = setInterval(() => (links.length ? links.shift().click() : clearInterval(timer)), 50); }</script>`, { headers: { "content-type": "text/html" } }),
			});
			const wrapper = path.join(root, `${name}.sh`);
			writeFileSync(wrapper, `#!/bin/sh\nfor given; do shift; case "$given" in about:blank|${dropped}) ;; *) set -- "$@" "$given" ;; esac; done\nexec '${executablePath}' "$@" 'http://127.0.0.1:${server.port}/'\n`, { mode: 0o700 });
			const id = counter;
			const opening = rig(Array.from({ length: 200 }, (_, n) => `https://h${n}.test`), { executable: wrapper, profile: path.join(root, name) });
			return { opening, out: path.join(root, `o${id}`), served: () => served, stop: () => server.stop(true) };
		};

		test("has each of them saved and tracked", async () => {
			const { opening, stop } = await open("restored");
			const r = await opening;
			try {
				await settle(1_500);
				expect(r.session.events.kept()).toHaveLength(10);
			} finally {
				await r.close();
				stop();
			}
		}, 60_000);

		test("leaves no file when the block is not proved", async () => {
			const { opening, out, served, stop } = await open("unproved", "--host-resolver-rules=*");
			try {
				await expect(opening).rejects.toThrow("could not prove");
				expect(served()).toBe(10);
				expect(readdirSync(out).filter((name) => /^(download-|\.pw-)/.test(name))).toEqual([]);
			} finally {
				stop();
			}
		}, 60_000);
	});

	test.skipIf(process.getuid?.() === 0)("a start that fails names a download that it could not delete", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (request) =>
				new URL(request.url).pathname === "/file"
					? new Response("x", { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" } })
					: new Response('<a id="d" href="/file">x</a><script>onload = () => setTimeout(() => document.getElementById("d").click(), 100)</script>', { headers: { "content-type": "text/html" } }),
		});
		const wrapper = path.join(root, "locked.sh");
		writeFileSync(wrapper, `#!/bin/sh\nfor given; do shift; case "$given" in about:blank|--host-resolver-rules=*) ;; *) set -- "$@" "$given" ;; esac; done\nexec '${executablePath}' "$@" 'http://127.0.0.1:${server.port}/'\n`, { mode: 0o700 });
		const out = path.join(root, `o${counter}`);
		const opening = rig(Array.from({ length: 200 }, (_, n) => `https://h${n}.test`), { executable: wrapper, profile: path.join(root, "locked") }).then(() => "opened", String);
		const saved = () => readdirSync(out).find((name) => name.startsWith("download-"));
		try {
			let settled = false;
			void opening.then(() => (settled = true));
			while (!saved() && !settled) await Bun.sleep(20);
			expect(saved()).toBeDefined();
			chmodSync(out, 0o500);
			const error = describeError(new Error(await opening));
			expect(error).toContain("could not prove");
			expect(error).toContain(saved() as string);
		} finally {
			chmodSync(out, 0o700);
			server.stop(true);
		}
	}, 60_000);

	describe("the stale-list error and a download that the verb started", () => {
		test("control: with the list empty the same click saves a download file", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				await r.run("eval", `new Promise((resolve) => { const a = document.createElement("a"); a.href = ${JSON.stringify(`${listedUrl()}/file`)}; document.body.append(a); a.click(); setTimeout(() => resolve("x"), 1500); })`);
				expect(r.files().some((name) => /^download-.*\.bin$/.test(name))).toBe(true);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a close right after the site joined the list leaves no download and no video of it", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				await r.run("video-start");
				await r.run("eval", `new Promise((resolve) => { const a = document.createElement("a"); a.href = ${JSON.stringify(`${listedUrl()}/file`)}; document.body.append(a); a.click(); setTimeout(() => resolve("x"), 1500); })`);
				expect(r.files().some((name) => /^download-.*\.bin$/.test(name))).toBe(true);
				expect(r.files().some((name) => name.startsWith(".pw-"))).toBe(true);
				r.set([listedUrl()]);
			} finally {
				await r.close();
				sites.reset();
			}
			expect(r.files().filter((name) => /^(download-|\.pw-)/.test(name))).toEqual([]);
		}, 60_000);

		test("a site that is on the list only while a verb ends still loses its saved download", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				await r.run("eval", `new Promise((resolve) => { const a = document.createElement("a"); a.href = ${JSON.stringify(`${listedUrl()}/file`)}; document.body.append(a); a.click(); setTimeout(() => resolve("x"), 1500); })`);
				expect(r.files().some((name) => /^download-/.test(name))).toBe(true);
				const pending = r.run("eval", 'new Promise((resolve) => setTimeout(() => resolve("x"), 800))');
				await settle(300);
				r.set([listedUrl()]);
				expect(await pending).toContain("close this browser and open it again");
				r.set([]);
				expect(r.files().filter((name) => /^download-/.test(name))).toEqual([]);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("prints no file name of a listed download and leaves no file of it", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/x`);
				const pending = r.run(
					"eval",
					`new Promise((resolve) => setTimeout(() => { const a = document.createElement("a"); a.href = ${JSON.stringify(`${listedUrl()}/file`)}; document.body.append(a); a.click(); setTimeout(() => resolve("x"), 1500); }, 1000))`,
				);
				await settle(300);
				r.set([listedUrl()]);
				const reply = await pending;
				expect(reply).toContain("close this browser and open it again");
				expect(reply).not.toMatch(/Jane|Doe/);
				expect(r.files().some((name) => /^download-/.test(name))).toBe(false);
				expect(savedBytes(r)).not.toContain(SECRET);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});

	describe("N4: auto_proxy and SOCKS_SERVER in the environment", () => {
		const seen = async <T>(work: (port: number, seen: string[]) => Promise<T>): Promise<T> => {
			const hosts: string[] = [];
			const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (hosts.push(new URL(request.url).host), new Response("x", { headers: { "content-type": "text/html" } })) });
			try {
				return await work(proxy.port as number, hosts);
			} finally {
				proxy.stop(true);
			}
		};

		test("a PAC file from auto_proxy never gets a request for a listed name: the start fails or the proxy sees none", async () => {
			await seen(async (port, hosts) => {
				const pac = `data:application/x-ns-proxy-autoconfig,function FindProxyForURL(u,h){return "PROXY 127.0.0.1:${port}"}`;
				const started = await rig(["http://ehr.test"], { env: { auto_proxy: pac } }).then(
					(r) => r,
					(error: Error) => error,
				);
				if (started instanceof Error) expect(started.message).toMatch(/proxy/i);
				else {
					try {
						await started.run("goto", "http://ok.test/x");
					} finally {
						await started.close();
					}
				}
				expect(hosts.filter((host) => host.includes("ehr.test") && !host.includes("dg-probe-") && !host.endsWith(":5"))).toEqual([]);
			});
		}, 90_000);
	});
});

describe.skipIf(full === undefined)("a profile that a browser which dg did not start has open (full Chromium)", () => {
	test("is refused before any stored login is deleted, and is free again after that browser ended", async () => {
		const profile = mkdtempSync(path.join(tmpdir(), "phl-"));
		const browser = await chromium.launchPersistentContext(profile, { executablePath: full as string, headless: true });
		try {
			await expect(holdProfile(profile)).rejects.toThrow(/open in another browser/);
		} finally {
			await browser.close();
		}
		await (await holdProfile(profile))();
		rmSync(profile, { recursive: true, force: true });
	}, 60_000);
});
