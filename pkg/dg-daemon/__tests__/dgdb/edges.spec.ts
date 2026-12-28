import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RealKeychainInTestError } from "../../src/crypto/keychain-backends";
import { AgeError, isPqIdentity, isPqRecipient, parseRecipients } from "../../src/dgdb/age";
import { backupSources, createBackups, listBackups, restoreBackup, verifyBackup } from "../../src/dgdb/backup";
import { DgDbForwardOnlyError, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, readRecipients } from "../../src/dgdb/dek";
import { createIdentityStore, readIdentityFile } from "../../src/dgdb/identity";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

const PQ = "age1pq1" + "q".repeat(60);

describe("age edges", () => {
	it("matches keys whole, not as a part of a longer string", () => {
		expect(isPqRecipient("x" + PQ)).toBe(false);
		expect(isPqRecipient(PQ + "!")).toBe(false);
		expect(isPqRecipient("age1pq1" + "q".repeat(39))).toBe(false);
		expect(isPqIdentity("x" + "AGE-SECRET-KEY-PQ-1" + "Q".repeat(30))).toBe(false);
		expect(isPqIdentity("AGE-SECRET-KEY-PQ-1" + "Q".repeat(30) + "!")).toBe(false);
		expect(isPqIdentity("AGE-SECRET-KEY-PQ-1" + "Q".repeat(19))).toBe(false);
	});

	it("trims recipient lines", () => {
		expect(parseRecipients("  " + PQ + "  \n")).toEqual([PQ]);
	});
});

describe("db messages", () => {
	it("names the domain and both versions", () => {
		const error = new DgDbForwardOnlyError("stat", 3, 2);
		expect(error.message).toBe('dg.db domain "stat" is at version 3, newer than this build supports (2); upgrade dg');
		expect(error.name).toBe("DgDbForwardOnlyError");
	});
});

describe("identity edges", () => {
	it("trims the identity line and names the path and mode when it refuses", () => {
		const file = join(makeTempDir("dg-id-"), "k");
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		writeFileSync(file, "   " + id + "   \n", { mode: 0o600 });
		expect(readIdentityFile(file)).toBe(id);
		chmodSync(file, 0o640);
		expect(() => readIdentityFile(file)).toThrow("age identity " + file + " has mode 640, expected 600; refusing to read it");
		chmodSync(file, 0o600);
		writeFileSync(file, "x\n");
		expect(() => readIdentityFile(file)).toThrow("age identity " + file + " is not a post-quantum identity");
	});

	it("writes the identity with one trailing newline and reads a directory in its way as an error", async () => {
		const stateDir = join(makeTempDir("dg-id-"), "state");
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		await store.write(id);
		expect(readIdentityFile(join(stateDir, "identity.agekey"))).toBe(id);
		const blocked = join(makeTempDir("dg-id-"), "state");
		mkdirSync(join(blocked, "identity.agekey"), { recursive: true });
		await expect(createIdentityStore({ stateDir: blocked }, { env: {}, keychain: null }).read()).rejects.toThrow();
	});

	it("uses the OS keychain on linux, macOS and Windows by default, and none elsewhere", async () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			await expect(createIdentityStore({ stateDir: "/s" }, { env: {}, platform }).read()).rejects.toThrow(RealKeychainInTestError);
		}
		const store = createIdentityStore({ stateDir: makeTempDir("dg-id-") }, { env: {}, platform: "freebsd" });
		expect(await store.read()).toBeUndefined();
	});

	it("reads DG_AGE_IDENTITY from the real environment when no env is given", async () => {
		const file = join(makeTempDir("dg-id-"), "k");
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		writeFileSync(file, id + "\n", { mode: 0o600 });
		process.env.DG_AGE_IDENTITY = file;
		try {
			const store = createIdentityStore({ stateDir: "/unused" }, { keychain: null });
			expect(await store.read()).toEqual({ identity: id, source: "env" });
		} finally {
			delete process.env.DG_AGE_IDENTITY;
		}
	});
});

async function host() {
	const root = makeTempDir("dg-bk-edge-");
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
	openDgDb(join(paths.stateDir, "dg.db")).close();
	return { root, paths, ops, store };
}

