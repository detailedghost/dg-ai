import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { useTempEnv } from "../src/pw/test-support";
import type { Capturer } from "../src/verify/capture-model";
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

	beforeEach(() => {
		mkdirSync(join(home.dir, "config"), { recursive: true });
		writeFileSync(join(home.dir, "config", "config.toml"), '[pw]\nphi_sites = ["https://ehr.example.org", "http://localhost"]\n');
		reached = [];
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				reached.push(url.hostname);
				if (url.pathname === "/away") return Response.redirect("https://ehr.example.org/chart?name=jane", 302);
				if (url.pathname === "/local") return Response.redirect(`http://localhost:${server.port}/chart?name=jane`, 302);
				return new Response("gone", { status: 404 });
			},
		});
	});

	afterEach(() => void server.stop(true));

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
