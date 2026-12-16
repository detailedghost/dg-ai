import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { encryptBytes, generateIdentity, spawnAge } from "../../src/dgdb/age";
import { backupDir, createBackups, listBackups, restoreBackup } from "../../src/dgdb/backup";
import { getMeta, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek, recipientsPath, rewrapDek } from "../../src/dgdb/dek";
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
	return { root, paths, store: createIdentityStore(paths, { env: {}, keychain: null }), run: fakeAge() };
}

async function ready() {
	const h = host();
	await ensureAgeKey(h.run, h.paths, h.store);
	const db = openDgDb(join(h.paths.stateDir, "dg.db"));
	db.run("CREATE TABLE note (t TEXT) STRICT");
	db.run("INSERT INTO note VALUES ('hello')");
	db.close();
	return { ...h, identity: (await h.store.read())!.identity };
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
	const saved: Record<string, string | undefined> = {};
	for (const [k, v] of Object.entries(vars)) {
		saved[k] = process.env[k];
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	try {
		return await fn();
	} finally {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

describe("age runner limits", () => {
	function fakeBin(body: string): string {
		const dir = makeTempDir("dg-bin-");
		writeFileSync(join(dir, "age"), "#!/bin/sh\n" + body + "\n");
		chmodSync(join(dir, "age"), 0o755);
		return dir;
	}

	it("stops a program that never finishes and says how long it waited", async () => {
		const dir = fakeBin("exec sleep 20");
		await withEnv({ DG_AGE_DIR: dir, DG_AGE_TIMEOUT_MS: "300" }, async () => {
			const started = Date.now();
			await expect(spawnAge("age", ["--version"])).rejects.toThrow("age did not finish within 0.3 seconds and was stopped");
			expect(Date.now() - started).toBeLessThan(10_000);
		});
	});

	it("ignores an invalid DG_AGE_TIMEOUT_MS and returns the output of a program that finishes", async () => {
		const dir = fakeBin("echo v1.4.0");
		await withEnv({ DG_AGE_DIR: dir, DG_AGE_TIMEOUT_MS: "nonsense" }, async () => {
			const result = await spawnAge("age", ["--version"]);
			expect(result.code).toBe(0);
			expect(new TextDecoder().decode(result.stdout).trim()).toBe("v1.4.0");
		});
		await withEnv({ DG_AGE_DIR: dir, DG_AGE_TIMEOUT_MS: "-5" }, async () => {
			expect((await spawnAge("age", ["--version"])).code).toBe(0);
		});
	});

	it("reports a program it cannot start", async () => {
		const dir = fakeBin("echo hi");
		chmodSync(join(dir, "age"), 0o644);
		await withEnv({ DG_AGE_DIR: dir }, async () => {
			await expect(spawnAge("age", ["--version"])).rejects.toThrow("could not run age; install age 1.4.0 or later");
		});
	});

	it("reports the first line of stderr when age fails", async () => {
		const dir = fakeBin("echo first line >&2; echo second line >&2; exit 3");
		await withEnv({ DG_AGE_DIR: dir }, async () => {
			const result = await spawnAge("age", ["-d"]);
			expect(result.code).toBe(3);
			expect(result.stderr).toContain("second line");
		});
		const { decryptBytes } = await import("../../src/dgdb/age");
		await withEnv({ DG_AGE_DIR: dir }, async () => {
			await expect(decryptBytes(spawnAge, new Uint8Array([1]), "AGE-SECRET-KEY-PQ-1X")).rejects.toThrow("age decrypt failed: first line");
		});
	});
});

describe("backup folder guards", () => {
	it("reports a lock path that is not a usable folder", async () => {
		const h = await ready();
		rmSync(backupDir(h.paths), { recursive: true, force: true });
		mkdirSync(join(h.paths.stateDir, "backup"), { recursive: true });
		// Make the backup folder itself a file so the lock cannot be created.
		rmSync(backupDir(h.paths), { recursive: true, force: true });
		writeFileSync(backupDir(h.paths), "x");
		await expect(createBackups(h.run, h.paths)).rejects.toThrow();
		rmSync(backupDir(h.paths), { force: true });
	});

	it("lists newest first, then by name, and skips the scratch folder and lock", async () => {
		const h = await ready();
		await createBackups(h.run, h.paths, new Date("2026-12-10T00:00:00Z"));
		await createBackups(h.run, h.paths, new Date("2026-12-12T00:00:00Z"));
		mkdirSync(join(backupDir(h.paths), ".tmp", "x"), { recursive: true });
		const listed = listBackups(h.paths).map((b) => b.stamp);
		expect(listed).toEqual([...listed].sort().reverse());
		expect(listed[0]).toBe("20261212T000000Z");
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toContain("x");
	});

	it("removes scratch folders and partial files when encryption fails", async () => {
		const h = await ready();
		const failing = async (bin: "age" | "age-keygen", args: string[], stdin?: Uint8Array | string) => {
			if (args[0] === "-e") return { code: 1, stdout: new Uint8Array(), stderr: "boom\n" };
			return h.run(bin, args, stdin);
		};
		await expect(createBackups(failing as typeof h.run, h.paths)).rejects.toThrow("boom");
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
		const broken = await encryptBytes(h.run, data, recipientsPath(h.paths));
		const file = join(dir, "dg-20261212T000000Z.db.age");
		writeFileSync(file, broken);
		const out = join(h.root, "broken-out.db");
		await expect(restoreBackup(h.run, h.paths, file, out, h.identity)).rejects.toThrow("decrypts but fails integrity_check");
		expect(existsSync(out)).toBe(false);
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toEqual([]);
	});

	it("restores across file systems by copying, still without overwriting", async () => {
		const h = await ready();
		const [backup] = await createBackups(h.run, h.paths);
		const other = mkdtempSync("/dev/shm/dg-xdev-");
		try {
			const out = join(other, "restored.db");
			await restoreBackup(h.run, h.paths, backup.file, out, h.identity);
			const db = new Database(out, { readonly: true });
			expect(db.query("SELECT t FROM note").get()).toEqual({ t: "hello" });
			db.close();
			await expect(restoreBackup(h.run, h.paths, backup.file, out, h.identity)).rejects.toThrow("already exists");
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
			const [backup] = await createBackups(h.run, h.paths);
			const live = [
				h.paths.dbPath,
				h.paths.memoryDbPath,
				join(h.paths.phoneRoot, "phone.db"),
				join(aiState, "stat", "stat.db"),
				join(aiState, "stat", "stat.db-wal"),
			];
			for (const target of live) {
				await expect(restoreBackup(h.run, h.paths, backup.file, target, h.identity)).rejects.toThrow("live store");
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
		await expect(ensureAgeKey(h.run, h.paths, h.store)).rejects.toThrow("cannot read the wrapped data key");
		expect(existsSync(join(h.paths.stateDir, IDENTITY_FILE))).toBe(false);
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
		rmSync(join(h.paths.stateDir, "dg.db"));
		const bare = new Database(join(h.paths.stateDir, "dg.db"));
		bare.run("CREATE TABLE other (x TEXT)");
		bare.close();
		await expect(ensureAgeKey(h.run, h.paths, h.store)).resolves.toMatchObject({ created: true });
	});

	it("refuses to rewrap when the identity is gone", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.run, h.paths, h.store);
			const empty = { read: async () => undefined, write: async () => "file" as const };
			await expect(rewrapDek(db, h.run, h.paths, empty as never)).rejects.toThrow("no age identity");
		} finally {
			db.close();
		}
	});

	it("refuses a wrapped data key that unwraps to the wrong length", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.run, h.paths, h.store);
			db.run("UPDATE core_meta SET value = ? WHERE key = 'dek_wrapped'", [await encryptBytes(h.run, Buffer.alloc(16, 1), recipientsPath(h.paths))]);
			await expect(rewrapDek(db, h.run, h.paths, h.store)).rejects.toThrow("wrong length");
			await expect(ensureDek(db, h.run, h.paths, h.store)).rejects.toThrow("wrong length");
		} finally {
			db.close();
		}
	});

	it("rolls back the rewrap when the write fails", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.run, h.paths, h.store);
			const before = Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array);
			db.run("CREATE TRIGGER no_dek_id BEFORE UPDATE ON core_meta WHEN NEW.key = 'dek_id' BEGIN SELECT RAISE(ABORT, 'nope'); END");
			await expect(rewrapDek(db, h.run, h.paths, h.store)).rejects.toThrow("nope");
			expect(Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array).equals(before)).toBe(true);
			db.run("DROP TRIGGER no_dek_id");
			expect(await rewrapDek(db, h.run, h.paths, h.store)).toBe(true);
		} finally {
			db.close();
		}
	});

	it("keeps the data key id stable and keyed", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			const dek = await ensureDek(db, h.run, h.paths, h.store);
			const id = getMeta(db, "dek_id");
			const { createHash } = await import("node:crypto");
			expect(typeof id).toBe("string");
			expect(id).not.toBe(createHash("sha256").update(dek).digest("hex").slice(0, 16));
			await rewrapDek(db, h.run, h.paths, h.store);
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
		writeFileSync(file, await encryptBytes(h.run, data, recipientsPath(h.paths)));
		const { verifyBackup } = await import("../../src/dgdb/backup");
		await expect(verifyBackup(h.run, file)).resolves.toBeUndefined();
		await expect(verifyBackup(h.run, file, h.identity)).rejects.toThrow("decrypts but fails integrity_check");
	});

	it("refuses a wrapped data key whose round trip does not give the same key back", async () => {
		const h = await ready();
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			const lying = async (bin: "age" | "age-keygen", args: string[], stdin?: Uint8Array | string) => {
				const result = await h.run(bin, args, stdin);
				if (args[0] === "-d" && result.code === 0) return { ...result, stdout: Buffer.alloc(32, 9) };
				return result;
			};
			await expect(ensureDek(db, lying as typeof h.run, h.paths, h.store)).rejects.toThrow("did not survive a wrap and unwrap");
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
			await expect(ensureDek(db, h.run, h.paths, h.store)).rejects.toThrow("noid");
			expect(getMeta(db, "dek_wrapped")).toBeNull();
			db.run("DROP TRIGGER no_new_id");
			await ensureDek(db, h.run, h.paths, h.store);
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

	it("treats a timeout of zero as unset", async () => {
		const dir = makeTempDir("dg-bin0-");
		writeFileSync(join(dir, "age"), "#!/bin/sh\necho v1.4.0\n");
		chmodSync(join(dir, "age"), 0o755);
		await withEnv({ DG_AGE_DIR: dir, DG_AGE_TIMEOUT_MS: "0" }, async () => {
			expect((await spawnAge("age", ["--version"])).code).toBe(0);
		});
	});
});

