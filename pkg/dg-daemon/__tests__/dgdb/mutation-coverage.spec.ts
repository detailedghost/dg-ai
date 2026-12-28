import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { AgeError, type AgeOps } from "../../src/dgdb/age";
import { backupDir, createBackups, listBackups, restoreBackup } from "../../src/dgdb/backup";
import { getMeta, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek, readRecipients, recipientsPath, rewrapDek } from "../../src/dgdb/dek";
import { createIdentityStore, IDENTITY_FILE } from "../../src/dgdb/identity";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

function host() {
	const root = makeTempDir("dg-mt-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	return { root, paths, store: createIdentityStore(paths, { env: {}, keychain: null }), ops: fakeAge() };
}

async function ready() {
	const h = host();
	await ensureAgeKey(h.ops, h.paths, h.store);
	const db = openDgDb(join(h.paths.stateDir, "dg.db"));
	db.run("CREATE TABLE note (t TEXT) STRICT");
	db.run("INSERT INTO note VALUES ('hello')");
	db.close();
	return { ...h, identity: (await h.store.read())!.identity };
}

describe("backup folder guards", () => {
	it("reports a lock path that is not a usable folder", async () => {
		const h = await ready();
		rmSync(backupDir(h.paths), { recursive: true, force: true });
		mkdirSync(join(h.paths.stateDir, "backup"), { recursive: true });
		// Make the backup folder itself a file so the lock cannot be created.
		rmSync(backupDir(h.paths), { recursive: true, force: true });
		writeFileSync(backupDir(h.paths), "x");
		await expect(createBackups(h.ops, h.paths)).rejects.toThrow();
		rmSync(backupDir(h.paths), { force: true });
	});

	it("lists newest first, then by name, and skips the scratch folder and lock", async () => {
		const h = await ready();
		await createBackups(h.ops, h.paths, new Date("2026-12-10T00:00:00Z"));
		await createBackups(h.ops, h.paths, new Date("2026-12-12T00:00:00Z"));
		mkdirSync(join(backupDir(h.paths), ".tmp", "x"), { recursive: true });
		const listed = listBackups(h.paths).map((b) => b.stamp);
		expect(listed).toEqual([...listed].sort().reverse());
		expect(listed[0]).toBe("20261212T000000Z");
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toContain("x");
	});

	it("removes scratch folders and partial files when encryption fails", async () => {
		const h = await ready();
		const failing: AgeOps = {
			...h.ops,
			encryptFile: async () => {
				throw new AgeError("boom");
			},
		};
		await expect(createBackups(failing, h.paths)).rejects.toThrow("boom");
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toEqual([]);
		expect(readdirSync(backupDir(h.paths)).filter((n) => n.endsWith(".part"))).toEqual([]);
		expect(existsSync(join(backupDir(h.paths), ".create.lock"))).toBe(false);
	});
});

describe("restore integrity and placement", () => {
	it("refuses a backup whose decrypted database fails integrity_check, and writes nothing", async () => {
		const h = await ready();
		const dir = mkdtempSync(join(h.root, "bad-"));
		const src = join(dir, "bad.db");
		const db = new Database(src);
		db.run("PRAGMA page_size=1024");
		db.run("CREATE TABLE t (x BLOB)");
		const blob = Buffer.alloc(768, 7);
		for (let i = 0; i < 400; i++) db.run("INSERT INTO t VALUES (?)", [blob]);
		db.close();
		const data = readFileSync(src);
		data.fill(0xff, 1024 * 5, 1024 * 6);
		const broken = await h.ops.wrap(data, readRecipients(recipientsPath(h.paths)));
		const file = join(dir, "dg-20261212T000000Z.db.age");
		writeFileSync(file, broken);
		const out = join(h.root, "broken-out.db");
		await expect(restoreBackup(h.ops, h.paths, file, out, h.identity)).rejects.toThrow("decrypts but fails integrity_check");
		expect(existsSync(out)).toBe(false);
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toEqual([]);
	});

	it("restores across file systems by copying, still without overwriting", async () => {
		const h = await ready();
		const [backup] = await createBackups(h.ops, h.paths);
		const other = mkdtempSync("/dev/shm/dg-xdev-");
		try {
			const out = join(other, "restored.db");
			await restoreBackup(h.ops, h.paths, backup.file, out, h.identity);
			const db = new Database(out, { readonly: true });
			expect(db.query("SELECT t FROM note").get()).toEqual({ t: "hello" });
			db.close();
			await expect(restoreBackup(h.ops, h.paths, backup.file, out, h.identity)).rejects.toThrow("already exists");
		} finally {
			rmSync(other, { recursive: true, force: true });
		}
	});

	it("refuses every live store path, including the stat store", async () => {
		const h = await ready();
		const aiState = makeTempDir("dg-ai-state-");
		const saved = process.env["AI_STATE_DIR"];
		process.env["AI_STATE_DIR"] = aiState;
		try {
			const [backup] = await createBackups(h.ops, h.paths);
			const live = [
				h.paths.dbPath,
				h.paths.memoryDbPath,
				join(h.paths.phoneRoot, "phone.db"),
				join(aiState, "stat", "stat.db"),
				join(aiState, "stat", "stat.db-wal"),
			];
			for (const target of live) {
				await expect(restoreBackup(h.ops, h.paths, backup.file, target, h.identity)).rejects.toThrow("live store");
			}
		} finally {
			if (saved === undefined) delete process.env["AI_STATE_DIR"];
			else process.env["AI_STATE_DIR"] = saved;
		}
	});
});

describe("data key guards", () => {
	it("refuses to make a new identity when dg.db cannot be read, and treats a dg.db without core_meta as holding no key", async () => {
		const h = host();
		mkdirSync(h.paths.stateDir, { recursive: true });
		writeFileSync(join(h.paths.stateDir, "dg.db"), "this is not a database at all, not even close");
		await expect(ensureAgeKey(h.ops, h.paths, h.store)).rejects.toThrow("cannot read the wrapped data key");
		expect(existsSync(join(h.paths.stateDir, IDENTITY_FILE))).toBe(false);
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
		rmSync(join(h.paths.stateDir, "dg.db"));
		const bare = new Database(join(h.paths.stateDir, "dg.db"));
		bare.run("CREATE TABLE other (x TEXT)");
		bare.close();
		await expect(ensureAgeKey(h.ops, h.paths, h.store)).resolves.toMatchObject({ created: true });
	});

	it("refuses to rewrap when the identity is gone", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.ops, h.paths, h.store);
			const empty = { read: async () => undefined, write: async () => "file" as const };
			await expect(rewrapDek(db, h.ops, h.paths, empty as never)).rejects.toThrow("no age identity");
		} finally {
			db.close();
		}
	});

	it("refuses a wrapped data key that unwraps to the wrong length", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.ops, h.paths, h.store);
			db.run("UPDATE core_meta SET value = ? WHERE key = 'dek_wrapped'", [await h.ops.wrap(Buffer.alloc(16, 1), readRecipients(recipientsPath(h.paths)))]);
			await expect(rewrapDek(db, h.ops, h.paths, h.store)).rejects.toThrow("wrong length");
			await expect(ensureDek(db, h.ops, h.paths, h.store)).rejects.toThrow("wrong length");
		} finally {
			db.close();
		}
	});

	it("rolls back the rewrap when the write fails", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.ops, h.paths, h.store);
			const before = Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array);
			db.run("CREATE TRIGGER no_dek_id BEFORE UPDATE ON core_meta WHEN NEW.key = 'dek_id' BEGIN SELECT RAISE(ABORT, 'nope'); END");
			await expect(rewrapDek(db, h.ops, h.paths, h.store)).rejects.toThrow("nope");
			expect(Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array).equals(before)).toBe(true);
			db.run("DROP TRIGGER no_dek_id");
			expect(await rewrapDek(db, h.ops, h.paths, h.store)).toBe(true);
		} finally {
			db.close();
		}
	});

	it("keeps the data key id stable and keyed", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			const dek = await ensureDek(db, h.ops, h.paths, h.store);
			const id = getMeta(db, "dek_id");
			const { createHash } = await import("node:crypto");
			expect(typeof id).toBe("string");
			expect(id).not.toBe(createHash("sha256").update(dek).digest("hex").slice(0, 16));
			await rewrapDek(db, h.ops, h.paths, h.store);
			expect(getMeta(db, "dek_id")).toBe(id);
		} finally {
			db.close();
		}
	});
});

