import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

const STORED_PAGES = ["Cache", "Code Cache", "Service Worker", "Shared Dictionary"];

function assertInside(profileDir: string, entry: string): void {
	if (!realpathSync(join(profileDir, entry)).startsWith(`${realpathSync(profileDir)}${sep}`))
		throw new Error(`The folder ${entry} of the browser profile ${profileDir} is a link to a place outside that profile, so dg does not start a browser on it while [pw] phi_sites is not empty. Next: use a profile without such a link.`);
}

/** The profile folders of a Chromium user data directory. It throws when it cannot tell what the directory holds, or when a folder is a link to a place outside it, which another browser can use. */
export function profileFolders(profileDir: string): string[] {
	let entries: string[];
	try {
		entries = readdirSync(profileDir, { withFileTypes: true }).flatMap((entry) => ((entry.isDirectory() || entry.isSymbolicLink()) && (entry.name === "Default" || /^Profile \d+$/.test(entry.name)) ? [entry.name] : []));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	for (const entry of entries) assertInside(profileDir, entry);
	return entries.map((entry) => join(profileDir, entry));
}

/** Deletes the HTTP cache and the service workers of a profile before a browser starts on it with a block. The launch flag stops a name lookup, and a cached page or a service worker answers with none. */
export function forgetStoredPages(profileDir: string): void {
	for (const folder of profileFolders(profileDir)) for (const name of STORED_PAGES) rmSync(join(folder, name), { recursive: true, force: true });
}

/** Deletes the service workers of every site from a profile before a browser starts on it, because a restored tab runs one before dg can reach the browser. A site registers its worker again at the next visit. The caches that a page can read stay. */
export function forgetStoredWorkers(profileDir: string): void {
	for (const folder of profileFolders(profileDir)) {
		const workers = join(folder, "Service Worker");
		if (!existsSync(workers)) continue;
		assertInside(profileDir, relative(profileDir, workers));
		for (const name of ["Database", "ScriptCache"]) rmSync(join(workers, name), { recursive: true, force: true });
	}
}

const CACHE_PREFIX = "dg-phi-cache-";
const OWNED_CACHE = new RegExp(`^${CACHE_PREFIX}(\\d+)-[A-Za-z0-9]{6}$`);
const CACHE_MARKER = ".dg-phi-cache";

export const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
};

/** Deletes cache directories that a dg process made, owns and left behind when it died. A directory without the full name or the marker of dg, or that belongs to a live process, stays. */
export function removeStaleCaches(root: string = tmpdir()): void {
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	for (const name of names) {
		const pid = OWNED_CACHE.exec(name)?.[1];
		if (pid === undefined || alive(Number(pid))) continue;
		try {
			const dir = join(root, name);
			const info = lstatSync(dir);
			if (info.isDirectory() && info.uid === process.getuid?.() && existsSync(join(dir, CACHE_MARKER))) rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
}

export type FreshCache = { args: string[]; remove(): void };

/** A new empty HTTP cache directory for one browser start while the list is not empty, and its removal. The launch flag stops a name lookup, and a cache hit needs none, so a response that a profile stored before the site was listed would still answer. The directory also holds the code cache and the shared dictionaries of the start. */
export function freshCache(sites: readonly string[]): FreshCache {
	if (sites.length === 0) return { args: [], remove: () => undefined };
	removeStaleCaches();
	const dir = mkdtempSync(join(tmpdir(), `${CACHE_PREFIX}${process.pid}-`));
	writeFileSync(join(dir, CACHE_MARKER), "");
	return { args: [`--disk-cache-dir=${dir}`], remove: () => rmSync(dir, { recursive: true, force: true }) };
}
