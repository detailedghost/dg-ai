import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURRENT_SCHEMA_VERSION, SCHEMA_STEPS } from "../src/node/daemon-schema";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(ROOT, "scripts", "daemon-schema-snapshot.ts");
const SCHEMA_SOURCE = join(ROOT, "pkg", "common", "src", "node", "daemon-schema.ts");
const SNAPSHOT = join(ROOT, "pkg", "common", "data", `daemon-schema-v${CURRENT_SCHEMA_VERSION}.sql`);
const SNAPSHOT_VERSION = /^PRAGMA user_version = (\d+);$/m;

const dirs: string[] = [];
const scratch = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "dg-schema-snapshot-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]): { status: number; stdout: string; stderr: string } {
	const result = Bun.spawnSync([process.execPath, SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
	return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

type MasterRow = { type: string; name: string; tbl_name: string; sql: string };

function masterRows(db: Database): MasterRow[] {
	return db
		.query(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name <> 'sqlite_sequence' ORDER BY type, name",
		)
		.all() as MasterRow[];
}

function userVersion(db: Database): number {
	return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function viaSchemaSteps(): Database {
	const db = new Database(":memory:", { strict: true });
	for (const step of SCHEMA_STEPS) {
		step.run(db);
		db.run(`PRAGMA user_version = ${step.version}`);
	}
	return db;
}

describe("daemon schema snapshot", () => {
	test("is committed under the file name of the current schema version", () => {
		expect(existsSync(SNAPSHOT)).toBe(true);
	});

	test("carries the user_version that CURRENT_SCHEMA_VERSION names, so a schema bump changes both runtimes in one change", () => {
		const text = readFileSync(SNAPSHOT, "utf8");
		const declared = Number(SNAPSHOT_VERSION.exec(text)?.[1]);

		expect(declared).toBe(CURRENT_SCHEMA_VERSION);
		expect(CURRENT_SCHEMA_VERSION).toBe(16);
	});

	test("builds a database with the same sqlite_master rows and user_version as the migration steps", () => {
		const fromSnapshot = new Database(":memory:", { strict: true });
		fromSnapshot.exec(readFileSync(SNAPSHOT, "utf8"));
		const fromSteps = viaSchemaSteps();

		expect(userVersion(fromSnapshot)).toBe(userVersion(fromSteps));
		expect(masterRows(fromSnapshot)).toEqual(masterRows(fromSteps));
		fromSnapshot.close();
		fromSteps.close();
	});

	test("is generated from sqlite_master of a database that SCHEMA_STEPS made, not from the step source text", () => {
		const text = readFileSync(SNAPSHOT, "utf8");

		expect(text).not.toContain("createV1Tables");
		for (const row of masterRows(viaSchemaSteps())) expect(text).toContain(row.sql);
	});

	test("--check exits 0 when the snapshot matches the schema", () => {
		const result = run("--check");

		expect(result.status).toBe(0);
	});

	test("--check exits 1 when daemon-schema.ts changes and the snapshot does not", () => {
		const changed = join(scratch(), "daemon-schema.ts");
		writeFileSync(
			changed,
			readFileSync(SCHEMA_SOURCE, "utf8").replace('addColumn(db, "sessions", "friendly_name", "TEXT")', 'addColumn(db, "sessions", "friendly_nickname", "TEXT")'),
		);

		const result = run("--check", "--schema", changed);

		expect(result.status).toBe(1);
		expect(result.stderr).toContain("daemon-schema-v16.sql");
	});

	test("--check exits 1 when the snapshot is edited by hand", () => {
		const edited = join(scratch(), "daemon-schema-v16.sql");
		writeFileSync(edited, `${readFileSync(SNAPSHOT, "utf8")}-- hand edit\n`);

		const result = run("--check", "--snapshot", edited);

		expect(result.status).toBe(1);
	});

	test("without --check writes the snapshot bytes that are committed", () => {
		const target = join(scratch(), "daemon-schema-v16.sql");

		const result = run("--snapshot", target);

		expect(result.status).toBe(0);
		expect(readFileSync(target, "utf8")).toBe(readFileSync(SNAPSHOT, "utf8"));
	});
});
