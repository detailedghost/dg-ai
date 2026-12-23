import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	CONTENT_SECURITY_POLICY,
	NOTE,
	SOURCE_URL,
	TEXT,
} from "./src/passkey/text";

const root = import.meta.dir;
const entry = join(root, "src/passkey/page.ts");
const stylesheet = join(root, "src/passkey/style.css");
export const SITE_DIST = join(root, "dist/site");

export type SiteFile = { name: string; sha256: string };

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export function renderIndex(): string {
	return [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`,
		'<meta name="referrer" content="no-referrer">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(TEXT.homeTitle)}</title>`,
		'<link rel="stylesheet" href="passkey.css">',
		"</head>",
		"<body>",
		'<main id="app"></main>',
		'<section class="note" aria-label="Privacy note">',
		`<p id="note">${escapeHtml(NOTE)}</p>`,
		`<p><a href="${SOURCE_URL}" rel="noopener noreferrer">${escapeHtml(TEXT.sourceCode)}</a></p>`,
		"</section>",
		'<script src="passkey.js"></script>',
		"</body>",
		"</html>",
		"",
	].join("\n");
}

export async function buildSite(
	outdir: string = SITE_DIST,
	log: (line: string) => void = console.log,
): Promise<SiteFile[]> {
	mkdirSync(outdir, { recursive: true });
	const result = await Bun.build({
		entrypoints: [entry],
		format: "iife",
		target: "browser",
		minify: true,
		outdir,
		naming: "passkey.js",
	});
	if (!result.success) {
		throw new AggregateError(result.logs, "The passkey site build failed.");
	}
	await Bun.write(join(outdir, "passkey.css"), Bun.file(stylesheet));
	await Bun.write(join(outdir, "index.html"), renderIndex());
	const files: SiteFile[] = [];
	for (const name of ["index.html", "passkey.js", "passkey.css"]) {
		const bytes = new Uint8Array(await Bun.file(join(outdir, name)).arrayBuffer());
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		files.push({ name, sha256 });
		log(`${sha256}  ${name}`);
	}
	return files;
}

if (import.meta.main) await buildSite();