describe("fail-closed data key checks", () => {
	it("refuses a corrupt dg.db when the identity and recipients are gone, and changes nothing", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		await ensureDek(db, h.run, h.paths, h.store);
		db.close();
		rmSync(join(h.paths.stateDir, IDENTITY_FILE));
		rmSync(recipientsPath(h.paths));
		const data = readFileSync(join(h.paths.stateDir, "dg.db"));
		data.fill(0x5a, 0, 64);
		writeFileSync(join(h.paths.stateDir, "dg.db"), data);
		await expect(ensureAgeKey(h.run, h.paths, h.store)).rejects.toThrow("cannot read the wrapped data key");
		expect(existsSync(join(h.paths.stateDir, IDENTITY_FILE))).toBe(false);
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
	});

	it("does not rewrap when the new wrap does not open with the held identity, and keeps the stored wrap", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			await ensureDek(db, h.run, h.paths, h.store);
			const before = Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array);
			let decrypts = 0;
			const lying = async (bin: "age" | "age-keygen", args: string[], stdin?: Uint8Array | string) => {
				const result = await h.run(bin, args, stdin);
				if (args[0] === "-d" && result.code === 0) {
					decrypts++;
					// The first decrypt opens the stored key; the second is the round trip of the new wrap.
					if (decrypts === 2) return { ...result, stdout: Buffer.alloc(32, 9) };
				}
				return result;
			};
			await expect(rewrapDek(db, lying as typeof h.run, h.paths, h.store)).rejects.toThrow("did not survive a wrap and unwrap");
			expect(decrypts).toBe(2);
			expect(Buffer.from(getMeta(db, "dek_wrapped") as Uint8Array).equals(before)).toBe(true);
		} finally {
			db.close();
		}
	});

	it("refuses to rebuild a missing recipients file from an identity that does not open the stored data key", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		await ensureDek(db, h.run, h.paths, h.store);
		db.close();
		rmSync(recipientsPath(h.paths));
		const other = await generateIdentity(h.run);
		writeFileSync(join(h.paths.stateDir, IDENTITY_FILE), other.identity + "\n", { mode: 0o600 });
		await expect(ensureAgeKey(h.run, h.paths, h.store)).rejects.toThrow("does not open the data key");
		expect(existsSync(recipientsPath(h.paths))).toBe(false);
	});

	it("rebuilds a missing recipients file from the identity that opens the stored data key", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		const dek = await ensureDek(db, h.run, h.paths, h.store);
		db.close();
		const before = readFileSync(recipientsPath(h.paths), "utf8");
		rmSync(recipientsPath(h.paths));
		await expect(ensureAgeKey(h.run, h.paths, h.store)).resolves.toMatchObject({ created: false });
		expect(readFileSync(recipientsPath(h.paths), "utf8")).toBe(before);
		const again = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			expect((await ensureDek(again, h.run, h.paths, h.store)).equals(dek)).toBe(true);
		} finally {
			again.close();
		}
	});
});
