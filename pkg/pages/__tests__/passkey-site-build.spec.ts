import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NOTE, SOURCE_URL } from "../src/passkey/text";
import { SITE_DIST, buildSite } from "../build-site";

const root = join(import.meta.dir, "..");
const MEASURED_BYTES = 17363;
const HARD_CAP_BYTES = 64 * 1024;
const POLICY =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'";
const OWN_ORIGIN = "https://passkey.thundermane.io";
const FORBIDDEN = [
	"localStorage",
	"sessionStorage",
	"indexedDB",
	"document.cookie",
	"caches",
	"serviceWorker",
	"fetch(",
	"XMLHttpRequest",
	"WebSocket",
	"EventSource",
	"sendBeacon",
	"importScripts",
	"new Worker",
	"WebTransport",
	"RTCPeerConnection",
	"document.referrer",
	"postMessage",
];

let lines: string[] = [];
let html = "";
let script = "";
let css = "";

beforeAll(async () => {
	await buildSite(undefined, (line) => lines.push(line));
	html = readFileSync(join(SITE_DIST, "index.html"), "utf8");
	script = readFileSync(join(SITE_DIST, "passkey.js"), "utf8");
	css = readFileSync(join(SITE_DIST, "passkey.css"), "utf8");
});

const sources = () =>
	[...new Bun.Glob("src/passkey/**/*").scanSync({ cwd: root })].map((file) => ({
		file,
		text: readFileSync(join(root, file), "utf8"),
	}));

describe("passkey site index.html", () => {
	test("holds the exact policy and the referrer meta", () => {
		expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${POLICY}">`);
		expect(html).toContain('<meta name="referrer" content="no-referrer">');
		expect(html).not.toContain("frame-ancestors");
	});

	test("has no inline style and no inline script body", () => {
		expect(html).not.toMatch(/<style[\s>]/i);
		expect(html).not.toMatch(/\sstyle\s*=/i);
		const bodies = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
		expect(bodies.length).toBe(1);
		expect(bodies[0]?.[1]).toBe("");
	});

	test("has lang, a viewport, a title, relative assets and its script last in the body", () => {
		expect(html).toMatch(/<html lang="en">/);
		expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
		expect(html).toMatch(/<title>[^<]+<\/title>/);
		expect(html).toContain('href="passkey.css"');
		expect(html).toMatch(/<script src="passkey\.js"><\/script>\s*<\/body>/);
		expect(html).not.toMatch(/(?:src|href)="\//);
	});

	test("holds the approved note word for word and the source link", () => {
		expect(html).toContain(
			"Nothing is stored on this page. It only connects your passkey with the dg extension in your own browser. Your passkey stays in your own passkey store. This page never gets its private key. The dg extension keeps only the public key, in your browser on your computer. The request is in the part of the link after #. Your browser does not send that part to a server. This page sets no cookies and makes no network calls after it loads. Amazon Web Services delivers the page and sees your IP address to do that, as every web host does. We keep access logs off. AWS shows us only totals, such as the number of requests by country.",
		);
		expect(NOTE).toContain("We keep access logs off.");
		expect(html).toContain(
			'<a href="https://github.com/detailedghost/dg-ai/tree/master/pkg/pages/src/passkey"',
		);
		expect(SOURCE_URL).toBe(
			"https://github.com/detailedghost/dg-ai/tree/master/pkg/pages/src/passkey",
		);
	});

	test("has no image, form, frame, object, embed or link to another origin", () => {
		expect(html).not.toMatch(/<(img|form|iframe|object|embed|video|audio|picture)\b/i);
		const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0]);
		for (const link of links) expect(link).not.toMatch(/https?:/);
	});
});

describe("passkey site nothing stored", () => {
	test.each(FORBIDDEN)("no source and no built script holds %s", (word) => {
		for (const { file, text } of sources()) {
			expect([file, text.includes(word)]).toEqual([file, false]);
		}
		expect(script.includes(word)).toBe(false);
	});

	test("the built files name no origin except the page and the source link", () => {
		const found = [...(html + script + css).matchAll(/https?:\/\/[A-Za-z0-9.-]+[^\s"'<>)]*/g)].map(
			(match) => match[0],
		);
		for (const url of found) {
			expect(url === OWN_ORIGIN || url === SOURCE_URL).toBe(true);
		}
	});

	test("the css has no url( and no @import", () => {
		expect(css).not.toContain("url(");
		expect(css).not.toContain("@import");
	});

	test("the misspelled host is in no page source or built file", () => {
		for (const { text } of sources()) expect(text).not.toContain("thundermain");
		for (const text of [html, script, css]) expect(text).not.toContain("thundermain");
	});
});

describe("passkey site build", () => {
	test("prints one SHA-256 line for each of the three files and each equals the disk hash", () => {
		const names = ["index.html", "passkey.js", "passkey.css"];
		expect(lines).toHaveLength(3);
		for (const name of names) {
			const hash = createHash("sha256")
				.update(readFileSync(join(SITE_DIST, name)))
				.digest("hex");
			expect(lines).toContain(`${hash}  ${name}`);
		}
	});

	test("the page imports only its own folder and the codec, and the codec imports nothing", () => {
		for (const { file, text } of sources()) {
			if (!file.endsWith(".ts")) continue;
			const imports = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]);
			for (const specifier of imports) {
				expect(
					specifier?.startsWith("./") || specifier === "@dg/common/remote-approval-format",
				).toBe(true);
			}
		}
		const codec = readFileSync(join(root, "../common/src/remote-approval-format.ts"), "utf8");
		expect(codec).not.toMatch(/^\s*import\s/m);
		expect(script).not.toContain("SECRET_CODE_HEADER");
	});

	test("build-site.ts is part of the type check and of the build script", () => {
		const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
		expect(tsconfig.include).toContain("build-site.ts");
		const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
		expect(pkg.scripts.build).toBe("bun build.ts && bun build-site.ts");
	});

	test("does not change the daemon pages build", () => {
		expect(readFileSync(join(root, "build.ts"), "utf8")).not.toContain("passkey");
	});

	test("the three files together stay below the cap and the pinned budget", () => {
		const total = ["index.html", "passkey.js", "passkey.css"]
			.map((name) => statSync(join(SITE_DIST, name)).size)
			.reduce((sum, size) => sum + size, 0);
		expect(total).toBeLessThan(HARD_CAP_BYTES);
		expect(total).toBeLessThan(Math.ceil(MEASURED_BYTES * 1.25));
	});
});
