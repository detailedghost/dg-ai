import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "bun:test";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { nativeTestBin } from "../utils/daemon-harness";

const HELP_DIR = join(DAEMON_FIXTURE_DIR, "help");
const ENTRY = join(import.meta.dir, "..", "..", "src", "index.ts");
const VERSION = "9.9.9-fixture";
const home = mkdtempSync(join(tmpdir(), "dg-help-replay-"));

type Case = { name: string; argv: string[]; stdoutColumns?: number | null; stderrColumns?: number | null; stdout: string; stderr: string; exit: number };

const defaultWidthCases = (): Case[] => {
	if (!existsSync(HELP_DIR)) return [];
	return readdirSync(HELP_DIR)
		.filter((name) => name.endsWith(".json") && name !== "manifest.json" && name !== "parse.json")
		.flatMap((file) => (JSON.parse(readFileSync(join(HELP_DIR, file), "utf8")) as { cases: Case[] }).cases)
		.filter((item) => typeof item.stdoutColumns !== "number" && typeof item.stderrColumns !== "number");
};

function command(argv: string[]): string[] {
	const bin = nativeTestBin();
	if (bin === undefined) return [process.execPath, ENTRY, ...argv];
	const log = process.env.DG_DAEMON_TEST_BIN_LOG;
	if (log !== undefined && log !== "") appendFileSync(log, `${argv.join(" ")}\n`);
	return [bin, "daemon", ...argv];
}

async function run(argv: string[]): Promise<{ stdout: string; stderr: string; exit: number }> {
	const proc = Bun.spawn(command(argv), {
		env: {
			PATH: process.env.PATH ?? "",
			HOME: home,
			DG_HOME: join(home, "dg"),
			DG_PATH_FENCE: home,
			DG_BUILD_VERSION: VERSION,
			...(nativeTestBin() === undefined ? {} : { DG_DAEMON_NATIVE: "1" }),
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { stdout, stderr, exit };
}

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("replaying the default-width help fixtures against the daemon entry of DG_DAEMON_TEST_BIN", () => {
	it("has at least one case", () => {
		expect(defaultWidthCases().length).toBeGreaterThan(0);
	});

	it.each(defaultWidthCases().map((item) => item.name))("gives the recorded stdout, stderr and exit code for %s", async (name) => {
		const item = defaultWidthCases().find((candidate) => candidate.name === name) as Case;

		const got = await run(item.argv);

		expect(got).toEqual({ stdout: item.stdout, stderr: item.stderr, exit: item.exit });
	}, 60_000);
});
