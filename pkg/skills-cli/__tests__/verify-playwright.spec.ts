import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type CaptureRequest, type CaptureShot, pngSize } from "../src/verify/capture-model";
import { type Difference, diffReadings } from "../src/layout/diff";
import type { ControlRow } from "../src/layout/fingerprint";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { type StorageState, StateNotFoundError, save as saveState } from "../src/pw/core/states";
import { useTempEnv } from "../src/pw/test-support";
import { callInSubprocess } from "./module-call";
import { readVerdicts, verifyPaths, writeBoard } from "../src/verify/board";
import { captureSession, sectionFromCapture } from "../src/verify/capture";
import { parseManifest } from "../src/verify/manifest";
import { createHttpCapturer } from "../src/verify/http-capturer";
import { saveManifest } from "../src/verify/session";
import { loopbackStorageState, openPlaywrightCapturer, resolveVerifyBrowser, verifyBrowserAvailable } from "../src/verify/playwright-capturer";
import { startVerifyServer } from "../src/verify/serve";

setDefaultTimeout(60_000);

const browser = process.env.PW_E2E === "1" && verifyBrowserAvailable();

describe("resolveVerifyBrowser with a DG_BROWSER that is not a path", () => {
	test("stops with the mode-word error", () => {
		const saved = process.env["DG_BROWSER"];
		process.env["DG_BROWSER"] = "local";
		try {
			expect(() => resolveVerifyBrowser()).toThrow("DG_BROWSER is the browser executable path, not a pw mode. Next: set DG_PW_MODE=local.");
			expect(verifyBrowserAvailable()).toBe(false);
		} finally {
			if (saved === undefined) delete process.env["DG_BROWSER"];
			else process.env["DG_BROWSER"] = saved;
		}
	});
});

describe("resolveVerifyBrowser with a google-chrome that is a link to Blood Browser", () => {
	test("does not return the link", async () => {
		const dir = mkdtempSync(join(tmpdir(), "verify-blood-"));
		try {
			writeFileSync(join(dir, "blood-browser"), "#!/bin/sh\n", { mode: 0o755 });
			symlinkSync(join(dir, "blood-browser"), join(dir, "google-chrome"));
			const found = await callInSubprocess(join(import.meta.dir, "../src/verify/playwright-capturer.ts"), "resolveVerifyBrowser", {
				PATH: dir,
				DG_BROWSER: undefined,
				DG_VERIFY_BROWSER: undefined,
			});
			expect(found).not.toEqual({ ok: true, value: join(dir, "google-chrome") });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("playwright capture", () => {
	test.skipIf(!browser)("screenshots the fixture at mobile width when a CDP Chromium is present", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch() {
				return new Response(
					`<!doctype html><html lang="en" data-theme="light" data-scrolled="false"><head><title>After</title></head><body><h1>After home</h1><button type="button" data-verify-menu aria-expanded="false">Open menu</button><div style="height:2400px">spacer</div></body></html>`,
					{ headers: { "Content-Type": "text/html; charset=utf-8" } },
				);
			},
		});
		const capturer = await openPlaywrightCapturer({ noSandbox: true });
		try {
			const shot = await capturer.shot({
				url: `http://127.0.0.1:${server.port}/`,
				headers: { "x-seed-role": "admin" },
				cookies: [],
				width: 390,
				height: 844,
				theme: "light",
				state: "default",
				menuSelector: "[data-verify-menu]",
			});
			expect(shot.engine).toBe("playwright");
			expect(pngSize(shot.png)).toEqual({ width: 390, height: 844 });
			expect(shot.html).toContain("After home");
		} finally {
			await capturer.close();
			server.stop(true);
		}
	});

	test.skipIf(!browser)("fails on an error status, refuses off-machine requests, and skips a hidden menu", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/missing") return new Response("gone", { status: 404 });
				if (path === "/away") return Response.redirect("http://example.invalid/", 302);
				const html = `<!doctype html><html lang="en"><head><title>T</title></head><body><img src="http://example.invalid/x.png" alt=""><button type="button" data-verify-menu style="display:none">Menu</button></body></html>`;
				return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
			},
		});
		const capturer = await openPlaywrightCapturer({ noSandbox: true });
		const request = (path: string, state: "default" | "menu" = "default") => ({
			url: `http://127.0.0.1:${server.port}${path}`,
			headers: {},
			cookies: [],
			width: 1440,
			height: 900,
			theme: "light" as const,
			state,
			menuSelector: "[data-verify-menu]",
		});
		try {
			await expect(capturer.shot(request("/missing"))).rejects.toThrow("HTTP 404");
			await expect(capturer.shot(request("/away"))).rejects.toThrow("verify refused a request to http://example.invalid/");
			const shot = await capturer.shot(request("/", "menu"));
			expect(shot.menuFound).toBe(false);
		} finally {
			await capturer.close();
			server.stop(true);
		}
	});
});

