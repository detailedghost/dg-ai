import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import fixture from "../../../common/fixtures/dgdb/age.json";
import identityTexts from "../../../common/fixtures/dgdb/identity.json";
import { ageOps } from "../../src/dgdb/age";
import { backupDir, createBackups, restoreBackup, verifyBackup } from "../../src/dgdb/backup";
import { getMeta, openDgDb, putMeta } from "../../src/dgdb/db";
import { ensureAgeKey, ensureDek, readDek, readRecipients, recipientsPath, rewrapDek } from "../../src/dgdb/dek";
import { createIdentityStore } from "../../src/dgdb/identity";
import { hexToBytes, pqIdentityLine } from "./pq-line";

setDefaultTimeout(180_000);

const savedPath = process.env.PATH;
beforeEach(() => {
	process.env.PATH = "";
});
afterEach(() => {
	process.env.PATH = savedPath;
	removeTempDirs();
});

function host() {
	const root = makeTempDir("dg-rewire-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	return { root, paths, store: createIdentityStore(paths, { env: {}, keychain: null }), db: () => openDgDb(join(paths.stateDir, "dg.db")) };
}

describe("the key and the data key with typage and an empty PATH", () => {
	it("ensureAgeKey makes a key, a recipients file and, with ensureDek, a wrapped data key", async () => {
		const { paths, store, db } = host();
		const made = await ensureAgeKey(ageOps, paths, store);
		expect(made.created).toBe(true);
		expect(readRecipients(recipientsPath(paths))).toEqual(made.recipients);
		const conn = db();
		try {
			await ensureDek(conn, ageOps, paths, store);
			expect(getMeta(conn, "dek_wrapped")).toBeInstanceOf(Uint8Array);
		} finally {
			conn.close();
		}
	});

	it("ensureDek then readDek return the same 32 bytes", async () => {
		const { paths, store, db } = host();
		await ensureAgeKey(ageOps, paths, store);
		const conn = db();
		try {
			const made = await ensureDek(conn, ageOps, paths, store);
			const read = await readDek(conn, ageOps, store);
			expect(read).toHaveLength(32);
			expect(read.equals(made)).toBe(true);
		} finally {
			conn.close();
		}
	});

	it("rewrapDek after a second recipient is added gives a key that each identity opens", async () => {
		const { paths, store, db } = host();
		await ensureAgeKey(ageOps, paths, store);
		const conn = db();
		try {
			const dek = await ensureDek(conn, ageOps, paths, store);
			const recovery = await ageOps.generateIdentity();
			writeFileSync(recipientsPath(paths), readFileSync(recipientsPath(paths), "utf8") + recovery.recipient + "\n");
			expect(await rewrapDek(conn, ageOps, paths, store)).toBe(true);
			const wrapped = getMeta(conn, "dek_wrapped") as Uint8Array;
			expect(Buffer.from(await ageOps.unwrap(wrapped, recovery.identity)).equals(dek)).toBe(true);
			expect(Buffer.from(await ageOps.unwrap(wrapped, (await store.read())!.identity)).equals(dek)).toBe(true);
		} finally {
			conn.close();
		}
	});

	it("ensureDek with a recipients file of zero recipients fails with the install-step text", async () => {
		const { paths, store, db } = host();
		await ensureAgeKey(ageOps, paths, store);
		writeFileSync(recipientsPath(paths), "# none\n");
		const conn = db();
		try {
			await expect(ensureDek(conn, ageOps, paths, store)).rejects.toThrow("no age recipient; run the install step first");
		} finally {
			conn.close();
		}
	});

	it.each(["plain-31", "plain-33", "plain-4097"])("readDek gives the wrong-length text for the vector %s", async (name) => {
		const vector = fixture.vectors.find((item) => item.name === name)!;
		const conn = openDgDb(join(makeTempDir("dg-rewire-dek-"), "dg.db"));
		try {
			putMeta(conn, "dek_wrapped", hexToBytes(vector.fileHex));
			const store = { read: async () => ({ identity: pqIdentityLine(hexToBytes(vector.seed)), source: "file" as const }), write: async () => "file" as const };
			await expect(readDek(conn, ageOps, store)).rejects.toThrow(identityTexts.age.wrongLength);
		} finally {
			conn.close();
		}
	});

	it("readDek opens the key that real age 1.4.0 wrote (the vector age-one)", async () => {
		const vector = fixture.vectors.find((item) => item.name === "age-one")!;
		const conn = openDgDb(join(makeTempDir("dg-rewire-dek-"), "dg.db"));
		try {
			putMeta(conn, "dek_wrapped", hexToBytes(vector.fileHex));
			const store = { read: async () => ({ identity: pqIdentityLine(hexToBytes(vector.seed)), source: "file" as const }), write: async () => "file" as const };
			expect(Buffer.from(await readDek(conn, ageOps, store)).toString("hex")).toBe(fixture.testOnlyKeyHex);
		} finally {
			conn.close();
		}
	});
});

describe("backups with typage and an empty PATH", () => {
	async function ready(megabytes = 0) {
		const h = host();
		await ensureAgeKey(ageOps, h.paths, h.store);
		const conn = h.db();
		conn.run("CREATE TABLE note (t TEXT) STRICT");
		conn.run("INSERT INTO note VALUES ('kept')");
		if (megabytes > 0) {
			conn.run("CREATE TABLE bulk (x BLOB) STRICT");
			const block = Buffer.alloc(1024 * 1024, 7);
			for (let index = 0; index < megabytes; index++) conn.run("INSERT INTO bulk VALUES (?)", [block]);
		}
		await ensureDek(conn, ageOps, h.paths, h.store);
		conn.close();
		return { ...h, identity: (await h.store.read())!.identity };
	}

	it("createBackups, verifyBackup with the identity and restoreBackup give a database that passes integrity_check", async () => {
		const h = await ready();
		const [made] = await createBackups(ageOps, h.paths);
		await verifyBackup(ageOps, made.file, h.identity);
		const out = join(h.root, "restored.db");
		await restoreBackup(ageOps, h.paths, made.file, out, h.identity);
		const restored = new Database(out, { readonly: true });
		expect(restored.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
		expect(restored.query("SELECT t FROM note").get()).toEqual({ t: "kept" });
		restored.close();
	});

	it("a backup of a 32 MiB database succeeds and leaves no scratch folder", async () => {
		const h = await ready(32);
		const [made] = await createBackups(ageOps, h.paths);
		expect(statSync(made.file).size).toBeGreaterThan(32 * 1024 * 1024);
		expect(readdirSync(join(backupDir(h.paths), ".tmp"))).toEqual([]);
		const out = join(h.root, "restored.db");
		await restoreBackup(ageOps, h.paths, made.file, out, h.identity);
		expect(existsSync(out)).toBe(true);
	});

	it("verifyBackup with no identity reads the header only and does not load age-lib", async () => {
		const h = await ready();
		const [made] = await createBackups(ageOps, h.paths);
		const script = [
			`import { verifyBackup } from ${JSON.stringify(join(import.meta.dir, "../../src/dgdb/backup.ts"))};`,
			`await verifyBackup({}, ${JSON.stringify(made.file)});`,
			`console.log(Object.keys(require.cache).some((path) => /age-lib|age-encryption/.test(path)));`,
		].join("\n");
		const child = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env, PATH: "" }, stdout: "pipe", stderr: "pipe" });
		expect([child.exitCode, child.stdout.toString().trim(), child.stderr.toString()]).toEqual([0, "false", ""]);
	});
});
