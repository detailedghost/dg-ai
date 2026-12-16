import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "./utils/temp-dirs";

afterEach(removeTempDirs);

const ROOT = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(ROOT, "scripts", "dgdb-fixtures.ts");
const FIXTURE = join(ROOT, "pkg", "common", "fixtures", "dgdb", "core.json");

function run(...args: string[]) {
	const result = Bun.spawnSync(["bun", SCRIPT, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
	return { code: result.exitCode, stderr: result.stderr.toString() };
}

describe("scripts/dgdb-fixtures.ts", () => {
	it("finds the committed dg.db fixture current", () => {
		expect(run("--check").code).toBe(0);
	});

	it("exits 1 when the schema text moves and the fixture does not", () => {
		const dir = makeTempDir("dgdb-fixtures-");
		const moved = readFileSync(FIXTURE, "utf8").replace("schema_migrations", "schema_migrations_x");
		writeFileSync(join(dir, "core.json"), moved);

		const result = run("--check", "--dir", dir);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("core.json");
	});

	it("records the pragmas and the forward-only case the C# reader checks", () => {
		const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
		expect(fixture.pragmas).toEqual({ journal_mode: "wal", busy_timeout: 5000, synchronous: 1, foreign_keys: 1 });
		expect(fixture.forwardOnly[0]).toEqual({
			domain: "cred",
			recorded: 2,
			supported: 1,
			message: 'dg.db domain "cred" is at version 2, newer than this build supports (1); upgrade dg',
		});
		expect(fixture.master.map((row: { name: string }) => row.name)).toEqual(["schema_migrations", "core_meta"]);
	});
});
