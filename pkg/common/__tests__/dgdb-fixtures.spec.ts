import { afterEach, describe, expect, it } from "bun:test";
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findRealAge } from "../../dg-daemon/__tests__/dgdb/real-age-bin";
import { makeTempDir, removeTempDirs } from "./utils/temp-dirs";

afterEach(removeTempDirs);

const ROOT = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(ROOT, "scripts", "dgdb-fixtures.ts");
const FIXTURE_DIR = join(ROOT, "pkg", "common", "fixtures", "dgdb");
const FIXTURE = join(FIXTURE_DIR, "core.json");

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

	describe("age.json", () => {
		const copyWith = (change: (text: string) => string): string => {
			const dir = makeTempDir("dgdb-fixtures-age-");
			cpSync(FIXTURE_DIR, dir, { recursive: true });
			writeFileSync(join(dir, "age.json"), change(readFileSync(join(dir, "age.json"), "utf8")));
			return dir;
		};

		it("accepts an unchanged copy of the fixture folder", () => {
			const dir = copyWith((text) => text);
			expect(run("--check", "--dir", dir).code).toBe(0);
		}, 60_000);

		it("exits 1 when one byte of a vector changes", () => {
			const dir = copyWith((text) => {
				const fixture = JSON.parse(text);
				const vector = fixture.vectors.find((candidate: { name: string }) => candidate.name === "age-one");
				const middle = Math.floor(vector.fileHex.length / 2);
				vector.fileHex = vector.fileHex.slice(0, middle) + (vector.fileHex[middle] === "0" ? "1" : "0") + vector.fileHex.slice(middle + 1);
				return JSON.stringify(fixture, null, "\t") + "\n";
			});

			const result = run("--check", "--dir", dir);

			expect(result.code).toBe(1);
			expect(result.stderr).toContain("age.json");
		}, 60_000);

		it("exits 1 when a negative vector changes and still gives its expected error", () => {
			const dir = copyWith((text) => {
				const fixture = JSON.parse(text);
				const vector = fixture.vectors.find((candidate: { name: string }) => candidate.name === "not-age");
				vector.fileHex = "01" + vector.fileHex.slice(2);
				return JSON.stringify(fixture, null, "\t") + "\n";
			});

			const result = run("--check", "--dir", dir);

			expect(result.code).toBe(1);
			expect(result.stderr).toContain("age.json");
		}, 60_000);

		it("exits 1 when a test seed or the test key changes", () => {
			const { testOnlySeeds, testOnlyKeyHex } = JSON.parse(readFileSync(join(FIXTURE_DIR, "age.json"), "utf8"));
			for (const value of [testOnlySeeds.b, testOnlyKeyHex]) {
				const dir = copyWith((text) => text.replace(`"${value}"`, `"${"44".repeat(32)}"`));

				const result = run("--check", "--dir", dir);

				expect(result.code).toBe(1);
				expect(result.stderr).toContain("age.json");
			}
		}, 60_000);

		it("exits 1 when age.json is empty or missing", () => {
			const dir = copyWith(() => "");
			const empty = run("--check", "--dir", dir);
			rmSync(join(dir, "age.json"));
			const missing = run("--check", "--dir", dir);

			for (const result of [empty, missing]) {
				expect(result.code).toBe(1);
				expect(result.stderr).toContain("age.json");
			}
		}, 60_000);

		it("writes the committed vectors into an empty folder", () => {
			const dir = makeTempDir("dgdb-fixtures-new-");

			expect(run("--dir", dir).code).toBe(0);

			expect(readFileSync(join(dir, "age.json"), "utf8")).toBe(readFileSync(join(FIXTURE_DIR, "age.json"), "utf8"));
		}, 60_000);

		it("exits 1 when a text of AGE_TEXT differs from age.json", () => {
			const dir = copyWith((text) => text.replace("the age data is not valid", "the age data is bad"));

			const result = run("--check", "--dir", dir);

			expect(result.code).toBe(1);
			expect(result.stderr).toContain("age.json");
		}, 60_000);

		it("holds no text that starts with AGE-SECRET-KEY- in any fixture", () => {
			for (const name of readdirSync(FIXTURE_DIR)) expect(readFileSync(join(FIXTURE_DIR, name), "utf8")).not.toContain("AGE-SECRET-KEY-");
		});

		const real = findRealAge();
		(real ? it : it.skip)("writes vectors again with --renew-age and finds them current", () => {
			const dir = makeTempDir("dgdb-fixtures-renew-");
			cpSync(FIXTURE_DIR, dir, { recursive: true });
			const before = readFileSync(join(dir, "age.json"), "utf8");

			expect(run("--renew-age", "--dir", dir).code).toBe(0);

			const renewed = readFileSync(join(dir, "age.json"), "utf8");
			expect(renewed).not.toBe(before);
			expect(JSON.parse(renewed).vectors[0].writer).toBe(`age-${real?.version}`);
			expect(run("--check", "--dir", dir).code).toBe(0);
		}, 120_000);
	});
});
