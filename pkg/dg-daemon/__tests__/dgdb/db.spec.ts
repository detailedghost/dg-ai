import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import {
	CORE_SCHEMA_SQL,
	CORE_VERSION,
	DgDbForwardOnlyError,
	dgDbPath,
	domainVersion,
	getMeta,
	migrateDomain,
	openDgDb,
	putMeta,
	putMetaIfAbsent,
} from "../../src/dgdb";

afterEach(removeTempDirs);
const tempPath = (): string => join(makeTempDir("dg-db-"), "state", "dg.db");

describe("the core schema file", () => {
	it("is the same text as the constant the code runs", () => {
		const file = readFileSync(join(import.meta.dir, "../../../common/data/dg-db-schema-v1.sql"), "utf8");
		const body = file
			.split("\n")
			.filter((line) => !line.startsWith("--"))
			.join("\n")
			.trim();
		expect(body).toBe(CORE_SCHEMA_SQL);
	});
});

describe("openDgDb", () => {
	it("puts dg.db in the state folder", () => {
		expect(dgDbPath({ stateDir: "/s" })).toBe("/s/dg.db");
	});

	it("agrees with the shared path resolver", () => {
		const paths = resolveDgPaths({ platform: "linux", homeDir: "/h", env: { DG_HOME: "/t" } });
		expect(paths.dgDbPath).toBe("/t/state/dg.db");
		expect(dgDbPath(paths)).toBe(paths.dgDbPath);
	});

	it("creates a 0600 file in a 0700 folder with WAL and busy_timeout 5000", () => {
		const path = tempPath();
		const db = openDgDb(path);
		try {
			expect(statSync(path).mode & 0o777).toBe(0o600);
			expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
			expect((db.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
			expect((db.query("PRAGMA busy_timeout").get() as { timeout: number }).timeout).toBe(5000);
			expect(domainVersion(db, "core")).toBe(CORE_VERSION);
		} finally {
			db.close();
		}
	});

	it("opens twice without error and keeps the first recorded time", () => {
		const path = tempPath();
		openDgDb(path, () => 100).close();
		const db = openDgDb(path, () => 200);
		try {
			expect(db.query("SELECT updated_at FROM schema_migrations WHERE domain = 'core'").get()).toEqual({ updated_at: 100 });
		} finally {
			db.close();
		}
	});

	it("refuses a core version from a newer build and leaves the row alone", () => {
		const path = tempPath();
		const db = openDgDb(path);
		db.run("UPDATE schema_migrations SET version = 2 WHERE domain = 'core'");
		db.close();
		expect(() => openDgDb(path)).toThrow(DgDbForwardOnlyError);
	});

	it("lets two connections write at once inside the busy timeout", () => {
		const path = tempPath();
		const a = openDgDb(path);
		const b = openDgDb(path);
		try {
			putMeta(a, "k1", "1");
			putMeta(b, "k2", "2");
			expect(getMeta(a, "k2")).toBe("2");
		} finally {
			a.close();
			b.close();
		}
	});
});

describe("migrateDomain", () => {
	const steps = [
		{ version: 1, run: (db: import("bun:sqlite").Database) => db.run("CREATE TABLE t_a (id INTEGER PRIMARY KEY) STRICT") },
		{ version: 2, run: (db: import("bun:sqlite").Database) => db.run("ALTER TABLE t_a ADD COLUMN note TEXT") },
	];

	it("applies steps once, in order, and records the version", () => {
		const db = openDgDb(tempPath());
		try {
			migrateDomain(db, "stat", steps, () => 7);
			migrateDomain(db, "stat", steps, () => 8);
			expect(domainVersion(db, "stat")).toBe(2);
			expect(db.query("SELECT updated_at FROM schema_migrations WHERE domain = 'stat'").get()).toEqual({ updated_at: 7 });
		} finally {
			db.close();
		}
	});

	it("rolls a failing step back whole and keeps the earlier version", () => {
		const db = openDgDb(tempPath());
		try {
			const bad = [steps[0], { version: 2, run: (d: import("bun:sqlite").Database) => (d.run("CREATE TABLE t_b (x TEXT) STRICT"), d.run("boom")) }];
			expect(() => migrateDomain(db, "stat", bad)).toThrow();
			expect(domainVersion(db, "stat")).toBe(1);
			expect(db.query("SELECT 1 FROM sqlite_master WHERE name = 't_b'").get()).toBeNull();
		} finally {
			db.close();
		}
	});

	it("refuses a domain newer than the build and changes nothing", () => {
		const db = openDgDb(tempPath());
		try {
			migrateDomain(db, "stat", steps);
			expect(() => migrateDomain(db, "stat", [steps[0]])).toThrow(DgDbForwardOnlyError);
			expect(domainVersion(db, "stat")).toBe(2);
		} finally {
			db.close();
		}
	});

	it("rejects bad domain names and unordered versions", () => {
		const db = openDgDb(tempPath());
		try {
			expect(() => migrateDomain(db, "core", steps)).toThrow("invalid domain");
			expect(() => migrateDomain(db, "Bad-Name", steps)).toThrow("invalid domain");
			expect(() => migrateDomain(db, "stat", [steps[1], steps[0]])).toThrow("rising");
			expect(() => migrateDomain(db, "stat", [{ version: 0, run: () => {} }])).toThrow("rising");
			expect(() => migrateDomain(db, "stat", [{ version: 1.5, run: () => {} }])).toThrow("rising");
		} finally {
			db.close();
		}
	});
});

describe("core_meta", () => {
	it("stores text and bytes, and putMetaIfAbsent keeps the first value", () => {
		const db = openDgDb(tempPath());
		try {
			putMeta(db, "t", "text");
			putMeta(db, "b", new Uint8Array([1, 2, 3]));
			expect(getMeta(db, "t")).toBe("text");
			expect(Array.from(getMeta(db, "b") as Uint8Array)).toEqual([1, 2, 3]);
			expect(getMeta(db, "none")).toBeNull();
			expect(putMetaIfAbsent(db, "t", "other")).toBe(false);
			expect(putMetaIfAbsent(db, "new", "x")).toBe(true);
			expect(getMeta(db, "t")).toBe("text");
		} finally {
			db.close();
		}
	});
});
