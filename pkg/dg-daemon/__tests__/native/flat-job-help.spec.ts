import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";

const HELP_DIR = join(DAEMON_FIXTURE_DIR, "help");
const DG_ENTRY = join(import.meta.dir, "..", "..", "..", "dg", "src", "index.ts");

type Case = { argv: string[]; stdoutColumns?: number | null; stdout: string; exit: number };

const fixture = (argv: string[]): Case | undefined => {
	if (!existsSync(HELP_DIR)) return undefined;
	return readdirSync(HELP_DIR)
		.filter((name) => name.endsWith(".json") && name !== "manifest.json" && name !== "parse.json")
		.flatMap((file) => (JSON.parse(readFileSync(join(HELP_DIR, file), "utf8")) as { cases: Case[] }).cases)
		.find((item) => JSON.stringify(item.argv) === JSON.stringify(argv) && typeof item.stdoutColumns !== "number");
};

describe("the Bun dg front", () => {
	it.each([["job"], ["autostart"]])("prints for dg %s --help the bytes of the matching daemon --help fixture", async (word) => {
		const expected = fixture([word, "--help"]);
		expect(expected).toBeDefined();
		const home = mkdtempSync(join(tmpdir(), "dg-flat-help-"));
		try {
			const proc = Bun.spawn([process.execPath, DG_ENTRY, word as string, "--help"], {
				env: { PATH: process.env.PATH ?? "", HOME: home, DG_HOME: join(home, "dg"), DG_PATH_FENCE: home },
				stdout: "pipe",
				stderr: "pipe",
			});
			const [stdout, exit] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);

			expect(stdout).toBe(expected?.stdout as string);
			expect(exit).toBe(expected?.exit as number);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	}, 60_000);
});
