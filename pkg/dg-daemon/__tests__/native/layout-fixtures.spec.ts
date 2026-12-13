import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moveEntries, placeOf, sourcesOf, destOf } from "@dg/common/node/layout";
import { resolveDgPaths } from "@dg/common/node";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { layoutArea, layoutFixtureFiles } from "../../../../scripts/daemon-layout-fixtures";

type FixtureEntry = { name: string; sources: string[]; target: string };
type FixtureCase = { mode: string; env: Record<string, string>; legacyHome: string; entries: FixtureEntry[] };
type LayoutFixture = { root: string; cases: FixtureCase[] };

const CHECK_TIMEOUT_MS = 900_000;
const FIXTURE_FILE = "layout/entries.json";
const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");

const load = (): LayoutFixture => JSON.parse(readFileSync(join(DAEMON_FIXTURE_DIR, FIXTURE_FILE), "utf8")) as LayoutFixture;

let copy: string;

beforeEach(() => {
	copy = mkdtempSync(join(tmpdir(), "dg-layout-fixture-"));
	cpSync(DAEMON_FIXTURE_DIR, copy, { recursive: true });
});

afterEach(() => {
	rmSync(copy, { recursive: true, force: true });
});

async function check(dir: string): Promise<{ code: number; stderr: string; stdout: string }> {
	const child = Bun.spawn([process.execPath, SCRIPT, "--check", "--dir", dir], { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { code, stderr, stdout };
}

describe("the layout fixture area", () => {
	it("owns the layout directory and writes entries.json into it", async () => {
		expect(layoutArea.name).toBe("layout");
		expect(layoutArea.dirs).toEqual(["layout"]);
		expect(Object.keys(await layoutArea.files())).toEqual([FIXTURE_FILE]);
	});

	it("matches the file on disk", async () => {
		const generated = (await layoutArea.files())[FIXTURE_FILE];

		expect(readFileSync(join(DAEMON_FIXTURE_DIR, FIXTURE_FILE), "utf8")).toBe(generated as string);
	});

	it("holds a row for every move entry of layout.ts with DG_HOME set and with DG_HOME unset", () => {
		const fixture = load();

		expect(fixture.cases.map((entry) => entry.mode)).toEqual(["dg-home-set", "dg-home-unset"]);
		for (const entry of fixture.cases) {
			expect(entry.entries.map((row) => row.name)).toEqual(moveEntries.map((move) => move.name));
		}
		expect(fixture.cases[0]?.env.DG_HOME).toBeDefined();
		expect(fixture.cases[1]?.env.DG_HOME).toBeUndefined();
	});

	it("derives each row from sourcesOf, destOf and placeOf of the sample paths", () => {
		for (const fixtureCase of load().cases) {
			const paths = resolveDgPaths({ env: fixtureCase.env, platform: "linux", homeDir: fixtureCase.env.HOME });
			for (const [index, entry] of moveEntries.entries()) {
				const row = fixtureCase.entries[index] as FixtureEntry;
				expect(row.sources).toEqual(sourcesOf(entry, paths.legacyHome));
				expect(row.target).toBe(placeOf(entry, destOf(entry, paths, {})));
			}
		}
	});
});

describe("bun scripts/daemon-fixtures.ts --check for the layout area", () => {
	it("exits 0 on the fixtures as they are", async () => {
		const result = await check(copy);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("daemon fixtures up to date");
	}, CHECK_TIMEOUT_MS);

	it("exits 1 when the fixture no longer matches the move entries of layout.ts", async () => {
		const file = join(copy, FIXTURE_FILE);
		const fixture = JSON.parse(readFileSync(file, "utf8")) as LayoutFixture;
		(fixture.cases[0] as FixtureCase).entries[0] = {
			...(fixture.cases[0] as FixtureCase).entries[0],
			sources: ["/fixture/dg/renamed-legacy-folder"],
		} as FixtureEntry;
		writeFileSync(file, `${JSON.stringify(fixture, null, "\t")}\n`);

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("stale fixtures");
		expect(result.stderr).toContain("entries.json");
	}, CHECK_TIMEOUT_MS);

	it("exits 1 when the layout directory is missing, so the area is registered", async () => {
		rmSync(join(copy, "layout"), { recursive: true, force: true });

		const result = await check(copy);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("layout");
	}, CHECK_TIMEOUT_MS);

	it("produces other output for a move entry list that lost an entry", async () => {
		const shorter = moveEntries.slice(1);

		const changed = await layoutFixtureFiles(shorter);

		expect(changed[FIXTURE_FILE]).not.toBe((await layoutFixtureFiles())[FIXTURE_FILE]);
	});
});
