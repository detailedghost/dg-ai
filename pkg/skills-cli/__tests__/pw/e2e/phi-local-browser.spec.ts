import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { type LaunchSpec, start } from "../../../src/pw/core/browser";
import { visibleCookies } from "../../../src/pw/core/cookies";
import { attach } from "../../../src/pw/core/events";
import { phiLaunchArgs } from "../../../src/utils/phi-block";
import { installPhiGuard, type PhiList } from "../../../src/pw/core/phi-guard";
import { fakePhiList } from "../../../src/pw/test-support";
import { openSession } from "../../../src/pw/core/session";
import { addRoute, buildRoute } from "../../../src/pw/core/routes";
import { visibleState } from "../../../src/pw/core/states";
import { holdProfile } from "../../../src/utils/profile-lock";

const SECRET = "LISTED-SECRET";

function chromium(): string | undefined {
	const root = process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? path.join(homedir(), ".cache", "ms-playwright");
	if (!existsSync(root)) return undefined;
	const shells = readdirSync(root).filter((name) => name.startsWith("chromium_headless_shell-")).sort();
	const newest = shells.at(-1);
	const file = newest && path.join(root, newest, "chrome-headless-shell-linux64", "chrome-headless-shell");
	return file && existsSync(file) ? file : undefined;
}

const executablePath = process.env["PW_E2E"] === "1" ? chromium() : undefined;

type Variant = "block" | "flag-only" | "gate-only" | "none";

type Handle = { context: BrowserContext; page: Page; events: ReturnType<typeof attach>; enforce(): Promise<void>; close(): Promise<void> };