describe("more mutation coverage", () => {
	it("verify with an identity refuses a database that fails integrity_check", async () => {
		const h = await ready();
		const dir = mkdtempSync(join(h.root, "vbad-"));
		const src = join(dir, "bad.db");
		const db = new Database(src);
		db.run("PRAGMA page_size=1024");
		db.run("CREATE TABLE t (x BLOB)");
		const blob = Buffer.alloc(768, 7);
		for (let i = 0; i < 400; i++) db.run("INSERT INTO t VALUES (?)", [blob]);
		db.close();
		const data = readFileSync(src);
		data.fill(0xff, 1024 * 5, 1024 * 6);
		const file = join(dir, "dg-20261212T000000Z.db.age");
		writeFileSync(file, await h.ops.wrap(data, readRecipients(recipientsPath(h.paths))));
		const { verifyBackup } = await import("../../src/dgdb/backup");
		await expect(verifyBackup(h.ops, file)).resolves.toBeUndefined();
		await expect(verifyBackup(h.ops, file, h.identity)).rejects.toThrow("decrypts but fails integrity_check");
	});

	it("refuses a wrapped data key whose round trip does not give the same key back", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			const lying: AgeOps = { ...h.ops, unwrap: async () => Buffer.alloc(32, 9) };
			await expect(ensureDek(db, lying, h.paths, h.store)).rejects.toThrow("did not survive a wrap and unwrap");
			expect(getMeta(db, "dek_wrapped")).toBeNull();
		} finally {
			db.close();
		}
	});

	it("rolls back a new data key when its id cannot be written", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			db.run("CREATE TRIGGER no_new_id BEFORE INSERT ON core_meta WHEN NEW.key = 'dek_id' BEGIN SELECT RAISE(ABORT, 'noid'); END");
			await expect(ensureDek(db, h.ops, h.paths, h.store)).rejects.toThrow("noid");
			expect(getMeta(db, "dek_wrapped")).toBeNull();
			db.run("DROP TRIGGER no_new_id");
			await ensureDek(db, h.ops, h.paths, h.store);
			expect(getMeta(db, "dek_wrapped")).toBeInstanceOf(Uint8Array);
		} finally {
			db.close();
		}
	});

	it("creates dg.db at mode 0600 under a permissive umask", () => {
		const root = makeTempDir("dg-dbmode-");
		const old = process.umask(0o000);
		try {
			const path = join(root, "state", "dg.db");
			const db = openDgDb(path);
			db.close();
			const { statSync } = require("node:fs") as typeof import("node:fs");
			expect(statSync(path).mode & 0o777).toBe(0o600);
		} finally {
			process.umask(old);
		}
	});
});

