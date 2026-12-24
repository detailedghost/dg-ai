import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { writeFileAtomic } from "../pkg/common/src/node/fs";
import { ageOps } from "../pkg/dg-daemon/src/dgdb/age";
import { dgDbPath, getMeta, migrateDomain, openDgDb } from "../pkg/dg-daemon/src/dgdb/db";
import { ensureAgeKey, ensureDek, readRecipients, recipientsPath } from "../pkg/dg-daemon/src/dgdb/dek";
import { CRED_DOMAIN, CRED_LIVE_KEY, CRED_STEPS } from "../pkg/dg-daemon/src/dgdb/domains/cred";
import { createIdentityStore, IDENTITY_FILE } from "../pkg/dg-daemon/src/dgdb/identity";

export type ParityHome = { dgDb: string; dekId: string; identityFile: string; live: boolean };

/** Makes a dg home with an age key and a wrapped data key; `live` also sets `cred_live` = 1. */
export async function makeParityHome(home: string, options: { live?: boolean; identity?: string; matchSecond?: boolean } = {}): Promise<ParityHome> {
	if (options.identity !== undefined && !existsSync(options.identity)) throw new Error(`the identity file ${options.identity} does not exist`);
	const paths = resolveDgPaths({ env: { DG_HOME: home }, homeDir: join(home, "user") });
	const store = createIdentityStore(paths, { env: options.identity === undefined ? {} : { DG_AGE_IDENTITY: options.identity }, keychain: null });
	await ensureAgeKey(ageOps, paths, store);
	if (options.matchSecond) {
		const file = recipientsPath(paths);
		const other = await ageOps.generateIdentity();
		writeFileAtomic(file, "# dg age recipients (public). One age1pq1 line per recipient.\n" + [other.recipient, ...readRecipients(file)].join("\n") + "\n", 0o644);
	}
	const db = openDgDb(dgDbPath(paths));
	try {
		await ensureDek(db, ageOps, paths, store);
		if (options.live) {
			migrateDomain(db, CRED_DOMAIN, CRED_STEPS);
			db.query("INSERT OR REPLACE INTO core_meta (key, value) VALUES (?, 1)").run(CRED_LIVE_KEY);
		}
		return { dgDb: dgDbPath(paths), dekId: getMeta(db, "dek_id") as string, identityFile: options.identity ?? join(paths.stateDir, IDENTITY_FILE), live: options.live === true };
	} finally {
		db.close();
	}
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const at = args.indexOf("--identity");
	const identity = at === -1 ? undefined : args[at + 1];
	const home = args.find((arg, index) => !arg.startsWith("--") && (at === -1 || index !== at + 1));
	if (!home || (at !== -1 && !identity)) {
		console.error("usage: bun scripts/dgdb-parity-home.ts [--live] [--match-second] [--identity <age identity file>] <dg home folder>");
		process.exit(2);
	}
	console.log(JSON.stringify(await makeParityHome(home, { live: args.includes("--live"), identity, matchSecond: args.includes("--match-second") })));
}
