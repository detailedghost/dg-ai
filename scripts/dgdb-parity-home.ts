import { join } from "node:path";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { spawnAge } from "../pkg/dg-daemon/src/dgdb/age";
import { dgDbPath, getMeta, openDgDb } from "../pkg/dg-daemon/src/dgdb/db";
import { ensureAgeKey, ensureDek } from "../pkg/dg-daemon/src/dgdb/dek";
import { createIdentityStore } from "../pkg/dg-daemon/src/dgdb/identity";

/** Makes a dg home with a real age key, a 0600 identity file and a wrapped data key; prints paths and the public key id only. */
export async function makeParityHome(home: string): Promise<{ dgDb: string; dekId: string }> {
	const paths = resolveDgPaths({ env: { DG_HOME: home }, homeDir: join(home, "user") });
	const store = createIdentityStore(paths, { env: {}, keychain: null });
	await ensureAgeKey(spawnAge, paths, store);
	const db = openDgDb(dgDbPath(paths));
	try {
		await ensureDek(db, spawnAge, paths, store);
		return { dgDb: dgDbPath(paths), dekId: getMeta(db, "dek_id") as string };
	} finally {
		db.close();
	}
}

if (import.meta.main) {
	const home = process.argv[2];
	if (!home) {
		console.error("usage: bun scripts/dgdb-parity-home.ts <dg home folder>");
		process.exit(2);
	}
	console.log(JSON.stringify(await makeParityHome(home)));
}
