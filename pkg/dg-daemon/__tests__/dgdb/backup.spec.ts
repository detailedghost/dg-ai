import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import {
	backupDir,
	backupSources,
	createBackups,
	DEFAULT_KEEP,
	listBackups,
	pruneBackups,
	restoreBackup,
	stampOf,
	verifyBackup,
} from "../../src/dgdb/backup";
import { openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey } from "../../src/dgdb/dek";
import { createIdentityStore } from "../../src/dgdb/identity";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

async function setup() {
	const root = makeTempDir("dg-bk-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	const ops = fakeAge();
	const store = createIdentityStore(paths, { env: {}, keychain: null });
	await ensureAgeKey(ops, paths, store);
	const db = openDgDb(join(paths.stateDir, "dg.db"));
	db.run("CREATE TABLE note (t TEXT) STRICT");
	db.run("INSERT INTO note VALUES ('needle-in-dg-db')");
	db.close();
	return { paths, ops, store, root };
}

describe("backupSources", () => {
	it("lists dg.db and only the legacy files that exist", async () => {
		const { paths } = await setup();
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg"]);
		mkdirSync(paths.phoneRoot, { recursive: true });
		writeFileSync(join(paths.phoneRoot, "phone.db"), "");
		expect(backupSources(paths).map((s) => s.name)).toEqual(["dg", "phone"]);
	});
});

describe("createBackups", () => {
	it("writes one .db.age per store, never a plain SQLite file, and leaves no scratch behind", async () => {
		const { paths, ops } = await setup();
		const made = await createBackups(ops, paths, new Date("2026-12-12T18:00:00Z"));
		expect(made.map((m) => m.file)).toEqual([join(backupDir(paths), "dg-20261212T180000Z.db.age")]);
		const bytes = readFileSync(made[0].file, "latin1");
		expect(bytes.startsWith("age-encryption.org/v1")).toBe(true);
		expect(bytes).not.toContain("SQLite format 3");
		expect(readdirSync(backupDir(paths)).every((name) => name.endsWith(".db.age") || name === ".tmp")).toBe(true);
		expect(readdirSync(join(backupDir(paths), ".tmp"))).toEqual([]);
	});

	it("refuses to ops with no recipient", async () => {
		const { paths, ops } = await setup();
		writeFileSync(join(paths.configDir, "age-recipients.txt"), "# empty\n");
		await expect(createBackups(ops, paths)).rejects.toThrow("no age recipient");
	});

	it("stamps in UTC to the second", () => {
		expect(stampOf(new Date("2026-01-02T03:04:05.678Z"))).toBe("20260102T030405Z");
	});
});

describe("list, prune, verify, restore", () => {
	it("lists newest first and prunes to the newest N per set, keeping the only copy", async () => {
		const { paths, ops } = await setup();
		for (const day of ["10", "11", "12"]) await createBackups(ops, paths, new Date("2026-12-" + day + "T00:00:00Z"));
		expect(listBackups(paths).map((b) => b.stamp)).toEqual(["20261212T000000Z", "20261211T000000Z", "20261210T000000Z"]);
		expect(pruneBackups(paths, 1)).toHaveLength(2);
		expect(listBackups(paths).map((b) => b.stamp)).toEqual(["20261212T000000Z"]);
		expect(pruneBackups(paths, 1)).toEqual([]);
		expect(() => pruneBackups(paths, 0)).toThrow("at least 1");
		expect(() => pruneBackups(paths, 1.5)).toThrow("whole number");
		expect(DEFAULT_KEEP).toBe(14);
	});

	it("ignores files that are not backups and an absent folder", async () => {
		const { paths } = await setup();
		expect(listBackups(paths)).toEqual([]);
		mkdirSync(backupDir(paths), { recursive: true });
		writeFileSync(join(backupDir(paths), "notes.txt"), "x");
		writeFileSync(join(backupDir(paths), "dg-2026.db.age"), "x");
		expect(listBackups(paths)).toEqual([]);
	});

	it("verifies the header alone, and a full decrypt with the identity", async () => {
		const { paths, ops, store } = await setup();
		const [made] = await createBackups(ops, paths);
		await verifyBackup(ops, made.file);
		const identity = (await store.read())!.identity;
		await verifyBackup(ops, made.file, identity);
		const junk = join(backupDir(paths), "dg-20200101T000000Z.db.age");
		writeFileSync(junk, "x".repeat(400));
		await expect(verifyBackup(ops, junk)).rejects.toThrow("not an age file");
		writeFileSync(junk, "age-encryption.org/v1\n");
		await expect(verifyBackup(ops, junk)).rejects.toThrow("not an age file");
	});

	it("restores to a new path as a database that has the data, and never over an existing or live file", async () => {
		const { paths, ops, store, root } = await setup();
		const [made] = await createBackups(ops, paths);
		const identity = (await store.read())!.identity;
		const out = join(root, "restored.db");
		await restoreBackup(ops, paths, made.file, out, identity);
		const db = new Database(out, { readonly: true });
		expect(db.query("SELECT t FROM note").get()).toEqual({ t: "needle-in-dg-db" });
		db.close();
		await expect(restoreBackup(ops, paths, made.file, out, identity)).rejects.toThrow("never overwrites");
		await expect(restoreBackup(ops, paths, made.file, join(paths.stateDir, "dg.db"), identity)).rejects.toThrow();
		expect(existsSync(join(paths.stateDir, "dg.db"))).toBe(true);
		await expect(restoreBackup(ops, paths, made.file, join(paths.stateDir, "daemon", "daemon.db"), identity)).rejects.toThrow("live store");
	});
});
