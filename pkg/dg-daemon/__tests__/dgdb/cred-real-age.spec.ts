import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { spawnAge } from "../../src/dgdb/age";
import { dgDbPath, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek } from "../../src/dgdb/dek";
import { createIdentityStore } from "../../src/dgdb/identity";
import { CredentialStore } from "../../src/store/credentials-store";

afterEach(removeTempDirs);

const dir = process.env.DG_AGE_DIR;
const have = dir ? existsSync(join(dir, "age")) : Bun.which("age") !== null && Bun.which("age-keygen") !== null;
const real = have || process.env.DG_REQUIRE_AGE === "1" ? describe : describe.skip;

real("CredentialStore on a live home with the real age binary", () => {
	it("opens through age -d, stores a credential and reads it back after a reopen", async () => {
		const root = makeTempDir("dg-cred-real-age-");
		const paths = resolveDgPaths({ env: { DG_HOME: root } });
		const identity = createIdentityStore(paths, { env: {}, keychain: null });
		await ensureAgeKey(spawnAge, paths, identity);
		const db = openDgDb(dgDbPath(paths));
		await ensureDek(db, spawnAge, paths, identity);
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1)").run();
		db.close();
		const seams = { env: {}, credentials: { identity } };
		const kek = { keyId: "unused", keySource: "file" } as const;
		const first = await CredentialStore.open(paths, kek, seams);
		first.setCredential("consumer/example", "fixture-real-age-value");
		first.close();
		const second = await CredentialStore.open(paths, kek, seams);
		expect(second.getCredential("consumer/example")?.value).toBe("fixture-real-age-value");
		second.close();
		expect(existsSync(paths.credentialsDbPath)).toBe(false);
	});
});
