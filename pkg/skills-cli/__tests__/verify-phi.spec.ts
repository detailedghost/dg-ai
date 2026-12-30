import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useTempEnv } from "../src/pw/test-support";
import { loadCompanion } from "../src/install/companion";
import { type Capturer, StaleListError } from "../src/verify/capture-model";
import { createHttpCapturer } from "../src/verify/http-capturer";
import { openPlaywrightCapturer, verifyBrowserAvailable } from "../src/verify/playwright-capturer";

setDefaultTimeout(60_000);

const browser = process.env.PW_E2E === "1" && verifyBrowserAvailable();

const ENGINES: [string, boolean, () => Promise<Capturer>][] = [
	["http", true, async () => createHttpCapturer()],
	["playwright", browser, () => openPlaywrightCapturer({ noSandbox: true })],
];

describe.each(ENGINES)("the errors of a %s capture that meets a listed site", (_name, runs, open) => {
	const home = useTempEnv("DG_HOME");
	let server: ReturnType<typeof Bun.serve>;
	let reached: string[];
	let during: () => void;

	beforeEach(() => {
		mkdirSync(join(home.dir, "config"), { recursive: true });
		writeFileSync(join(home.dir, "config", "config.toml"), '[pw]\nphi_sites = ["https://ehr.example.org", "http://localhost"]\n');
		reached = [];
		during = () => undefined;
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				reached.push(url.hostname);
				during();
				if (url.pathname === "/page") return new Response("<title>t</title>PHI-PAGE", { headers: { "content-type": "text/html" } });
				if (url.pathname === "/frames") return new Response('<iframe src="/page"></iframe><img src="/image">', { headers: { "content-type": "text/html" } });
				if (url.pathname === "/created") return new Response("CREATED", { status: 201, headers: { "content-type": "text/html", location: "https://ehr.example.org/chart/1" } });
				if (url.pathname === "/away") return Response.redirect("https://ehr.example.org/chart?name=jane", 302);
				if (url.pathname === "/local") return Response.redirect(`http://localhost:${server.port}/chart?name=jane`, 302);
				return new Response("gone", { status: 404 });
			},
		});
	});

	afterEach(() => void server.stop(true));

	const shotOf = (capturer: Capturer, path: string, port = server.port) =>
		capturer.shot({ url: `http://127.0.0.1:${port}${path}`, headers: {}, cookies: [], width: 800, height: 600, theme: "light", state: "default", menuSelector: "x" }).then(({ html }) => html, String);

	test.skipIf(!runs)("gives no page of a host that joined the list after an earlier capture, or while one ran", async () => {
		const list = () => writeFileSync(join(home.dir, "config", "config.toml"), '[pw]\nphi_sites = ["http://127.0.0.1"]\n');
		const capturer = await open();
		try {
			expect(await shotOf(capturer, "/page")).toContain("PHI-PAGE");
			during = list;
			const joined = await shotOf(capturer, "/page");
			reached = [];
			const later = await shotOf(capturer, "/page");
			for (const reply of [joined, later]) {
				expect(reply).not.toContain("PHI-PAGE");
				expect(reply).toContain("phi_sites");
			}
			expect(reached).toEqual([]);
		} finally {
			await capturer.close();
		}
	});

	test.skipIf(!runs).each([
		["lists the host", '[pw]\nphi_sites = ["http://127.0.0.1"]\n'],
		["cannot be read", "[pw\nphi_sites = "],
	])("send no further request when the list %s while the first page loads", async (_case, text) => {
		const capturer = await open();
		try {
			during = () => writeFileSync(join(home.dir, "config", "config.toml"), text);
			expect(await shotOf(capturer, "/frames")).toContain("Error");
			expect(reached).toHaveLength(1);
		} finally {
			await capturer.close();
		}
	});

	test.skipIf(!runs)("give the page of an answer that names another address and is no redirect", async () => {
		const capturer = await open();
		try {
			expect(await shotOf(capturer, "/created")).toContain("CREATED");
		} finally {
			await capturer.close();
		}
	});

	test.skipIf(!runs)("name a failed connection at once", async () => {
		const capturer = await open();
		try {
			const { port } = server;
			await server.stop(true);
			const startedAt = Date.now();
			expect(await shotOf(capturer, "/page", port)).toMatch(/connect/i);
			expect(Date.now() - startedAt).toBeLessThan(8_000);
		} finally {
			await capturer.close();
		}
	});

	test.skipIf(!runs)("stop when the list cannot be read any more", async () => {
		const capturer = await open();
		try {
			writeFileSync(join(home.dir, "config", "config.toml"), "[pw\nphi_sites = ");
			expect(await shotOf(capturer, "/page")).not.toContain("PHI-PAGE");
			expect(reached).toEqual([]);
		} finally {
			await capturer.close();
		}
	});

	test.skipIf(!runs).each([
		["a redirect to it", "/away", "a site in [pw] phi_sites"],
		["a redirect to a listed local site", "/local", "a site in [pw] phi_sites"],
		["an address that names it", "/gone?back=https://ehr.example.org/chart?name=jane", "hidden"],
	])("hold no address of the site for %s", async (_case, path, text) => {
		const capturer = await open();
		try {
			const error = await capturer
				.shot({ url: `http://127.0.0.1:${server.port}${path}`, headers: {}, cookies: [], width: 800, height: 600, theme: "light", state: "default", menuSelector: "x" })
				.then(() => "no error", String);
			expect(error).toContain(text);
			expect(error).not.toMatch(/jane|ehr\.example/);
			expect(reached).not.toContain("localhost");
		} finally {
			await capturer.close();
		}
	});
});

