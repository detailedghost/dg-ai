import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pinSessionStorage } from "@/lib/background/phi-allowance";

const root = join(import.meta.dir, "..");

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) ? [join(dir, entry.name)] : [],
	);
}

const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("storage.session stays out of reach of content scripts", () => {
	it("asks for trusted contexts only", async () => {
		const seen: unknown[] = [];

		await pinSessionStorage({ session: { setAccessLevel: async (options) => void seen.push(options) } });

		expect(seen).toEqual([{ accessLevel: "TRUSTED_CONTEXTS" }]);
	});

	it("does not fail in a browser without the call", async () => {
		await expect(pinSessionStorage({ session: {} })).resolves.toBeUndefined();
	});

	it("is pinned when the background starts", () => {
		expect(read("entrypoints/background.ts")).toMatch(/void pinSessionStorage\(browser\.storage/);
	});

	it("is never opened to untrusted contexts anywhere in the extension", () => {
		const files = ["lib", "entrypoints", "utils"].flatMap((dir) => walk(join(root, dir)));

		expect(files.filter((file) => /TRUSTED_AND_UNTRUSTED_CONTEXTS/.test(readFileSync(file, "utf8")))).toEqual([]);
	});

	it("is not touched by any content script or its imports of the page-facing code", () => {
		const scripts = walk(join(root, "entrypoints")).filter((file) => /\.content\.ts$|webmcp-shim\.ts$|-main\.content\.ts$/.test(file));

		expect(scripts.length).toBeGreaterThan(0);
		expect(scripts.filter((file) => /storage\.session|phi-allowance/.test(readFileSync(file, "utf8")))).toEqual([]);
	});
});
