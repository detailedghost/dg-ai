import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { assertAge, decryptBytes, generateIdentity, isPqIdentity, isPqRecipient, spawnAge } from "../../src/dgdb/age";
import { createBackups, restoreBackup, verifyBackup } from "../../src/dgdb/backup";
import { getMeta, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek } from "../../src/dgdb/dek";
import { createIdentityStore } from "../../src/dgdb/identity";

afterEach(removeTempDirs);

const dir = process.env.DG_AGE_DIR;
const have = dir ? existsSync(join(dir, "age")) : Bun.which("age") !== null && Bun.which("age-keygen") !== null;
const real = have || process.env.DG_REQUIRE_AGE === "1" ? describe : describe.skip;

/** Runs the real age 1.4+ binary. Skipped when it is not installed, unless DG_REQUIRE_AGE=1, which makes a missing age a failure. */
real("with the real age binary", () => {
	it("is 1.4.0 or later and makes a post-quantum pair", async () => {
		await assertAge(spawnAge);
		const made = await generateIdentity(spawnAge);
		expect(isPqRecipient(made.recipient)).toBe(true);
		expect(isPqIdentity(made.identity)).toBe(true);
	});

	it("wraps the data key, backs up, verifies and restores end to end", async () => {
		const root = makeTempDir("dg-real-age-");
		const paths = {
			configDir: join(root, "config"),
			stateDir: join(root, "state"),
			dbPath: join(root, "state", "daemon", "daemon.db"),
			credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
			memoryDbPath: join(root, "state", "agents", "memory.db"),
			phoneRoot: join(root, "state", "phone"),
		};
		const store = createIdentityStore(paths, { env: {}, keychain: null });
		await ensureAgeKey(spawnAge, paths, store);
		const db = openDgDb(join(paths.stateDir, "dg.db"));
		const dek = await ensureDek(db, spawnAge, paths, store);
		expect(dek.length).toBe(32);
		expect((await ensureDek(db, spawnAge, paths, store)).equals(dek)).toBe(true);
		db.run("CREATE TABLE note (t TEXT) STRICT");
		db.run("INSERT INTO note VALUES ('kept')");
		db.close();
		const [made] = await createBackups(spawnAge, paths);
		const identity = (await store.read())!.identity;
		await verifyBackup(spawnAge, made.file, identity);
		const out = join(root, "restored.db");
		await restoreBackup(spawnAge, paths, made.file, out, identity);
		const restored = openDgDb(out);
		expect(restored.query("SELECT t FROM note").get()).toEqual({ t: "kept" });
		expect(getMeta(restored, "dek_wrapped")).toBeInstanceOf(Uint8Array);
		restored.close();
		const other = await generateIdentity(spawnAge);
		const reopened = openDgDb(join(root, "restored.db"));
		try {
			await expect(decryptBytes(spawnAge, getMeta(reopened, "dek_wrapped") as Uint8Array, other.identity)).rejects.toThrow();
		} finally {
			reopened.close();
		}
	});
});
