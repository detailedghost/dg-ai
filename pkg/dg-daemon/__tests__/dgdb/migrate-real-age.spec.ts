import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { generateIdentity, spawnAge } from "../../src/dgdb/age";
import { listBackups } from "../../src/dgdb/backup";
import { dgDbPath } from "../../src/dgdb/db";
import { credLiveAt } from "../../src/dgdb/domains/cred";
import { migrateCredentials } from "../../src/dgdb/migrate/cred";
import { CredentialStore } from "../../src/store/credentials-store";
import { buildLegacyHome, MIGRATE_CREDENTIALS, MIGRATE_GRANT_PREFIX, MIGRATE_GRANT_TOKEN, pathsOf } from "../fixtures/legacy-homes/homes";
import { kekOf, rawRows, userVersionOf } from "./migrate-home";

const dir = process.env.DG_AGE_DIR;
const have = dir ? existsSync(join(dir, "age")) : Bun.which("age") !== null && Bun.which("age-keygen") !== null;
const real = have || process.env.DG_REQUIRE_AGE === "1" ? describe : describe.skip;
const CHILD = join(import.meta.dir, "migrate-child.ts");

const savedAiState = process.env["AI_STATE_DIR"];
beforeEach(() => {
	process.env["AI_STATE_DIR"] = join(makeTempDir("dg-migrate-real-ai-"), "ai-state");
});
afterEach(() => {
	if (savedAiState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedAiState;
	removeTempDirs();
});

async function realHome() {
	const root = makeTempDir("dg-migrate-real-");
	await buildLegacyHome("credentials-grants", root);
	const paths = pathsOf(root);
	const identityFile = join(makeTempDir("dg-migrate-id-"), "identity.txt");
	writeFileSync(identityFile, (await generateIdentity(spawnAge)).identity + "\n", { mode: 0o600 });
	return { root, paths, identityFile, kek: await kekOf(paths), env: { DG_KEY_SOURCE: "file", DG_AGE_IDENTITY: identityFile } };
}

async function child(root: string, identityFile: string, dieAt?: string) {
	const run = Bun.spawn([process.execPath, CHILD, root, ...(dieAt === undefined ? [] : [dieAt])], {
		env: { ...process.env, DG_AGE_IDENTITY: identityFile },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
	return { out: out.trim(), err, signal: run.signalCode };
}

async function view(home: Awaited<ReturnType<typeof realHome>>) {
	const store = await CredentialStore.open(home.paths, home.kek, { env: home.env });
	try {
		return {
			values: store.listCredentials().map((item) => [item.name, store.getCredential(item.name)?.value]),
			grant: store.inspectCredentialGrant(MIGRATE_GRANT_PREFIX, MIGRATE_GRANT_TOKEN).valid,
		};
	} finally {
		store.close();
	}
}

real("migrateCredentials with the real age binary", () => {
	it("moves the credentials, backs up the old file as ciphertext and fences it", async () => {
		const home = await realHome();
		const before = await view(home);

		expect(await migrateCredentials(home.paths, { kek: home.kek, store: { env: home.env }, warn: () => {} })).toBe("migrated");

		expect(await view(home)).toEqual(before);
		expect(before.values).toEqual(MIGRATE_CREDENTIALS.map((item) => [item.name, item.value]).sort());
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
		const [backup] = listBackups(home.paths);
		expect(backup?.name).toBe("credentials");
		expect(readFileSync(backup!.file).includes(Buffer.from("SQLite format 3"))).toBe(false);
	});

	it("serves from dg.db after a kill before the fence, and the next run fences and copies nothing", async () => {
		const home = await realHome();
		const before = await view(home);

		const died = await child(home.root, home.identityFile, "verified");

		expect(died.signal).toBe("SIGKILL");
		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
		expect(await view(home)).toEqual(before);
		const rows = rawRows(dgDbPath(home.paths), "cred_credentials");

		const next = await child(home.root, home.identityFile);

		expect(next.out).toBe("fenced");
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual(rows);
		expect(await view(home)).toEqual(before);
	});

	it("is not live after a kill inside the dg.db write, and the next run copies again with no duplicate", async () => {
		const home = await realHome();
		const before = await view(home);

		const died = await child(home.root, home.identityFile, "dgdb-written");

		expect(died.signal).toBe("SIGKILL");
		expect(credLiveAt(dgDbPath(home.paths))).toBe(false);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual([]);
		expect(await view(home)).toEqual(before);

		const next = await child(home.root, home.identityFile);

		expect(next.out).toBe("migrated");
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toHaveLength(2);
		expect(rawRows(dgDbPath(home.paths), "cred_grants")).toHaveLength(1);
		expect(await view(home)).toEqual(before);
		const db = new Database(dgDbPath(home.paths), { readonly: true });
		expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
		db.close();
	});
});