const LAUNCHED = '[pw]\nphi_sites = ["https://ehr.example.org", "https://again"]\n';
const JOINED = '[pw]\nphi_sites = ["https://ehr.example.org", "https://again", "http://127.0.0.1"]\n';

test.skipIf(!browser).each<[string, (string | undefined)[]]>([
	["joins the list while the capture closes", [undefined, JOINED]],
	["may be on a list that cannot be read while the capture closes", [undefined, "[pw\nphi_sites = "]],
	["is on the list only until the capture closes", [JOINED, LAUNCHED]],
])("a playwright capture gives no image when its host %s", async (_case, [before, after]) => {
	const home = mkdtempSync(join(tmpdir(), "dg-verify-close-"));
	const previous = process.env.DG_HOME;
	process.env.DG_HOME = home;
	const config = join(home, "config", "config.toml");
	mkdirSync(join(home, "config"));
	writeFileSync(config, LAUNCHED);
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<title>t</title>PHI-PAGE", { headers: { "content-type": "text/html" } }) });
	const { chromium } = await loadCompanion("pw");
	const launch = chromium.launch.bind(chromium);
	let closing = 0;
	const launching = spyOn(chromium, "launch").mockImplementation(async (options) => {
		const started = await launch(options);
		const newContext = started.newContext.bind(started);
		started.newContext = async (contextOptions) => {
			const context = await newContext(contextOptions);
			const close = context.close.bind(context);
			const newPage = context.newPage.bind(context);
			context.newPage = async () => {
				const page = await newPage();
				const evaluate = page.evaluate.bind(page) as (...args: unknown[]) => Promise<unknown>;
				page.evaluate = (async (...args: unknown[]) => {
					const value = await evaluate(...args);
					if (before !== undefined && closing === 1) writeFileSync(config, before);
					return value;
				}) as typeof page.evaluate;
				return page;
			};
			context.close = async () => {
				await close();
				if (++closing === 2) writeFileSync(config, after as string);
			};
			return context;
		};
		return started;
	});
	let capturer: Capturer | undefined;
	try {
		capturer = await openPlaywrightCapturer({ noSandbox: true });
		const reply = await capturer
			.shot({ url: `http://127.0.0.1:${server.port}/`, headers: {}, cookies: [], width: 800, height: 600, theme: "light", state: "default", menuSelector: "x" })
			.then(() => undefined, (error) => error);
		expect(closing).toBe(2);
		expect(reply).toBeInstanceOf(StaleListError);
	} finally {
		await capturer?.close();
		launching.mockRestore();
		await server.stop(true);
		if (previous === undefined) delete process.env.DG_HOME;
		else process.env.DG_HOME = previous;
		rmSync(home, { recursive: true, force: true });
	}
});
