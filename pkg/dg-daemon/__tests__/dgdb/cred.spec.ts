import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { DgDbForwardOnlyError, domainVersion, migrateDomain, openDgDb, putMeta } from "../../src/dgdb/db";
import { CRED_DOMAIN, CRED_SCHEMA_SQL, CRED_STEPS, credLive, credLiveAt } from "../../src/dgdb/domains/cred";

afterEach(removeTempDirs);

const sqlFile = join(import.meta.dir, "../../../common/data/dg-db-cred-v1.sql");
const home = (): string => join(makeTempDir("dg-cred-"), "dg.db");

describe("cred domain", () => {
	it("holds CRED_SCHEMA_SQL equal to dg-db-cred-v1.sql without its comment line", () => {
		const file = readFileSync(sqlFile, "utf8")
			.split("\n")
			.filter((line) => !line.startsWith("--"))
			.join("\n");
		expect(CRED_SCHEMA_SQL.trim()).toBe(file.trim());
	});

	it("creates the two tables at version 1 and no crypto_meta", () => {
		const db = openDgDb(home());
		migrateDomain(db, CRED_DOMAIN, CRED_STEPS);
		const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
		expect(names).toEqual(["core_meta", "cred_credentials", "cred_grants", "schema_migrations"]);
		expect(domainVersion(db, CRED_DOMAIN)).toBe(1);
		db.close();
	});

	it("throws DgDbForwardOnlyError for a cred domain at version 2", () => {
		const db = openDgDb(home());
		db.query("INSERT INTO schema_migrations (domain, version, updated_at) VALUES ('cred', 2, 0)").run();
		expect(() => migrateDomain(db, CRED_DOMAIN, CRED_STEPS)).toThrow(DgDbForwardOnlyError);
		db.close();
	});
});

describe("credLive", () => {
	it("is true only for the integer 1", () => {
		const db = openDgDb(home());
		expect(credLive(db)).toBe(false);
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1)").run();
		expect(credLive(db)).toBe(true);
		db.close();
	});

	it.each([["1"], [0], [2], ["true"], [1.0000001]])("is false for the stored value %p", (value) => {
		const db = openDgDb(home());
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', ?)").run(value);
		expect(credLive(db)).toBe(false);
		db.close();
	});

	it("is false for the real number 1.0", () => {
		const db = openDgDb(home());
		db.run("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1.0)");
		expect(db.query("SELECT typeof(value) AS type FROM core_meta WHERE key = 'cred_live'").get()).toEqual({ type: "real" });
		expect(credLive(db)).toBe(false);
		db.close();
	});

	it("is false for a blob", () => {
		const db = openDgDb(home());
		putMeta(db, "cred_live", new Uint8Array([1]));
		expect(credLive(db)).toBe(false);
		db.close();
	});
});

describe("credLiveAt", () => {
	it("is false and creates nothing when dg.db does not exist", () => {
		const path = home();
		expect(credLiveAt(path)).toBe(false);
		expect(existsSync(path)).toBe(false);
	});

	it("is false for an empty file and for a file with no core_meta", () => {
		const path = home();
		writeFileSync(path, "");
		expect(credLiveAt(path)).toBe(false);
		const other = new Database(path);
		other.run("CREATE TABLE unrelated (a INTEGER)");
		other.close();
		expect(credLiveAt(path)).toBe(false);
	});

	it("is true for a live file and does not write to it", () => {
		const path = home();
		const db = openDgDb(path);
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1)").run();
		db.run("PRAGMA wal_checkpoint(TRUNCATE)");
		db.close();
		const before = readFileSync(path);
		expect(credLiveAt(path)).toBe(true);
		expect(readFileSync(path).equals(before)).toBe(true);
	});
});
