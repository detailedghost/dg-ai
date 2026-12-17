import { join } from "node:path";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { spawnAge } from "../pkg/dg-daemon/src/dgdb/age";
import { dgDbPath, getMeta, migrateDomain, openDgDb } from "../pkg/dg-daemon/src/dgdb/db";
import { ensureAgeKey, ensureDek } from "../pkg/dg-daemon/src/dgdb/dek";
import { CRED_DOMAIN, CRED_LIVE_KEY, CRED_STEPS } from "../pkg/dg-daemon/src/dgdb/domains/cred";
import { createIdentityStore, IDENTITY_FILE } from "../pkg/dg-daemon/src/dgdb/identity";

export type ParityHome = { dgDb: string; dekId: string; identityFile: string; live: boolean };



/** Makes a dg home with a real age key and a wrapped data key; `live` also sets `cred_live` = 1. */
export async function makeParityHome(home: string, options: { live?: boolean; env?: Record<string, string | undefined> } = {}): Promise<ParityHome> {
	const paths = resolveDgPaths({ env: { DG_HOME: home }, homeDir: join(home, "user") });
	const store = createIdentityStore(paths, { env: options.env ?? {}, keychain: null });
	await ensureAgeKey(spawnAge, paths, store);
	const db = openDgDb(dgDbPath(paths));
	try {
		await ensureDek(db, spawnAge, paths, store);
		if (options.live) {
			migrateDomain(db, CRED_DOMAIN, CRED_STEPS);
			db.query("INSERT OR REPLACE INTO core_meta (key, value) VALUES (?, 1)").run(CRED_LIVE_KEY);
		}
		return { dgDb: dgDbPath(paths), dekId: getMeta(db, "dek_id") as string, identityFile: join(paths.stateDir, IDENTITY_FILE), live: options.live === true };
	} finally {
		db.close();
	}
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const live = args.includes("--live");
	const home = args.find((arg) => !arg.startsWith("--"));
	if (!home) {
		console.error("usage: bun scripts/dgdb-parity-home.ts [--live] <dg home folder>");
		process.exit(2);
	}
	console.log(JSON.stringify(await makeParityHome(home, { live, env: { DG_AGE_IDENTITY: process.env.DG_AGE_IDENTITY } })));
}