describe.skipIf(executablePath === undefined)("dg's own browser and the PHI site list (real Chromium)", () => {
	let root: string;
	let port: number;
	let server: ReturnType<typeof Bun.serve>;
	let counter = 0;
	let cachedHits = 0;
	const listed = () => `http://ehr.localhost:${port}`;
	const open = () => `http://ok.localhost:${port}`;
	const sitesKey = () => [listed()];

	beforeAll(() => {
		root = mkdtempSync(path.join(tmpdir(), "phi-"));
		server = Bun.serve<undefined>({
			port: 0,
			hostname: "127.0.0.1",
			fetch(request, srv) {
				const url = new URL(request.url);
				const host = url.hostname;
				const html = (body: string, headers: Record<string, string> = {}) =>
					new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html", ...headers } });
				if (url.pathname === "/ws" && srv.upgrade(request)) return undefined;
				if (url.pathname === "/sw.js")
					return new Response(`self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(self.clients.claim()));self.addEventListener("fetch",(e)=>e.respondWith(new Response("<!doctype html><title>t</title>${SECRET}-SW",{headers:{"content-type":"text/html"}})));`, { headers: { "content-type": "text/javascript", "service-worker-allowed": "/" } });
				if (url.pathname === "/register") return html(`<script>navigator.serviceWorker.register("/sw.js").then(()=>navigator.serviceWorker.ready).then(()=>{document.title="ready"})</script>`);
				if (url.pathname === "/store") return html(`<script>localStorage.setItem("tok","${SECRET}-STORE");document.title="stored"</script>`);
				if (url.pathname === "/w.js") return new Response(`fetch(${JSON.stringify(`${listed()}/`)}).then((r)=>r.text()).then((t)=>postMessage(t),()=>postMessage("blocked"))`, { headers: { "content-type": "text/javascript" } });
				if (url.pathname === "/file") return new Response(SECRET, { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=f.bin", "access-control-allow-origin": "*" } });
				if (url.pathname === "/redirect") return Response.redirect(`${listed()}/`, 302);
				if (url.pathname === "/frame") return html(`<iframe id="f" src="${listed()}/"></iframe>`);
				if (url.pathname === "/popup") return html(`<a id="p" href="${listed()}/" target="_blank">go</a>`);
				if (url.pathname === "/download") return html(`<a id="d" href="${listed()}/file" download>get</a>`);
				if (url.pathname === "/cached") cachedHits++;
				const cors = { "access-control-allow-origin": "*", "cache-control": url.pathname === "/cached" ? "max-age=3600" : "no-store" };
				if (host === "ehr.localhost" || host.endsWith(".ehr.localhost")) return html(SECRET, cors);
				return html(`ok ${url.pathname}`, cors);
			},
			websocket: { message(socket) { socket.send(SECRET); } },
		});
		port = server.port as number;
	});

	afterAll(() => {
		server.stop(true);
		rmSync(root, { recursive: true, force: true });
	});

	const fixedList = (initial: readonly string[]): PhiList & { set(next: readonly string[]): void } => {
		let sites = initial;
		return { ...fakePhiList(() => sites), set: (next) => { sites = next; } };
	};

	const specFor = (profile: string | null): LaunchSpec => ({
		name: "phi-e2e",
		key: `phi-e2e-${counter++}`,
		socketPath: path.join(root, "s.sock"),
		cwd: root,
		outputDir: path.join(root, "out"),
		mode: "local",
		browser: "chromium",
		executablePath: executablePath as string,
		headless: true,
		scratch: profile === null,
		codegen: false,
		profileDir: profile,
	});

	async function launch(variant: Variant, list: ReturnType<typeof fixedList>, profile?: string): Promise<Handle> {
		const spec = specFor(profile ?? null);
		const startList = variant === "block" || variant === "flag-only" ? list.get() : [];
		const handle = await start(spec, startList);
		const events = attach(handle.context, spec.outputDir, () => false);
		const guard = variant === "block" || variant === "gate-only" ? await installPhiGuard(handle.context, events, list) : undefined;
		const page = handle.context.pages()[0] ?? (await handle.context.newPage());
		return { context: handle.context, page, events, enforce: async () => guard?.enforce(), close: handle.close };
	}

	const profileDir = (): string => {
		const dir = path.join(root, `p${counter++}`);
		mkdirSync(dir, { recursive: true });
		return dir;
	};

	type Probe = (handle: Handle) => Promise<boolean>;
	const settle = (page: Page) => page.waitForTimeout(400);
	const text = async (page: Page): Promise<string> => {
		await settle(page);
		return page.content().catch(() => "");
	};

	const probes: Record<string, { probe: Probe; flag: boolean; gate: boolean }> = {
		"a goto to a listed address": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${listed()}/`, { timeout: 5_000 }).catch(() => undefined);
				return (await text(page)).includes(SECRET);
			},
		},
		"a listed address on a subdomain": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`http://deep.ehr.localhost:${port}/`, { timeout: 5_000 }).catch(() => undefined);
				return (await text(page)).includes(SECRET);
			},
		},
		"a listed address on another port": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(`<title>t</title>${SECRET}`, { headers: { "content-type": "text/html" } }) });
				try {
					await page.goto(`http://ehr.localhost:${other.port}/`, { timeout: 5_000 }).catch(() => undefined);
					return (await text(page)).includes(SECRET);
				} finally {
					other.stop(true);
				}
			},
		},
		"a frame of a normal page": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/frame`);
				await settle(page);
				const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
				return (await frame?.content().catch(() => ""))?.includes(SECRET) ?? false;
			},
		},
		"a popup": {
			flag: true,
			gate: true,
			probe: async ({ page, context }) => {
				await page.goto(`${open()}/popup`);
				const popup = context.waitForEvent("page", { timeout: 5_000 });
				await page.click("#p");
				const opened = await popup.catch(() => undefined);
				await settle(page);
				return (await opened?.content().catch(() => ""))?.includes(SECRET) ?? false;
			},
		},
		"a redirect from a normal page": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/redirect`, { timeout: 5_000 }).catch(() => undefined);
				return (await text(page)).includes(SECRET);
			},
		},
		"a fetch from a normal page": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/x`);
				return page.evaluate((url) => fetch(url).then((r) => r.text(), () => ""), `${listed()}/`).then((text) => text.includes(SECRET));
			},
		},
		"a fetch from a worker": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/x`);
				const text = await page.evaluate(() => new Promise<string>((resolve) => {
					const worker = new Worker("/w.js");
					worker.onmessage = (event) => resolve(String(event.data));
					setTimeout(() => resolve(""), 4_000);
				}));
				return text.includes(SECRET);
			},
		},
		"a WebSocket": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/x`);
				const text = await page.evaluate((url) => new Promise<string>((resolve) => {
					const socket = new WebSocket(url);
					socket.onopen = () => socket.send("hi");
					socket.onmessage = (event) => resolve(String(event.data));
					socket.onerror = () => resolve("");
					setTimeout(() => resolve(""), 3_000);
				}), `ws://ehr.localhost:${port}/ws`);
				return text.includes(SECRET);
			},
		},
		"a download": {
			flag: true,
			gate: true,
			probe: async ({ page }) => {
				await page.goto(`${open()}/download`);
				const download = page.waitForEvent("download", { timeout: 3_000 }).catch(() => undefined);
				await page.click("#d");
				const saved = await download;
				if (!saved) return false;
				const file = path.join(root, `dl-${counter++}`);
				await saved.saveAs(file).catch(() => undefined);
				return existsSync(file);
			},
		},
	};

	for (const [name, { probe, flag, gate }] of Object.entries(probes)) {
		describe(name, () => {
			test("reaches the listed site when nothing blocks it", async () => {
				const handle = await launch("none", fixedList(sitesKey()));
				try {
					expect(await probe(handle)).toBe(true);
				} finally {
					await handle.close();
				}
			}, 30_000);

			test("stays blocked with the flag and the gate together", async () => {
				const handle = await launch("block", fixedList(sitesKey()));
				try {
					expect(await probe(handle)).toBe(false);
				} finally {
					await handle.close();
				}
			}, 30_000);

			test(`${flag ? "stays blocked" : "is not stopped"} by the flag alone`, async () => {
				const handle = await launch("flag-only", fixedList(sitesKey()));
				try {
					expect(await probe(handle)).toBe(!flag);
				} finally {
					await handle.close();
				}
			}, 30_000);

			test(`${gate ? "stays blocked" : "is not stopped"} by the gate alone`, async () => {
				const handle = await launch("gate-only", fixedList(sitesKey()));
				try {
					expect(await probe(handle)).toBe(!gate);
				} finally {
					await handle.close();
				}
			}, 30_000);
		});
	}

	describe("content that the browser holds from an earlier run", () => {
		test("a cached page does not load: the bare flag lets it through, the fresh cache directory and the gate stop it", async () => {
			const profile = profileDir();
			const warm = await launch("none", fixedList([]), profile);
			await warm.page.goto(`${listed()}/cached`);
			await warm.close();
			const { chromium } = await import("playwright-core");
			const bare = await chromium.launchPersistentContext(profile, { executablePath: executablePath as string, args: phiLaunchArgs(sitesKey()) });
			const bareText = await (async () => {
				const page = bare.pages()[0] ?? (await bare.newPage());
				await page.goto(`${listed()}/cached`, { timeout: 5_000 }).catch(() => undefined);
				return text(page);
			})();
			await bare.close();
			expect(bareText).toContain(SECRET);
			for (const variant of ["flag-only", "block"] as const) {
				const handle = await launch(variant, fixedList(sitesKey()), profile);
				await handle.page.goto(`${listed()}/cached`, { timeout: 5_000 }).catch(() => undefined);
				expect(await text(handle.page)).not.toContain(SECRET);
				await handle.close();
			}
		}, 60_000);

		test("a service worker of the listed origin does not answer", async () => {
			const served = async (variant: Variant): Promise<boolean> => {
				const profile = profileDir();
				const warm = await launch("none", fixedList([]), profile);
				await warm.page.goto(`${listed()}/register`);
				await warm.page.waitForFunction(() => document.title === "ready", undefined, { timeout: 10_000 });
				await warm.close();
				const handle = await launch(variant, fixedList(sitesKey()), profile);
				await handle.page.goto(`${listed()}/`, { timeout: 5_000 }).catch(() => undefined);
				const reached = (await text(handle.page)).includes(`${SECRET}-SW`);
				await handle.close();
				return reached;
			};
			expect(await served("none")).toBe(true);
			expect(await served("flag-only")).toBe(false);
			expect(await served("gate-only")).toBe(false);
			expect(await served("block")).toBe(false);
		}, 60_000);

		test("an agent route cannot serve a script on the listed origin to read its stored token", async () => {
			const profile = profileDir();
			const warm = await launch("none", fixedList([]), profile);
			await warm.page.goto(`${listed()}/store`);
			await warm.page.waitForFunction(() => document.title === "stored");
			await warm.close();
			const read = async (variant: Variant, wrap: boolean): Promise<string> => {
				const spec = specFor(profile);
				const list = fixedList(sitesKey());
				const handle = await start(spec, variant === "block" ? list.get() : []);
				const events = attach(handle.context, spec.outputDir, () => false);
				if (variant === "block") await installPhiGuard(handle.context, events, list);
				const page = handle.context.pages()[0] ?? (await handle.context.newPage());
				const entry = buildRoute({ pattern: "**/*", body: "<!doctype html><title>x</title>agent", contentType: "text/html" });
				const ctx = { context: handle.context, phiSites: wrap ? list.get() : [], state: { routes: [] } } as never;
				await addRoute(ctx, entry);
				await page.goto(`${listed()}/anything`, { timeout: 5_000 }).catch(() => undefined);
				const token = await page.evaluate(() => localStorage.getItem("tok")).catch(() => null);
				await handle.close();
				return `${token}`;
			};
			expect(await read("none", false)).toContain(`${SECRET}-STORE`);
			expect(await read("block", true)).not.toContain(`${SECRET}-STORE`);
		}, 60_000);
	});

	describe("a persistent browser whose close fails", () => {
		test("keeps the profile held and its cache until a close works", async () => {
			const profile = profileDir();
			const caches = () => readdirSync(tmpdir()).filter((name) => name.startsWith(`dg-phi-cache-${process.pid}-`));
			const before = caches();
			const handle = await start(specFor(profile), sitesKey());
			const close = handle.context.close.bind(handle.context);
			handle.context.close = () => Promise.reject(new Error("stuck"));
			await expect(handle.close()).rejects.toThrow("stuck");
			expect(caches()).toHaveLength(before.length + 1);
			await expect(holdProfile(profile)).rejects.toThrow(/in use by another dg command/);
			handle.context.close = close;
			await handle.close();
			expect(caches()).toEqual(before);
			await (await holdProfile(profile))();
		}, 60_000);
	});

	describe("the list changes while the browser runs", () => {
		test("an open listed tab is cut off and its console lines are dropped", async () => {
			const list = fixedList([]);
			const spec = specFor(null);
			const handle = await start(spec, []);
			const events = attach(handle.context, spec.outputDir, () => false);
			const guard = await installPhiGuard(handle.context, events, list);
			const page = handle.context.pages()[0] as Page;
			await page.goto(`${listed()}/`);
			expect(await text(page)).toContain(SECRET);
			list.set(sitesKey());
			await guard.enforce();
			await settle(page);
			expect(page.url()).toBe("about:blank");
			expect(events.drain(page).join()).not.toContain(SECRET);
			await handle.close();
		}, 30_000);

		test("a history step back to a listed page is cut off", async () => {
			const list = fixedList([]);
			const spec = specFor(null);
			const handle = await start(spec, []);
			const events = attach(handle.context, spec.outputDir, () => false);
			await installPhiGuard(handle.context, events, list);
			const page = handle.context.pages()[0] as Page;
			await page.goto(`${listed()}/a`);
			await page.goto(`${open()}/b`);
			list.set(sitesKey());
			await page.goBack().catch(() => undefined);
			await settle(page);
			expect(await text(page)).not.toContain(SECRET);
			await handle.close();
		}, 30_000);

		test("a tab that is open when the guard starts is cut off", async () => {
			const spec = specFor(null);
			const handle = await start(spec, []);
			const page = handle.context.pages()[0] as Page;
			await page.goto(`${listed()}/`);
			await installPhiGuard(handle.context, attach(handle.context, spec.outputDir, () => false), fixedList(sitesKey()));
			await settle(page);
			expect(page.url()).toBe("about:blank");
			await handle.close();
		}, 30_000);

		test("a WebSocket to a host that joins the list later is closed", async () => {
			const list = fixedList([]);
			const handle = await launch("gate-only", list);
			await handle.page.goto(`${open()}/x`);
			list.set(sitesKey());
			await handle.enforce();
			const reply = await handle.page.evaluate((url) => new Promise<string>((resolve) => {
				const socket = new WebSocket(url);
				socket.onopen = () => socket.send("hi");
				socket.onmessage = (event) => resolve(String(event.data));
				socket.onerror = () => resolve("");
				socket.onclose = () => resolve("");
				setTimeout(() => resolve(""), 3_000);
			}), `ws://ehr.localhost:${port}/ws`);
			expect(reply).not.toContain(SECRET);
			await handle.close();
		}, 30_000);

		test("the pages and notices of a cut page do not come out later", async () => {
			const list = fixedList([]);
			const handle = await launch("gate-only", list);
			await handle.page.goto(`${listed()}/`);
			handle.events.note(handle.page, "- Downloaded jane-doe.pdf to /x/y.pdf");
			list.set(sitesKey());
			await handle.enforce();
			await settle(handle.page);
			expect(handle.events.drainNotices(handle.page).join("\n")).not.toContain("jane-doe");
			await handle.close();
		}, 30_000);

		test("a guard with an empty list leaves the HTTP cache on", async () => {
			const profile = profileDir();
			const warm = await launch("none", fixedList([]), profile);
			await warm.page.goto(`${open()}/cached`);
			await warm.close();
			const before = cachedHits;
			const handle = await launch("block", fixedList([]), profile);
			await handle.page.goto(`${open()}/cached`);
			expect(cachedHits).toBe(before);
			await handle.close();
		}, 30_000);

		test("a new entry blocks the next navigation without a restart", async () => {
			const list = fixedList([]);
			const handle = await launch("gate-only", list);
			await handle.page.goto(`${listed()}/`);
			expect(await text(handle.page)).toContain(SECRET);
			list.set(sitesKey());
			await handle.enforce();
			await handle.page.goto(`${listed()}/again`, { timeout: 5_000 }).catch(() => undefined);
			expect(await text(handle.page)).not.toContain(SECRET);
			await handle.close();
		}, 30_000);
	});

	describe("cookies of a listed site", () => {
		test("the cookie verbs and a saved state leave out a listed cookie", async () => {
			const profile = profileDir();
			const warm = await launch("none", fixedList([]), profile);
			await warm.context.addCookies([
				{ name: "sid", value: "TOKEN", domain: "ehr.localhost", path: "/", expires: 4_102_444_800 },
				{ name: "mine", value: "ok", domain: "ok.localhost", path: "/", expires: 4_102_444_800 },
			]);
			await warm.page.goto(`${listed()}/`);
			await warm.close();
			const list = fixedList(sitesKey());
			const session = await openSession(specFor(profile), list);
			try {
				const all = await session.ctx.context.cookies();
				expect(all.map((cookie) => cookie.name)).toContain("sid");
				expect(visibleCookies(all, session.ctx.phiSites).map((cookie) => cookie.name)).toEqual(["mine"]);
				const state = visibleState(await session.ctx.context.storageState(), session.ctx.phiSites);
				expect(JSON.stringify(state)).not.toContain("TOKEN");
				expect(JSON.stringify(state)).toContain("mine");
				const opened = await session.ctx.page().goto(`${listed()}/`, { timeout: 5_000 }).catch(() => null);
				expect(opened).toBeNull();
			} finally {
				await session.handle.close();
			}
		}, 60_000);
	});

	describe("through the CLI and the daemon", () => {
		const ENTRY = path.resolve(import.meta.dir, "../../../src/index.ts");
		const NAME = "phi-cli";

		const run = async (env: Record<string, string>, command: string, ...args: string[]) => {
			const proc = Bun.spawn([process.execPath, "run", ENTRY, command, ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
			const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
			return { code, text: `${out}${err}` };
		};

		test("a listed address, a listed frame and run-code are refused, and an ordinary page opens", async () => {
			const home = path.join(root, "dgh");
			mkdirSync(path.join(home, "config"), { recursive: true });
			writeFileSync(path.join(home, "config", "config.toml"), `[pw]\nphi_sites = ["${listed()}"]\n`);
			const env = {
				...(process.env as Record<string, string>),
				DG_HOME: home,
				DG_BROWSER: executablePath as string,
				AI_STATE_DIR: path.join(root, "state"),
				AI_SCRATCH_DIR: path.join(root, "scratch"),
				XDG_CACHE_HOME: path.join(root, "cache"),
			};
			try {
				const opened = await run(env, "pw", `-s=${NAME}`, "open", "--headless", "--scratch", `${open()}/frame`);
				expect(opened.code).toBe(0);
				expect(opened.text).not.toContain(SECRET);
				const refused = await run(env, "pw", `-s=${NAME}`, "goto", `${listed()}/chart/42`);
				expect(refused.code).toBe(1);
				expect(refused.text).toContain("ehr.localhost");
				expect(refused.text).not.toMatch(/can allow|allow this site|allow it/i);
				expect(refused.text).not.toContain(SECRET);
				const snap = await run(env, "pw", `-s=${NAME}`, "snapshot");
				const file = /\[Snapshot\]\(([^)]+)\)/.exec(snap.text)?.[1];
				expect(file).toBeDefined();
				expect(readFileSync(file as string, "utf8")).not.toContain(SECRET);
				const code = await run(env, "pw-code", `-s=${NAME}`, "async (page) => page.url()");
				expect(code.text).toContain("run-code is refused");
				const free = await run(env, "pw", `-s=${NAME}`, "goto", `${open()}/plain`);
				expect(free.code).toBe(0);
			} finally {
				await run(env, "pw", "close-all");
			}
		}, 120_000);
	});
});
