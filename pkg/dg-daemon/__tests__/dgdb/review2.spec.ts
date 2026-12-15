import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { decryptBytes, generateIdentity, spawnAge } from "../../src/dgdb/age";
import { backupDir, createBackups, listBackups, restoreBackup } from "../../src/dgdb/backup";
import { getMeta, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek, recipientsPath, rewrapDek } from "../../src/dgdb/dek";
import { createIdentityStore, IDENTITY_FILE } from "../../src/dgdb/identity";
import { fakeKeychain } from "../utils/fake-keychain";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

function host() {
	const root = makeTempDir("dg-rev2-");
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

describe("recovery recipient", () => {
	it("opens the data key after it is added and init runs again", async () => {
		const { paths, store, run } = host();
		await ensureAgeKey(run, paths, store);
		const db = openDgDb(join(paths.stateDir, "dg.db"));
		try {
			const dek = await ensureDek(db, run, paths, store);
			const recovery = await generateIdentity(run);
			writeFileSync(recipientsPath(paths), readFileSync(recipientsPath(paths), "utf8") + recovery.recipient + "\n");
			await ensureAgeKey(run, paths, store);
			const opened = Buffer.from(await decryptBytes(run, getMeta(db, "dek_wrapped") as Uint8Array, recovery.identity));
			expect(opened.equals(dek)).toBe(true);
			expect((await ensureDek(db, run, paths, store)).equals(dek)).toBe(true);
		} finally {
			db.close();
		}
	});
});

describe("no silent new identity", () => {
	it("refuses to make a new identity when dg.db holds a wrapped data key and the identity and recipients are gone", async () => {
		const { paths, store, run } = host();
		await ensureAgeKey(run, paths, store);
		const db = openDgDb(join(paths.stateDir, "dg.db"));
		await ensureDek(db, run, paths, store);
		db.close();
		rmSync(join(paths.stateDir, IDENTITY_FILE));
		rmSync(recipientsPath(paths));
		await expect(ensureAgeKey(run, paths, store)).rejects.toThrow("wrapped data key");
		expect(existsSync(join(paths.stateDir, IDENTITY_FILE))).toBe(false);
	});
});

describe("restore guards", () => {
	async function made() {
		const h = host();
		await ensureAgeKey(h.run, paths(h), h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		db.run("CREATE TABLE note (t TEXT) STRICT");
		db.close();
		const [backup] = await createBackups(h.run, h.paths);
		return { ...h, backup, identity: (await h.store.read())!.identity };
	}
	const paths = (h: ReturnType<typeof host>) => h.paths;

	it("refuses a dangling symlink at the target and leaves it alone", async () => {
		const h = await made();
		const link = join(h.root, "dangling.db");
		symlinkSync(join(h.root, "missing.db"), link);
		await expect(restoreBackup(h.run, h.paths, h.backup.file, link, h.identity)).rejects.toThrow("already exists");
		expect(existsSync(join(h.root, "missing.db"))).toBe(false);
	});

	it("refuses the -wal and -shm files of a live store", async () => {
		const h = await made();
		for (const suffix of ["-wal", "-shm"]) {
			const target = join(h.paths.stateDir, "daemon", "credentials.db" + suffix);
			await expect(restoreBackup(h.run, h.paths, h.backup.file, target, h.identity)).rejects.toThrow("live store");
		}
	});

	it("leaves no scratch folder and no lock behind", async () => {
		const h = await made();
		const out = join(h.root, "restored.db");
		await restoreBackup(h.run, h.paths, h.backup.file, out, h.identity);
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toEqual([]);
		expect(existsSync(join(backupDir(h.paths), ".create.lock"))).toBe(false);
		expect(listBackups(h.paths)).toHaveLength(1);
	});

	it("refuses to restore a backup that decrypts to something that is not a database, and writes nothing", async () => {
		const h = await made();
		const junk = join(h.root, "junk.db.age");
		const { encryptBytes } = await import("../../src/dgdb/age");
		const body = Buffer.concat([Buffer.from("not a database "), Buffer.alloc(300, 1)]);
		const recipients = readFileSync(recipientsPath(h.paths), "utf8");
		expect(recipients.length).toBeGreaterThan(0);
		writeFileSync(junk, await encryptBytes(h.run, body, recipientsPath(h.paths)));
		const out = join(h.root, "junk-out.db");
		await expect(restoreBackup(h.run, h.paths, junk, out, h.identity)).rejects.toThrow();
		expect(existsSync(out)).toBe(false);
	});

	it("refuses to start while another create holds the lock", async () => {
		const h = await made();
		mkdirSync(join(backupDir(h.paths), ".create.lock"));
		await expect(createBackups(h.run, h.paths)).rejects.toThrow("another dg backup create");
		rmSync(join(backupDir(h.paths), ".create.lock"), { recursive: true });
	});
});

describe("real age recovery", () => {
	const dir = process.env.DG_AGE_DIR;
	const have = dir ? existsSync(join(dir, "age")) : Bun.which("age") !== null;
	(have ? it : it.skip)("a recovery identity opens the rewrapped data key with the real age binary", async () => {
		const h = host();
		await ensureAgeKey(spawnAge, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			const dek = await ensureDek(db, spawnAge, h.paths, h.store);
			const recovery = await generateIdentity(spawnAge);
			await expect(decryptBytes(spawnAge, getMeta(db, "dek_wrapped") as Uint8Array, recovery.identity)).rejects.toThrow();
			writeFileSync(recipientsPath(h.paths), readFileSync(recipientsPath(h.paths), "utf8") + recovery.recipient + "\n");
			await ensureAgeKey(spawnAge, h.paths, h.store);
			expect(Buffer.from(await decryptBytes(spawnAge, getMeta(db, "dek_wrapped") as Uint8Array, recovery.identity)).equals(dek)).toBe(true);
		} finally {
			db.close();
		}
	});
});

describe("two processes", () => {
	it("open dg.db at the same time and both succeed", async () => {
		const root = makeTempDir("dg-multi-");
		const path = join(root, "state", "dg.db");
		const dbModule = join(import.meta.dir, "../../src/dgdb/db.ts");
		const script =
			'import { openDgDb } from "' + dbModule + '"; const db = openDgDb(process.argv[1]); db.run("BEGIN IMMEDIATE");' +
			' db.run("COMMIT"); db.close(); console.log("ok");';
		const run = () => Bun.spawn([process.execPath, "-e", script, path], { stdout: "pipe", stderr: "pipe" });
		const procs = [run(), run(), run(), run()];
		const results = await Promise.all(
			procs.map(async (p) => ({ code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() })),
		);
		for (const result of results) expect([result.code, result.out.trim(), result.err]).toEqual([0, "ok", ""]);
		const db = openDgDb(path);
		expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
		db.close();
	});
});

describe("more review coverage", () => {
	it("refuses a relative DG_AGE_DIR and a DG_AGE_DIR without the program", async () => {
		const saved = process.env.DG_AGE_DIR;
		try {
			process.env.DG_AGE_DIR = "relative/dir";
			await expect(spawnAge("age", ["--version"])).rejects.toThrow("absolute path");
			process.env.DG_AGE_DIR = makeTempDir("dg-nodir-");
			await expect(spawnAge("age", ["--version"])).rejects.toThrow("is not a file");
		} finally {
			if (saved === undefined) delete process.env.DG_AGE_DIR;
			else process.env.DG_AGE_DIR = saved;
		}
	});

	it("takes over a stale create lock and refuses a fresh one", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		openDgDb(join(h.paths.stateDir, "dg.db")).close();
		const lock = join(backupDir(h.paths), ".create.lock");
		mkdirSync(backupDir(h.paths), { recursive: true });
		mkdirSync(lock);
		const old = new Date(Date.now() - 11 * 60_000);
		utimesSync(lock, old, old);
		expect(await createBackups(h.run, h.paths)).toHaveLength(1);
		expect(existsSync(lock)).toBe(false);
	});

	it("refuses a dg.db path that is a directory or a symlink", async () => {
		const root = makeTempDir("dg-notfile-");
		mkdirSync(join(root, "asdir"));
		expect(() => openDgDb(join(root, "asdir"))).toThrow("not a regular file");
		writeFileSync(join(root, "real.db"), "");
		symlinkSync(join(root, "real.db"), join(root, "link.db"));
		expect(() => openDgDb(join(root, "link.db"))).toThrow("not a regular file");
	});

	it("restores through a symlinked parent folder and still refuses the live store by its real path", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		openDgDb(join(h.paths.stateDir, "dg.db")).close();
		const [backup] = await createBackups(h.run, h.paths);
		const identity = (await h.store.read())!.identity;
		const linkDir = join(h.root, "linkdir");
		symlinkSync(h.paths.stateDir, linkDir);
		await expect(restoreBackup(h.run, h.paths, backup.file, join(linkDir, "dg.db"), identity)).rejects.toThrow();
		await restoreBackup(h.run, h.paths, backup.file, join(linkDir, "copy.db"), identity);
		expect(existsSync(join(h.paths.stateDir, "copy.db"))).toBe(true);
	});

	it("restored files are mode 0600", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		openDgDb(join(h.paths.stateDir, "dg.db")).close();
		const [backup] = await createBackups(h.run, h.paths);
		const out = join(h.root, "mode.db");
		await restoreBackup(h.run, h.paths, backup.file, out, (await h.store.read())!.identity);
		expect(statSync(out).mode & 0o777).toBe(0o600);
		expect(statSync(backup.file).mode & 0o777).toBe(0o600);
	});

	it("refuses a keychain identity that is not post-quantum", async () => {
		const stateDir = join(makeTempDir("dg-kcpq-"), "state");
		const kc = fakeKeychain(Buffer.from("AGE-SECRET-KEY-1" + "Q".repeat(40)).toString("base64"));
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: kc.backend });
		await expect(store.read()).rejects.toThrow("not a post-quantum identity");
	});

	it("writes the identity file at mode 0600 even under a permissive umask", async () => {
		const stateDir = join(makeTempDir("dg-umask-"), "state");
		const old = process.umask(0o000);
		try {
			const store = createIdentityStore({ stateDir }, { env: {}, keychain: null });
			await store.write("AGE-SECRET-KEY-PQ-1" + "Q".repeat(40));
			expect(statSync(join(stateDir, IDENTITY_FILE)).mode & 0o777).toBe(0o600);
		} finally {
			process.umask(old);
		}
	});

	it("rewrap reports false when there is no data key yet", async () => {
		const h = host();
		await ensureAgeKey(h.run, h.paths, h.store);
		const db = openDgDb(join(h.paths.stateDir, "dg.db"));
		try {
			expect(await rewrapDek(db, h.run, h.paths, h.store)).toBe(false);
			await ensureDek(db, h.run, h.paths, h.store);
			expect(await rewrapDek(db, h.run, h.paths, h.store)).toBe(true);
		} finally {
			db.close();
		}
	});
});
