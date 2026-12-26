import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STORED_PAGES = ["Cache", "Code Cache", "Service Worker", "Shared Dictionary"];

/** Deletes the HTTP cache and the service workers of a profile before a browser starts on it with a block. The launch flag stops a name lookup, and a cached page or a service worker answers with none. */
export function forgetStoredPages(profileDir: string): void {
	let entries: string[];
	try {
		entries = readdirSync(profileDir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() && (entry.name === "Default" || /^Profile \d+$/.test(entry.name)) ? [entry.name] : []));
	} catch {
		return;
	}
	for (const entry of entries) for (const name of STORED_PAGES) rmSync(join(profileDir, entry, name), { recursive: true, force: true });
}

export type FreshCache = { args: string[]; remove(): void };

/** A new empty HTTP cache directory for one browser start while the list is not empty, and its removal. The launch flag stops a name lookup, and a cache hit needs none, so a response that a profile stored before the site was listed would still answer. The directory also holds the code cache and the shared dictionaries of the start. */
export function freshCache(sites: readonly string[]): FreshCache {
	if (sites.length === 0) return { args: [], remove: () => undefined };
	const dir = mkdtempSync(join(tmpdir(), "dg-phi-cache-"));
	return { args: [`--disk-cache-dir=${dir}`], remove: () => rmSync(dir, { recursive: true, force: true }) };
}