describe("backup edges", () => {
	it("names every store, in order, when they all exist", async () => {
		const { paths } = await host();
		for (const file of [paths.dbPath, paths.credentialsDbPath, paths.memoryDbPath, join(paths.phoneRoot, "phone.db")]) {
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, "");
		}
		expect(backupSources(paths)).toEqual([
			{ name: "dg", path: join(paths.stateDir, "dg.db") },
			{ name: "daemon", path: paths.dbPath },
			{ name: "credentials", path: paths.credentialsDbPath },
			{ name: "memory", path: paths.memoryDbPath },
			{ name: "phone", path: join(paths.phoneRoot, "phone.db") },
		]);
	});

	it("orders by time, newest first, then by name; and rejects odd file names", async () => {
		const { paths } = await host();
		const dir = join(paths.stateDir, "backup");
		mkdirSync(dir, { recursive: true });
		const names = [
			"dg-20261201T000000Z",
			"dg-20261203T000000Z",
			"phone-20261203T000000Z",
			"dg-20261202T000000Z",
			"Dg-20261204T000000Z",
			"dg-20261204T000000Zx",
			"x" + "a".repeat(32) + "-20261204T000000Z",
		];
		for (const name of names) {
			writeFileSync(join(dir, name + (name.endsWith("Zx") ? "" : ".db.age")), "x");
		}
		writeFileSync(join(dir, "dg-20261205T000000Z.db.age.part"), "x");
		expect(listBackups(paths).map((b) => b.name + ":" + b.stamp)).toEqual([
			"dg:20261203T000000Z",
			"phone:20261203T000000Z",
			"dg:20261202T000000Z",
			"dg:20261201T000000Z",
		]);
	});

	it("snapshots a database whose path has a quote, and leaves no scratch folder behind", async () => {
		const { paths, ops } = await host();
		const before = readdirSync(tmpdir()).filter((name) => name.startsWith("dg-backup-")).length;
		mkdirSync(join(paths.stateDir, "daemon"), { recursive: true });
		const quoted = join(paths.stateDir, "daemon", "o'brien.db");
		const { Database } = await import("bun:sqlite");
		const q = new Database(quoted);
		q.run("CREATE TABLE t (a)");
		q.close();
		const made = await createBackups(ops, { ...paths, dbPath: quoted });
		expect(made.map((m) => m.name)).toEqual(["dg", "daemon"]);
		expect(readdirSync(tmpdir()).filter((name) => name.startsWith("dg-backup-")).length).toBe(before);
		expect(statSync(made[0].file).mode & 0o777).toBe(0o600);
		expect(existsSync(made[0].file + ".part")).toBe(false);
	});

	it("verifies only files that are at least 200 bytes and start with the age header", async () => {
		const { paths, ops } = await host();
		const dir = join(paths.stateDir, "backup");
		mkdirSync(dir, { recursive: true });
		const head = "age-encryption.org/v1\n";
		const edge = join(dir, "dg-20261201T000000Z.db.age");
		writeFileSync(edge, head + "x".repeat(200 - head.length));
		await verifyBackup(ops, edge);
		writeFileSync(edge, head + "x".repeat(199 - head.length));
		await expect(verifyBackup(ops, edge)).rejects.toThrow(edge + " is not an age file");
		writeFileSync(edge, "age-encryption.org/v2\n" + "x".repeat(300));
		await expect(verifyBackup(ops, edge)).rejects.toThrow("not an age file");
	});

	it("reports a decrypted file that is not a database", async () => {
		const { paths, ops, store } = await host();
		const recipients = join(paths.configDir, "age-recipients.txt");
		const plain = join(paths.stateDir, "plain.db");
		writeFileSync(plain, "not a database at all, just text");
		const sealed = join(paths.stateDir, "backup", "dg-20261201T000000Z.db.age");
		mkdirSync(join(paths.stateDir, "backup"), { recursive: true });
		await ops.encryptFile(plain, sealed, readRecipients(recipients));
		await expect(verifyBackup(ops, sealed, (await store.read())!.identity)).rejects.toThrow();
	});

	it("never restores over any live store and leaves the restored file private", async () => {
		const { paths, ops, store, root } = await host();
		const [made] = await createBackups(ops, paths);
		const identity = (await store.read())!.identity;
		for (const live of [paths.credentialsDbPath, paths.memoryDbPath, join(paths.phoneRoot, "phone.db")]) {
			await expect(restoreBackup(ops, paths, made.file, live, identity)).rejects.toThrow(live + " is a live store file; restore to a new path");
		}
		const out = join(root, "r.db");
		await restoreBackup(ops, paths, made.file, out, identity);
		expect(statSync(out).mode & 0o777).toBe(0o600);
		await expect(restoreBackup(ops, paths, made.file, out, identity)).rejects.toThrow(out + " already exists");
	});

	it("keeps AgeError as the error type for backup failures", async () => {
		const { paths, ops } = await host();
		await expect(verifyBackup(ops, join(paths.stateDir, "dg.db"))).rejects.toBeInstanceOf(AgeError);
	});
});