describe("layout fingerprint in a browser", () => {
	const ROOT = '[data-verify-root="demo"]';
	const PAGE = `<!doctype html><html lang="en"><head><title>Demo</title><style>
body{margin:0;font:16px sans-serif}
main{min-height:100vh;display:flex;flex-direction:column;padding:16px;box-sizing:border-box}
#header-action{display:none}
#add-note{margin-top:auto;height:40px}
#bottom-bar{position:fixed;left:0;right:0;bottom:0;height:80px;background:#222;z-index:10}
.spacer{height:2400px}
</style></head><body>
<main data-verify-root="demo">
<button id="header-action" type="button">Share</button>
<button id="top-link" type="button">Top action</button>
<div class="spacer"></div>
<button id="add-note" type="button" data-testid="add-note">Add a note...</button>
</main>
<div id="bottom-bar"></div>
<div id="protobar" role="toolbar" aria-label="Prototype decision"><button type="button">Approve</button></div>
</body></html>`;

	const bare = (body: string) =>
		`<!doctype html><html lang="en"><head><title>Demo</title><style>body{margin:0;font:16px sans-serif}</style></head><body><main data-verify-root="demo">${body}</main></body></html>`;

	async function withPage<T>(run: (request: (extra?: Partial<CaptureRequest>) => CaptureRequest, capturer: Awaited<ReturnType<typeof openPlaywrightCapturer>>) => Promise<T>, page = PAGE): Promise<T> {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
		});
		const capturer = await openPlaywrightCapturer({ noSandbox: true });
		try {
			return await run(
				(extra = {}) => ({
					url: `http://127.0.0.1:${server.port}/`,
					headers: {},
					cookies: [],
					width: 1440,
					height: 900,
					theme: "light",
					state: "default",
					menuSelector: "[data-verify-menu]",
					fingerprintRoot: ROOT,
					...extra,
				}),
				capturer,
			);
		} finally {
			await capturer.close();
			server.stop(true);
		}
	}

	function controls(shot: CaptureShot): ControlRow[] {
		if (!shot.fingerprint || "error" in shot.fingerprint) throw new Error("no fingerprint");
		return shot.fingerprint.controls;
	}

	test.skipIf(!browser)("reports a control under a fixed bar as occluded and a display:none control as hidden", async () => {
		await withPage(async (request, capturer) => {
			const shot = await capturer.shot(request());
			const rows = controls(shot);
			const share = rows.find((row) => row.name === "Share");
			const note = rows.find((row) => row.testid === "add-note");
			expect(share?.visible).toBe(false);
			expect(note?.visible).toBe(true);
			expect(note?.occluded).toBe(true);
			expect(note?.occluder).toBe("div#bottom-bar");
			expect(rows.map((row) => row.name)).not.toContain("Approve");
			expect(note?.band).toBe("bottom");
			const top = rows.find((row) => row.name === "Top action");
			expect(top?.band).toBe("top");
			expect(top?.occluded).toBe(false);
			expect(note?.box.x).toBeGreaterThanOrEqual(0);
			expect(note?.box.y).toBeGreaterThan(top?.box.y ?? 0);
		});
	});

	test.skipIf(!browser)("scrolls a control below the fold into view before testing occlusion", async () => {
		await withPage(async (request, capturer) => {
			const shot = await capturer.shot(request({ height: 700 }));
			const note = controls(shot).find((row) => row.testid === "add-note");
			expect(note?.occluded).toBe(true);
			expect(note?.box.y).toBeGreaterThan(2000);
		});
	});

	test.skipIf(!browser)("does not call a rounded button occluded by its own container", async () => {
		const page = bare('<div style="padding:20px"><button id="pill" type="button" style="border-radius:999px;width:120px;height:40px">Pill</button></div>');
		await withPage(async (request, capturer) => {
			const pill = controls(await capturer.shot(request())).find((row) => row.name === "Pill");
			expect(pill?.visible).toBe(true);
			expect(pill?.occluded).toBe(false);
		}, page);
	});

	test.skipIf(!browser)("reports a button clipped by its own ancestor as occluded", async () => {
		const page = bare('<div style="height:300px"><header style="height:0;overflow:hidden"><button type="button">Menu</button></header></div>');
		await withPage(async (request, capturer) => {
			const menu = controls(await capturer.shot(request())).find((row) => row.name === "Menu");
			expect(menu?.visible).toBe(true);
			expect(menu?.occluded).toBe(true);
		}, page);
	});

	test.skipIf(!browser)("reports a header button clipped in the prototype but shown in the build", async () => {
		const clipped = bare('<header style="max-height:0;overflow:hidden"><button type="button">Menu</button></header><section style="height:300px">Content</section>');
		const shown = bare('<header><button type="button">Menu</button></header><section style="height:300px">Content</section>');
		const read = (page: string) =>
			withPage(async (request, capturer) => {
				const shot = await capturer.shot(request());
				if (!shot.fingerprint || "error" in shot.fingerprint) throw new Error("no fingerprint");
				return {
					viewport: "desktop",
					width: 1440,
					height: 900,
					theme: "light",
					themeApplied: shot.fingerprint.themeApplied,
					root: shot.fingerprint.root,
					controls: shot.fingerprint.controls,
				} as const;
			}, page);
		const expected = await read(clipped);
		const found = await read(shown);
		expect(expected.controls[0]?.occluded).toBe(true);
		expect(found.controls[0]?.occluded).toBe(false);
		const rows = diffReadings(expected, found, { viewport: "desktop", theme: "light", role: "admin" });
		expect(rows.map((row) => row.kind)).toEqual(["occluded"]);
	});

	test.skipIf(!browser)("reports the applied theme from the color scheme", async () => {
		await withPage(async (request, capturer) => {
			const dark = await capturer.shot(request({ theme: "dark" }));
			const light = await capturer.shot(request({ theme: "light" }));
			expect(dark.fingerprint && "themeApplied" in dark.fingerprint && dark.fingerprint.themeApplied).toBe("dark");
			expect(light.fingerprint && "themeApplied" in light.fingerprint && light.fingerprint.themeApplied).toBe("light");
		});
	});

	test.skipIf(!browser)("reports a missing root as an error object", async () => {
		await withPage(async (request, capturer) => {
			const shot = await capturer.shot(request({ fingerprintRoot: '[data-verify-root="other"]' }));
			expect(shot.fingerprint).toEqual({ error: 'root: found 0 visible [data-verify-root="other"]' });
		});
	});

	test.skipIf(!browser)("reads a root behind a login after it opens the sign-in page in the same browser", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req) {
				const url = new URL(req.url);
				const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
				if (url.pathname === "/prototype-signin" || (url.pathname === "/Login/signin" && req.method === "POST"))
					return new Response(null, {
						status: 302,
						headers: { Location: "/", "Set-Cookie": "dummy-session=dummy-value; Path=/; HttpOnly" },
					});
				if (url.pathname === "/prototype-signin-form")
					return html(
						'<!doctype html><html lang="en"><head><title>Sign in</title></head><body><form method="post" action="/Login/signin"><input type="hidden" name="Username" value="dummy-user"></form><script>setTimeout(() => document.forms[0].submit(), 200)</script></body></html>',
					);
				if (url.pathname === "/Login/SignIn") return html(bare("<p>Sign in</p>").replace(' data-verify-root="demo"', ""));
				if (!(req.headers.get("cookie") ?? "").includes("dummy-session=dummy-value"))
					return new Response(null, { status: 302, headers: { Location: `/Login/SignIn?ReturnUrl=${encodeURIComponent(url.pathname)}` } });
				return html(bare('<button type="button">Add note</button>'));
			},
		});
		const capturer = await openPlaywrightCapturer({ noSandbox: true });
		const request = (extra: Partial<CaptureRequest> = {}): CaptureRequest => ({
			url: `http://127.0.0.1:${server.port}/sms`,
			headers: {},
			cookies: [],
			width: 1440,
			height: 900,
			theme: "light",
			state: "default",
			menuSelector: "[data-verify-menu]",
			fingerprintRoot: ROOT,
			...extra,
		});
		try {
			const anonymous = await capturer.shot(request());
			expect(anonymous.fingerprint).toEqual({ error: `root: found 0 visible ${ROOT}` });
			expect(new URL(anonymous.finalUrl).pathname).toBe("/Login/SignIn");
			for (const path of ["/prototype-signin", "/prototype-signin-form"]) {
				const signedIn = await capturer.shot(request({ signIn: `http://127.0.0.1:${server.port}${path}` }));
				expect(new URL(signedIn.finalUrl).pathname).toBe("/sms");
				expect(signedIn.fingerprint && "controls" in signedIn.fingerprint && signedIn.fingerprint.controls.map((row) => row.name)).toEqual(["Add note"]);
			}
		} finally {
			await capturer.close();
			server.stop(true);
		}
	});

	test.skipIf(!browser)("waits for an opacity entrance animation on the root before it reads the layout", async () => {
		const page = `<!doctype html><html lang="en"><head><title>Demo</title><style>body{margin:0;font:16px sans-serif}@keyframes enter{from{opacity:0}to{opacity:1}}main{animation:enter 300ms ease-out 700ms both}</style></head><body><main data-verify-root="demo"><button type="button">Add note</button></main></body></html>`;
		await withPage(async (request, capturer) => {
			const shot = await capturer.shot(request());
			expect(shot.fingerprint && "controls" in shot.fingerprint && shot.fingerprint.controls.map((row) => row.name)).toEqual(["Add note"]);
		}, page);
	});

	test.skipIf(!browser)("does not wait on an infinite animation and still reads the root", async () => {
		const page = `<!doctype html><html lang="en"><head><title>Demo</title><style>body{margin:0;font:16px sans-serif}@keyframes pulse{from{opacity:.6}to{opacity:1}}main{animation:pulse 1s infinite alternate}</style></head><body><main data-verify-root="demo"><button type="button">Add note</button></main></body></html>`;
		await withPage(async (request, capturer) => {
			const started = Date.now();
			const shot = await capturer.shot(request());
			expect(Date.now() - started).toBeLessThan(2_000);
			expect(shot.fingerprint && "controls" in shot.fingerprint).toBe(true);
		}, page);
	});

	test.skipIf(!browser)("hides the prototype chrome only when a fingerprint root is requested", async () => {
		await withPage(async (request, capturer) => {
			const plain = await capturer.shot(request({ fingerprintRoot: undefined }));
			const read = await capturer.shot(request());
			expect(plain.fingerprint).toBeUndefined();
			expect(plain.html).not.toMatch(/id="protobar"[^>]*display: none/);
			expect(read.html).toMatch(/id="protobar"[^>]*display: none/);
		});
	});
});

