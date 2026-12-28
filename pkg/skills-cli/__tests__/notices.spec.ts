import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { relocatedBundleCommand } from "./bundle-build";
import { scratchFixtures } from "./git-repo-fixtures";

setDefaultTimeout(60_000);

const CLI_TS = join(import.meta.dir, "..", "src", "index.ts");
const NOTICES = join(import.meta.dir, "..", "..", "..", "THIRD_PARTY_NOTICES.md");
const fixtures = scratchFixtures();
afterEach(() => fixtures.cleanup());

function run(entry: string[], cwd: string, home: string) {
	const proc = Bun.spawnSync([...entry, "notices"], {
		cwd,
		stdin: "ignore",
		env: { ...process.env, HOME: home, DG_HOME: join(home, "dg-home"), NO_COLOR: "1" },
	});
	return { code: proc.exitCode, out: Buffer.from(proc.stdout), err: proc.stderr.toString() };
}

describe("dg notices", () => {
	test("prints THIRD_PARTY_NOTICES.md byte for byte and exits 0", () => {
		const home = fixtures.tmp("dg-notices-home-");
		const result = run([process.execPath, "run", CLI_TS], home, home);

		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(result.out.equals(readFileSync(NOTICES))).toBe(true);
	});

	test("prints the same bytes from a built bundle that runs outside the repository", () => {
		const home = fixtures.tmp("dg-notices-home-");
		const external = fixtures.tmp("dg-notices-cwd-");
		const entry = relocatedBundleCommand(fixtures.tmp("dg-notices-bundle-"), "dg-skills");
		const result = run(entry, external, home);

		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(result.out.equals(readFileSync(NOTICES))).toBe(true);
	});
});
