import { readdirSync, rmSync } from "node:fs";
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
