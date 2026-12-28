import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { sharedLogin } from "../pw/core/cookies";
import { profileFolders } from "./stored-pages";

const STORES = [join("Network", "Cookies"), "Cookies"];

function forgetIn(file: string, root: string, sites: readonly string[]): number {
	if (!realpathSync(file).startsWith(`${root}${sep}`)) throw new Error("it is a link to a place outside the profile");
	const store = new Database(file, { readwrite: true, create: false });
	try {
		if (store.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cookies'").get() === null) return 0;
		const hosts = store.query<{ domain: string }, []>("SELECT DISTINCT host_key AS domain FROM cookies").all().filter((cookie) => sharedLogin(cookie, sites));
		for (const { domain } of hosts) store.query("DELETE FROM cookies WHERE host_key = ?").run(domain);
		return hosts.length;
	} finally {
		store.close();
	}
}

/** Deletes the shared logins of listed sites from a Chromium profile before a browser starts on it, because a restored tab sends its cookies before the guard can clear one. It returns true when it deleted one, and throws when it cannot tell what the profile holds. */
export function forgetSharedLogins(profileDir: string, sites: readonly string[]): boolean {
	if (sites.length === 0) return false;
	let forgotten = 0;
	for (const folder of profileFolders(profileDir))
		for (const file of STORES.map((store) => join(folder, store)).filter((store) => existsSync(store))) {
			try {
				forgotten += forgetIn(file, realpathSync(profileDir), sites);
			} catch (error) {
				throw new Error(`dg cannot check the stored logins in ${file} (${error instanceof Error ? error.message : String(error)}), so it does not start a browser on this profile while [pw] phi_sites is not empty. Next: close each browser that uses the profile, then try again, or use another profile.`);
			}
		}
	return forgotten > 0;
}