describe("review board in a browser", () => {
	test.skipIf(!browser)("an approve click saves the verdict through the CSP and the same-origin check", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-click-"));
		const paths = verifyPaths(dir);
		writeBoard(paths, {
			name: "click",
			sections: [{ id: "home-r1", title: "Home", images: [{ label: "desktop · home", before: "missing", after: "missing" }] }],
			pending: [],
		});
		const server = await startVerifyServer({ name: "click", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.goto(`http://127.0.0.1:${server.port}/#home-r1`);
			await page.waitForSelector("#approve svg");
			await page.click("#approve");
			await page.waitForFunction(() => location.hash === "#overview");
			expect(readVerdicts(paths)["home-r1"]).toMatchObject({ status: "approved", note: "" });
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("the tab closes itself after the last approve, but not when opened already finished or kept open", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-close-"));
		const paths = verifyPaths(dir);
		const round = (id: string) => ({ id, title: id, images: [{ label: "desktop · light · a", before: "missing", after: "missing" }] });
		const approved = { status: "approved", note: "", at: "t" };
		writeBoard(paths, { name: "close", sections: [round("a-r1")], pending: [] });
		writeFileSync(paths.verdicts, JSON.stringify({ "a-r1": approved }));
		const server = await startVerifyServer({ name: "close", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.addInitScript(() => {
				localStorage.setItem("verify-mode", "light");
				window.close = () => Object.assign(window, { closed_: true });
			});
			const closed = () => page.evaluate(() => Boolean((window as unknown as { closed_?: boolean }).closed_));
			await page.goto(`http://127.0.0.1:${server.port}/#overview`);
			await page.waitForSelector("#end h2");
			await page.waitForTimeout(1500);
			expect(await page.textContent("#end")).not.toContain("Closing this tab");
			expect(await closed()).toBe(false);

			writeBoard(paths, { name: "close", sections: [round("a-r1"), round("b-r1")], pending: [] });
			await page.goto(`http://127.0.0.1:${server.port}/#b-r1`);
			await page.reload();
			await page.waitForSelector("#approve svg");
			await page.click("#approve");
			await page.waitForFunction(() => document.getElementById("end")?.textContent?.includes("Closing this tab in"));
			await page.waitForFunction(() => Boolean((window as unknown as { closed_?: boolean }).closed_), undefined, { timeout: 8000 });

			writeBoard(paths, { name: "close", sections: [round("a-r1"), round("b-r1"), round("c-r1")], pending: [] });
			await page.goto(`http://127.0.0.1:${server.port}/#c-r1`);
			await page.reload();
			await page.waitForSelector("#approve svg");
			await page.click("#approve");
			await page.waitForFunction(() => document.getElementById("end")?.textContent?.includes("Closing this tab in"));
			await page.click("#end button:text('Keep open')");
			expect(await page.textContent("#end")).toContain("This tab stays open.");
			await page.waitForTimeout(6000);
			expect(await closed()).toBe(false);
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("zoom opens from the keyboard, a skip then approve resolves, and the app link and narrow rounds show", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-fixes-"));
		const paths = verifyPaths(dir);
		const image = { label: "desktop · light · a", before: "/shots/a-r1/before.png", after: "/shots/a-r1/after.png" };
		writeBoard(paths, {
			name: "fixes",
			stackUrl: "http://127.0.0.1:4002/",
			sections: [
				{ id: "a-r1", title: "A", round: 1, images: [image] },
				{ id: "a-r2", title: "A", round: 2, follows: "a-r1", images: [image] },
				{ id: "b-r1", title: "B", round: 1, images: [image], stackUrl: "javascript:alert(1)" } as never,
			],
			pending: [],
		});
		writeFileSync(
			paths.verdicts,
			JSON.stringify({ "a-r1": { status: "skip", note: "", at: "t" }, "a-r2": { status: "approved", note: "", at: "t" } }),
		);
		const server = await startVerifyServer({ name: "fixes", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.addInitScript(() => localStorage.setItem("verify-mode", "light"));
			await page.goto(`http://127.0.0.1:${server.port}/#a-r2`);
			await page.waitForSelector(".zoom-btn");
			expect(await page.getAttribute(".live-link", "href")).toBe("http://127.0.0.1:4002/");
			expect(await page.getAttribute(".live-link", "rel")).toBe("noopener noreferrer");
			await page.focus(".zoom-btn");
			await page.keyboard.press("Enter");
			expect(await page.evaluate(() => (document.getElementById("zoom") as HTMLDialogElement).open)).toBe(true);
			await page.keyboard.press("Escape");

			await page.goto(`http://127.0.0.1:${server.port}/#b-r1`);
			await page.reload();
			await page.waitForSelector(".zoom-btn");
			expect(await page.locator(".live-link").count()).toBe(0);

			writeFileSync(
				paths.verdicts,
				JSON.stringify({
					"a-r1": { status: "skip", note: "", at: "t" },
					"a-r2": { status: "approved", note: "", at: "t" },
					"b-r1": { status: "approved", note: "", at: "t" },
				}),
			);
			await page.goto(`http://127.0.0.1:${server.port}/#overview`);
			await page.reload();
			await page.waitForSelector("#end h2");
			expect(await page.textContent("#end h2")).toBe("All approved");

			await page.setViewportSize({ width: 768, height: 1024 });
			const fold = page.locator("#toc li.has-fold .fold").first();
			if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
			expect(await page.locator("#toc .timeline:not([hidden]) li").count()).toBe(2);
			expect(await page.locator("#toc .timeline li button").first().isVisible()).toBe(true);
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768);
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("the tab title, favicon, and desktop alert report waiting rounds, and more versions saves", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-tab-"));
		const paths = verifyPaths(dir);
		const image = (label: string) => ({ label, before: "missing", after: "missing" });
		const nav = {
			id: "nav-r1",
			title: "Nav",
			round: 1,
			images: [],
			variants: [
				{ key: "A", images: [image("desktop · light · a")] },
				{ key: "B", images: [image("desktop · light · b")] },
			],
		};
		const board = { name: "tab", title: "Settings polish", sections: [nav, { id: "home-r1", title: "Home", round: 1, images: [image("desktop · light · home")] }], pending: [] };
		writeBoard(paths, board);
		const server = await startVerifyServer({ name: "tab", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			page.on("console", (message) => {
				if (message.text().includes("Content Security Policy")) errors.push(message.text());
			});
			await page.addInitScript(() => {
				localStorage.setItem("verify-mode", "light");
				const shown: { title: string; body: string }[] = [];
				Object.assign(window, { shown });
				class FakeNotification {
					static permission = "default";
					static requestPermission = async () => {
						FakeNotification.permission = "granted";
						return "granted";
					};
					onclick: (() => void) | null = null;
					constructor(title: string, options: { body: string }) {
						shown.push({ title, body: options.body });
					}
					close() {}
				}
				Object.assign(window, { Notification: FakeNotification });
			});
			await page.goto(`http://127.0.0.1:${server.port}/#nav-r1`);
			await page.waitForSelector("#toc .attention button svg");
			expect(await page.title()).toBe("(2) Nav r1 · Settings polish");
			expect(await page.textContent("aside h1")).toBe("Settings polish");
			expect(await page.getAttribute("#favicon", "href")).toStartWith("data:image/png;base64,");
			expect(await page.textContent(".shot-note-btn")).toBe("Note on this");

			const attention = "#toc .attention button";
			expect(await page.locator("#notify").count()).toBe(0);
			expect((await page.getAttribute(attention, "class")) ?? "").not.toContain("alerts-on");
			await page.click(attention);
			await page.waitForFunction(() => location.hash === "#home-r1");
			expect((await page.getAttribute(attention, "class")) ?? "").toContain("alerts-on");
			await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
			writeBoard(paths, { ...board, sections: [...board.sections, { id: "forms-r1", title: "Forms", round: 1, images: [image("desktop · light · forms")] }] });
			await page.waitForFunction(() => document.title.includes("● New round"), undefined, { timeout: 15_000 });
			expect(await page.title()).toBe("(3) ● New round · Forms r1 · Settings polish");
			expect(await page.evaluate(() => (window as unknown as { shown: unknown[] }).shown)).toEqual([
				{ title: "Settings polish: a round is ready", body: "Forms" },
			]);
			await page.evaluate(() => {
				Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
				document.dispatchEvent(new Event("visibilitychange"));
			});
			expect(await page.title()).toBe("(3) Forms r1 · Settings polish");

			await page.goto(`http://127.0.0.1:${server.port}/#nav-r1`);
			await page.reload();
			await page.waitForSelector("#v-more svg");
			expect(await page.evaluate(() => document.getElementById("v-more")?.previousElementSibling?.classList.contains("pk-reject"))).toBe(true);
			await page.click("#v-more");
			await page.waitForFunction(() => location.hash === "#home-r1");
			expect(readVerdicts(paths)["nav-r1"]).toMatchObject({ status: "more", note: "" });
			expect(readVerdicts(paths)["nav-r1"]?.variant).toBeUndefined();
			expect(await page.title()).toBe("(2) Home r1 · Settings polish");
			expect(await page.isHidden("#v-more")).toBe(true);

			await page.evaluate(() =>
				fetch("/api/verdicts", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ "home-r1": { status: "approved", note: "" }, "forms-r1": { status: "approved", note: "" } }),
				}),
			);
			await page.reload();
			await page.waitForSelector(`${attention} svg`);
			expect((await page.getAttribute(attention, "class")) ?? "").toContain("caught-up");
			await page.click(attention);
			expect(await page.textContent("#toast")).toBe("All caught up.");
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("change highlights, the compact nav, and the multi-line note work under the CSP", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-highlight-"));
		const paths = verifyPaths(dir);
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		const draw = async (file: string, boxes: string) => {
			const shot = await pw.newPage({ viewport: { width: 240, height: 160 } });
			await shot.setContent(`<body style="margin:0;background:#fff">${boxes}</body>`);
			await shot.screenshot({ path: join(paths.shotsDir, "a-r1", file) });
			await shot.close();
		};
		const box = (x: number, y: number) => `<div style="position:absolute;left:${x}px;top:${y}px;width:40px;height:30px;background:#c00"></div>`;
		Bun.spawnSync(["mkdir", "-p", join(paths.shotsDir, "a-r1")]);
		await draw("before.png", "");
		await draw("after.png", box(20, 20) + box(150, 100));
		writeBoard(paths, {
			name: "hl",
			sections: [
				{
					id: "a-r1",
					title: "A",
					images: [
						{ label: "desktop · light · both", before: "/shots/a-r1/before.png", after: "/shots/a-r1/after.png" },
						{ label: "desktop · light · new", before: "missing", after: "/shots/a-r1/after.png" },
					],
				},
			],
			pending: [],
		});
		const server = await startVerifyServer({ name: "hl", paths, port: 0 });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			page.on("console", (message) => {
				if (message.text().includes("Content Security Policy")) errors.push(message.text());
			});
			await page.addInitScript(() => localStorage.setItem("verify-mode", "light"));
			await page.goto(`http://127.0.0.1:${server.port}/#a-r1`);
			await page.waitForSelector(".hl-stat");
			const first = page.locator(".shot").nth(0);
			expect(await first.locator(".hl-stat").textContent()).toBe("2 changed areas");
			expect(await first.locator(".hl-box").count()).toBe(4);
			expect(await first.locator("figure").nth(1).locator(".hl-badge").allTextContents()).toEqual(["1", "2"]);
			const second = page.locator(".shot").nth(1);
			expect(await second.locator(".hl-stat, .hl-box").count()).toBe(0);
			const views = first.locator(".view-switch button");
			expect(await views.allTextContents()).toEqual(["Side by side", "Before", "After"]);
			expect(await views.evaluateAll((list) => list.map((b) => b.getAttribute("aria-pressed")))).toEqual(["true", "false", "false"]);
			expect(await second.locator(".view-switch").count()).toBe(0);
			await views.nth(2).click();
			expect(await first.locator(".pair").getAttribute("class")).toContain("only-after");
			expect(await first.locator("figure").nth(0).isHidden()).toBe(true);
			expect(await first.locator("figure").nth(1).isVisible()).toBe(true);
			await page.keyboard.press("ArrowLeft");
			expect(await first.locator(".pair").getAttribute("class")).toContain("only-before");
			expect(await views.evaluateAll((list) => list.map((b) => b.getAttribute("aria-pressed")))).toEqual(["false", "true", "false"]);
			expect(await first.locator("figure").nth(1).isHidden()).toBe(true);
			await page.keyboard.press("ArrowLeft");
			expect(await first.locator(".pair").getAttribute("class")).not.toMatch(/only-/);
			expect(await page.getAttribute("#hl-btn", "aria-pressed")).toBe("true");
			await page.click("#hl-btn");
			expect(await page.locator(".hl-box, .hl-stat").count()).toBe(0);
			expect(await page.evaluate(() => localStorage.getItem("verify-highlight"))).toBe("off");
			await page.reload();
			await page.waitForSelector("#hl-btn svg");
			expect(await page.getAttribute("#hl-btn", "aria-pressed")).toBe("false");
			expect(await page.locator(".hl-box").count()).toBe(0);
			await page.click("#hl-btn");
			await page.waitForSelector(".hl-stat");
			expect(await page.locator(".hl-box").count()).toBe(4);

			await page.evaluate(() => localStorage.setItem("verify-nav-w", "500"));
			await page.reload();
			await page.waitForSelector("#nav-compact svg");
			await page.click("#nav-compact");
			expect(await page.evaluate(() => document.documentElement.classList.contains("nav-compact"))).toBe(true);
			expect(Math.round(await page.evaluate(() => document.querySelector("aside")?.getBoundingClientRect().width ?? 0))).toBe(76);
			await page.click("#nav-compact");
			expect(await page.evaluate(() => [document.documentElement.style.getPropertyValue("--nav-w"), localStorage.getItem("verify-nav-w")])).toEqual(["", null]);

			await page.click("#note-btn");
			await page.type("#note", "one");
			await page.keyboard.press("Shift+Enter");
			await page.type("#note", "two");
			await page.keyboard.press("Enter");
			expect(await page.inputValue("#note")).toBe("one\ntwo");
			expect(readVerdicts(paths)).toEqual({});
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("a screenshot note saves with the verdict and every working item animates", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-shotnote-"));
		const paths = verifyPaths(dir);
		const round = (id: string) => ({ id, title: id, images: [{ label: "desktop · light · a", before: "missing", after: "missing" }] });
		writeBoard(paths, {
			name: "notes",
			sections: [round("a-r1"), round("b-r1"), round("c-r1")],
			pending: [
				{ key: "d", title: "D" },
				{ key: "e", title: "E" },
			],
		});
		const server = await startVerifyServer({ name: "notes", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.addInitScript(() => localStorage.setItem("verify-mode", "light"));
			await page.goto(`http://127.0.0.1:${server.port}/#a-r1`);
			await page.waitForSelector(".shot-note-btn svg");
			const animated = (selector: string) =>
				page.evaluate((sel) => [...document.querySelectorAll(sel)].map((node) => node.classList.contains("calm")), selector);
			expect(await animated("#toc .orb:not(.orb-count)")).toEqual([false, true, true]);
			expect(await animated("#toc .dot.working")).toEqual([false, false]);
			await page.click(".shot-note-btn");
			await page.fill(".shot-note input", "Header clips");
			expect(await page.getAttribute("#approve", "class")).toContain("with-note");
			await page.click("#approve");
			await page.waitForFunction(() => location.hash === "#b-r1");
			expect(readVerdicts(paths)["a-r1"]).toMatchObject({
				status: "approved",
				note: "[desktop · light · a] Header clips",
				mainNote: "",
				shotNotes: { "desktop · light · a": "Header clips" },
			});
			expect(await animated("#toc .orb:not(.orb-count)")).toEqual([false, true]);
			await page.goto(`http://127.0.0.1:${server.port}/#a-r1`);
			await page.reload();
			await page.waitForSelector("#decided-pill:not([hidden])");
			expect(await page.textContent(".shot-note blockquote")).toBe("Header clips");
			await page.click("#change");
			expect(await page.inputValue(".shot-note input")).toBe("Header clips");
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("a version round switches by key, filters by theme, refreshes live, and saves the pick", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-variant-"));
		const paths = verifyPaths(dir);
		const image = (label: string) => ({ label, before: "missing", after: "missing" });
		const board = {
			name: "pick",
			sections: [
				{
					id: "nav-r1",
					title: "Nav",
					images: [],
					variants: [
						{ key: "A", label: "Tabs", images: [image("desktop · light · tabs")] },
						{ key: "B", label: "Rail", images: [image("desktop · light · rail")] },
					],
				},
			],
			pending: [],
		};
		writeBoard(paths, board);
		const server = await startVerifyServer({ name: "pick", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.addInitScript(() => localStorage.setItem("verify-mode", "light"));
			await page.goto(`http://127.0.0.1:${server.port}/#nav-r1`);
			await page.waitForSelector("#approve svg");
			expect(await page.textContent("#v-label")).toBe("A · Tabs");
			expect(await page.isHidden("#prev")).toBe(true);
			await page.keyboard.press("2");
			expect(await page.textContent("#v-label")).toBe("B · Rail");
			expect(await page.evaluate(() => location.hash)).toBe("#nav-r1:B");
			expect(await page.textContent("#shots h3")).toBe("desktop · light · rail");
			await page.click("#shot-mode");
			expect(await page.textContent("#shots")).toContain("No dark screenshots for this round");
			await page.click("#mode");
			writeBoard(paths, { ...board, sections: [{ ...board.sections[0], title: "Nav bar" }] });
			await page.waitForFunction(() => document.getElementById("sec-title")?.textContent === "Nav bar", undefined, {
				timeout: 15_000,
			});
			expect(await page.textContent("#v-label")).toBe("B · Rail");
			await page.click("#approve");
			await page.waitForFunction(() => location.hash === "#overview");
			expect(readVerdicts(paths)["nav-r1"]).toMatchObject({ status: "approved", note: "", variant: "B" });
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("the layout pill and table gate approve until each difference is accepted", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-layout-"));
		const paths = verifyPaths(dir);
		const side = (band: string) => ({ path: `button.add-${band}`, box: { x: 0, y: 0, w: 100, h: 40 }, band, hband: "left", visible: true });
		const row = (id: string, kind: Difference["kind"], theme: Difference["theme"]): Difference => ({
			id,
			viewport: "desktop",
			theme,
			role: "admin",
			kind,
			control: { role: "button", name: "Add note", testid: null },
			expected: side("bottom"),
			found: side("top"),
		});
		writeBoard(paths, {
			name: "layout",
			sections: [
				{
					id: "notes-r1",
					title: "Notes",
					round: 1,
					images: [{ label: "desktop · light · default", before: "missing", after: "missing" }],
					checks: { layout: { status: "fail", differences: [row("d-1", "moved", "light"), row("d-2", "visibility", "dark")] } },
				},
			],
			pending: [],
		});
		const server = await startVerifyServer({ name: "layout", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			await page.addInitScript(() => localStorage.setItem("verify-mode", "light"));
			await page.goto(`http://127.0.0.1:${server.port}/#notes-r1`);
			await page.waitForSelector(".layout-table");
			expect(await page.textContent('#sec-checks [data-check="Layout"]')).toBe("Layout: 2 differences, 2 unaccepted");
			expect(await page.locator(".layout-table tbody tr").count()).toBe(2);
			expect(await page.textContent(".layout-table tbody tr:first-child")).toContain("bottom left, visible");
			expect(await page.textContent(".layout-table tbody tr:first-child")).toContain("top left, visible");

			await page.click("#approve");
			await page.waitForFunction(() => document.getElementById("toast")?.textContent === "accept each layout difference or add a note");
			expect(readVerdicts(paths)).toEqual({});
			expect(await page.evaluate(() => location.hash)).toBe("#notes-r1");

			await page.check('input[aria-label="Accept all layout differences"]');
			expect(await page.textContent('#sec-checks [data-check="Layout"]')).toBe("Layout: 2 differences, 0 unaccepted");
			await page.uncheck(".layout-table tbody tr:last-child input");
			expect(await page.textContent('#sec-checks [data-check="Layout"]')).toBe("Layout: 2 differences, 1 unaccepted");
			await page.check(".layout-table tbody tr:last-child input");
			await page.setViewportSize({ width: 390, height: 844 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
			expect(await page.evaluate(() => { const box = document.querySelector(".layout-diff") as HTMLElement; return box.scrollWidth <= box.clientWidth; })).toBe(true);
			expect(await page.isVisible('input[aria-label="Accept all layout differences"]')).toBe(true);
			expect(await page.locator(".layout-table tbody tr:first-child td").evaluateAll((cells) => cells.map((cell) => (cell as HTMLElement).dataset.label))).toEqual(["Viewport", "Theme", "Role", "Kind", "Control", "Expected", "Found", "Accept"]);
			await page.click("#approve");
			await page.waitForFunction(() => location.hash === "#overview");
			expect(readVerdicts(paths)["notes-r1"]).toMatchObject({ status: "approved", note: "", layout: ["d-1", "d-2"] });
			expect(errors).toEqual([]);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("the overview stays open while a stored approve leaves a layout difference unaccepted", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-board-layout-open-"));
		const paths = verifyPaths(dir);
		const side = { path: "button.add", box: { x: 0, y: 0, w: 100, h: 40 }, band: "bottom", hband: "left", visible: true };
		const difference: Difference = {
			id: "d-1",
			viewport: "desktop",
			theme: "light",
			role: "admin",
			kind: "moved",
			control: { role: "button", name: "Add note", testid: null },
			expected: side,
			found: { ...side, band: "top" },
		};
		writeBoard(paths, {
			name: "layout",
			sections: [
				{
					id: "notes-r1",
					title: "Notes",
					round: 1,
					images: [{ label: "desktop · light · default", before: "missing", after: "missing" }],
					checks: { layout: { status: "fail", differences: [difference] } },
				},
			],
			pending: [],
		});
		writeFileSync(paths.verdicts, JSON.stringify({ "notes-r1": { status: "approved", note: "", at: "t" } }));
		const server = await startVerifyServer({ name: "layout", paths, port: 0 });
		const pw = await chromium.launch({ executablePath: resolveVerifyBrowser(), args: ["--no-sandbox"] });
		try {
			const page = await pw.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/#overview`);
			await page.waitForSelector("#sum-body tr");
			expect(await page.textContent("#sum-body")).toContain("Needs review");
			expect(await page.locator("#end h2", { hasText: "All approved" }).count()).toBe(0);
		} finally {
			await pw.close();
			server.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("verify with a saved sign-in", () => {
	test("loads only the loopback cookies and origins of a saved state", () => {
		const cookie = (domain: string) => ({ name: "sid", value: `fake-${domain}`, domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const });
		const origin = (url: string) => ({ origin: url, localStorage: [{ name: "token", value: `fake-${url}` }] });
		const state = loopbackStorageState({
			cookies: [
				cookie("localhost"),
				cookie(".localhost"),
				cookie("127.0.0.1"),
				cookie("::1"),
				cookie("example.com"),
				cookie(".example.com"),
				cookie("localhost.example.com"),
				cookie("notlocalhost"),
				cookie("127.0.0.1.example.com"),
			],
			origins: [
				origin("http://localhost:4321"),
				origin("http://[::1]:4321"),
				origin("https://example.com"),
				origin("http://localhost.evil.com"),
				origin("http://notlocalhost:4321"),
				origin("not a url"),
			],
		}, []);
		expect(state.cookies.map((entry) => entry.domain)).toEqual(["localhost", ".localhost", "127.0.0.1", "::1"]);
		expect(state.origins.map((entry) => entry.origin)).toEqual(["http://localhost:4321", "http://[::1]:4321"]);
	});

	test("the saved login of a listed local site does not reach the capture browser", () => {
		const cookie = (domain: string) => ({ name: "sid", value: "x", domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const });
		const state = loopbackStorageState({ cookies: [cookie("localhost"), cookie("127.0.0.1")], origins: [{ origin: "http://localhost:4321" }, { origin: "http://127.0.0.1:4321" }] }, ["http://localhost"]);
		expect(state.cookies.map(({ domain }) => domain)).toEqual(["127.0.0.1"]);
		expect(state.origins.map(({ origin }) => origin)).toEqual(["http://127.0.0.1:4321"]);
	});

	useTempEnv("AI_STATE_DIR");
	const COOKIE_VALUE = "fake-session-cookie-value-7f3a";
	const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

	const stateWith = (): StorageState => ({
		cookies: [
			{ name: "sid", value: COOKIE_VALUE, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" },
		],
		origins: [],
	});

	function manifestFor(state?: string) {
		return parseManifest({
			name: "review",
			stackUrl: "http://127.0.0.1:3000/",
			items: [
				{
					id: "inbox",
					title: "Inbox",
					owner: "dg:js",
					beforeUrl: "http://127.0.0.1:4001/sms",
					afterUrl: "http://127.0.0.1:4002/sms",
					roles: [{ id: "admin", ...(state ? { state } : {}) }],
				},
			],
		});
	}

	function signedInPageFor(requests: CaptureRequest[]) {
		return {
			async shot(request: CaptureRequest): Promise<CaptureShot> {
				requests.push(request);
				const path = request.stateName ? "/sms" : "/Login/SignIn";
				return {
					png: PNG,
					html: "<html lang='en'><title>t</title></html>",
					finalUrl: `http://127.0.0.1:4002${path}`,
					menuFound: false,
					scrolled: false,
					engine: "playwright" as const,
				};
			},
			async close() {},
		};
	}

	function sessionIn(dir: string) {
		return { paths: verifyPaths(join(dir, "session")), cwd: dir };
	}

	test("captures every shot of a role through its saved state", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-state-"));
		try {
			saveState("app-admin", stateWith());
			const requests: CaptureRequest[] = [];
			const { paths, cwd } = sessionIn(dir);
			const captured = await captureSession({
				manifest: manifestFor("app-admin"),
				paths,
				capturer: signedInPageFor(requests),
				cwd,
				targets: [{ itemId: "inbox", sectionId: "inbox-r1" }],
			});
			expect(requests.length).toBeGreaterThan(0);
			expect(requests.every((request) => request.stateName === "app-admin")).toBe(true);
			expect(captured[0]?.records.length).toBeGreaterThan(0);
			expect(captured[0]?.records.every((record) => new URL(record.finalUrl).pathname === "/sms")).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("tells a role whose saved state lands on the sign-in page to save that state again", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-state-"));
		try {
			saveState("app-admin", stateWith());
			const page = signedInPageFor([]);
			const expired = { ...page, shot: (request: CaptureRequest) => page.shot({ ...request, stateName: undefined }) };
			const { paths, cwd } = sessionIn(dir);
			const attempt = captureSession({
				manifest: manifestFor("app-admin"),
				paths,
				capturer: expired,
				cwd,
				targets: [{ itemId: "inbox", sectionId: "inbox-r1" }],
			});
			await expect(attempt).rejects.toThrow("save it again with `dg pw state save app-admin`");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("fails before any page opens when the named state is not saved", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-state-"));
		try {
			const requests: CaptureRequest[] = [];
			const { paths, cwd } = sessionIn(dir);
			const attempt = captureSession({
				manifest: manifestFor("missing-state"),
				paths,
				capturer: signedInPageFor(requests),
				cwd,
				targets: [{ itemId: "inbox", sectionId: "inbox-r1" }],
			});
			await expect(attempt).rejects.toBeInstanceOf(StateNotFoundError);
			await expect(attempt).rejects.toThrow("pw state list");
			expect(requests).toHaveLength(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("names the role when a saved state meets the http engine", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-state-"));
		try {
			saveState("app-admin", stateWith());
			const { paths, cwd } = sessionIn(dir);
			await expect(
				captureSession({
					manifest: manifestFor("app-admin"),
					paths,
					capturer: createHttpCapturer(),
					cwd,
					targets: [{ itemId: "inbox", sectionId: "inbox-r1" }],
				}),
			).rejects.toThrow("verify role admin uses a saved state; it needs the playwright engine");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("never writes the state's cookie value into the session files", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-verify-state-"));
		try {
			saveState("app-admin", {
				...stateWith(),
				origins: [{ origin: "http://127.0.0.1:4002", localStorage: [{ name: "token", value: COOKIE_VALUE }] }],
			});
			const manifest = manifestFor("app-admin");
			const { paths, cwd } = sessionIn(dir);
			const requests: CaptureRequest[] = [];
			const captured = await captureSession({
				manifest,
				paths,
				capturer: signedInPageFor(requests),
				cwd,
				targets: [{ itemId: "inbox", sectionId: "inbox-r1" }],
			});
			saveManifest(paths, manifest);
			writeBoard(paths, {
				name: "review",
				sections: captured.map((result) => sectionFromCapture(result, { round: 1 })),
				pending: [],
			});
			expect(requests.length).toBeGreaterThan(0);
			expect(JSON.stringify(requests)).not.toContain(COOKIE_VALUE);
			const files = readdirSync(dir, { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name));
			expect(files.length).toBeGreaterThan(2);
			for (const file of files) expect(readFileSync(file).includes(COOKIE_VALUE)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test.skipIf(!browser)("a real browser reaches the signed-in page through the saved state", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req) {
				const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
				if (new URL(req.url).pathname === "/Login/SignIn")
					return html('<!doctype html><html lang="en"><head><title>Sign in</title></head><body><h1>Sign in</h1></body></html>');
				if (!(req.headers.get("cookie") ?? "").includes(`sid=${COOKIE_VALUE}`))
					return new Response(null, { status: 302, headers: { Location: "/Login/SignIn" } });
				return html('<!doctype html><html lang="en"><head><title>Inbox</title></head><body><h1>Signed in</h1></body></html>');
			},
		});
		const request: CaptureRequest = {
			url: `http://127.0.0.1:${server.port}/sms`,
			headers: {},
			cookies: [],
			width: 390,
			height: 844,
			theme: "light",
			state: "default",
			menuSelector: "[data-verify-menu]",
		};
		let capturer: Awaited<ReturnType<typeof openPlaywrightCapturer>> | undefined;
		try {
			saveState("app-admin", stateWith());
			capturer = await openPlaywrightCapturer({ noSandbox: true });
			const anonymous = await capturer.shot(request);
			expect(new URL(anonymous.finalUrl).pathname).toBe("/Login/SignIn");
			const shot = await capturer.shot({ ...request, stateName: "app-admin" });
			expect(shot.html).toContain("Signed in");
			await expect(capturer.shot({ ...request, stateName: "missing-state" })).rejects.toBeInstanceOf(StateNotFoundError);
		} finally {
			await capturer?.close();
			server.stop(true);
		}
	});
});