describe("fail-closed data key checks", () => {
	it("refuses a corrupt dg.db when the identity and recipients are gone, and changes nothing", async () => {
		const h = host();
		await ensureAgeKey(h.ops, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		await ensureDek(db, h.ops, h.paths, h.store);
		db.close();
		rmSync(join(h.paths.stateDir, IDENTITY_FILE));
		rmSync(recipientsPath(h.paths));
		const data = readFileSync(join(h.paths.stateDir, "dg.db"));
		data.fill(0x5a, 0, 64);
		writeFileSync(join(h.paths.stateDir, "dg.db"), data);
		await expect(ensureAgeKey(h.ops, h.paths, h.store)).rejects.toThrow("cannot read the wrapped data key");
		expect(existsSync(join(h.paths.stateDir, IDENTITY_FILE))).toBe(false);
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
	});

	it("does not rewrap when the new wrap does not open with the held identity, and keeps the stored wrap", async () => {
		const h = host();
		await ensureAgeKey(h.ops, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.ops, h.paths, h.store);
			const before = Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array);
			let decrypts = 0;
			const lying: AgeOps = {
				...h.ops,
				unwrap: async (data, identity) => {
					const result = await h.ops.unwrap(data, identity);
					decrypts++;
					return decrypts === 2 ? Buffer.alloc(32, 9) : result;
				},
			};
			await expect(rewrapDek(db, lying, h.paths, h.store)).rejects.toThrow("did not survive a wrap and unwrap");
			expect(decrypts).toBe(2);
			expect(Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array).equals(before)).toBe(true);
		} finally {
			db.close();
		}
	});

	it("refuses to rebuild a missing recipients file from an identity that does not open the stored data key", async () => {
		const h = host();
		await ensureAgeKey(h.ops, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		await ensureDek(db, h.ops, h.paths, h.store);
		db.close();
		rmSync(recipientsPath(h.paths));
		const other = await h.ops.generateIdentity();
		writeFileSync(join(h.paths.stateDir, IDENTITY_FILE), other.identity + "\n", { mode: 0o600 });
		await expect(ensureAgeKey(h.ops, h.paths, h.store)).rejects.toThrow("does not open the data key");
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
	});

	it("rebuilds a missing recipients file from the identity that opens the stored data key", async () => {
		const h = host();
		await ensureAgeKey(h.ops, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		const dek = await ensureDek(db, h.ops, h.paths, h.store);
		db.close();
		const before = readFileSync(recipientsPath(h.paths), "utf8");
		rmSync(recipientsPath(h.paths));
		await expect(ensureAgeKey(h.ops, h.paths, h.store)).resolves.toMatchObject({ created: false });
		expect(readFileSync(recipientsPath(h.paths), "utf8")).toBe(before);
		const again = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			expect((await ensureDek(again, h.ops, h.paths, h.store)).equals(dek)).toBe(true);
		} finally {
			again.close();
		}
	});
});
