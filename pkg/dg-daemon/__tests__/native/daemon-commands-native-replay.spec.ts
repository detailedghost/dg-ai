import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "bun:test";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { nativeTestBin } from "../utils/daemon-harness";

const COMMANDS_DIR = join(DAEMON_FIXTURE_DIR, "commands");
const ENTRY = join(import.meta.dir, "..", "..", "src", "index.ts");
const home = mkdtempSync(join(tmpdir(), "dg-commands-replay-"));

type Case = {
	name: string;
	argv: string[];
	platform?: string;
	env?: Record<string, string>;
	home?: unknown;
	daemon?: unknown;
	seams?: unknown;
	expect: { stdout: string; stderr: string; exit: number };
};

const plain = (): Case[] => {
	if (!existsSync(COMMANDS_DIR)) return [];
	return readdirSync(COMMANDS_DIR)
		.filter((name) => name.endsWith(".json"))
		.flatMap((file) => (JSON.parse(readFileSync(join(COMMANDS_DIR, file), "utf8")) as { cases: Case[] }).cases)
		.filter((item) => item.home === undefined && item.daemon === undefined && item.seams === undefined && item.env === undefined && (item.platform ?? "linux") === "linux");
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
			DG_BUILD_VERSION: "9.9.9-fixture",
			...(nativeTestBin() === undefined ? {} : { DG_DAEMON_NATIVE: "1" }),
		},
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { stdout, stderr, exit };
}

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("replaying the home-independent command fixtures against the daemon entry of DG_DAEMON_TEST_BIN", () => {
	it("has the completion rows", () => {
		const names = plain().map((item) => item.name);

		for (const shell of ["bash", "zsh", "fish"]) expect(names).toContain(`completion-${shell}`);
	});

	it.each(plain().map((item) => item.name))("gives the recorded stdout, stderr and exit code for %s", async (name) => {
		const item = plain().find((candidate) => candidate.name === name) as Case;

		const got = await run(item.argv);

		expect(got).toEqual(item.expect);
	}, 60_000);
});
