import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DgPaths } from "@dg/common/node";
import { freshTempDir } from "../utils/daemon-harness";
import { homeTracker, pathsOf, runCli, seedJobs } from "./job-cli-helpers";
import type { RunResult } from "./job-cli-helpers";
import type { RepoFile } from "./job-source-kit";

const REAL_GIT = Bun.which("git");

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

function writeTool(file: string, body: string): string {
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
	return file;
}

export type BuildCall = { argv: string[]; cwd: string };

export type AwsAnswer = { code: number; stdout: string; stderr: string };

/** One DG_HOME for the job verbs run as a child process; PATH holds only the tools folder of the box. */
export type CliBox = {
	dgHome: string;
	paths: DgPaths;
	binDir: string;
	home: string;
	bun: string;
	/** A build or job script that records "$0" and the real cwd of each run. */
	recorder: RepoFile;
	which(name: string): string | null;
	removeBun(): void;
	gitCalls(): string[];
	builds(): BuildCall[];
	awsCalls(): string[][];
	/** Writes a fake aws on PATH that answers by the value of --secret-id. */
	fakeAws(answers: Record<string, AwsAnswer>): void;
	run(args: string[], env?: Record<string, string>): Promise<RunResult>;
};

export function cliSandbox(toolNames: string[] = ["tool", "sh"]) {
	const homes = homeTracker();
	return {
		create(jobs: Record<string, unknown> = {}): CliBox {
			if (REAL_GIT === null) throw new Error("git is not installed");
			const dgHome = homes.fresh();
			seedJobs(dgHome, jobs);
			const binDir = freshTempDir("job-tools");
			const logs = freshTempDir("job-calls");
			const home = freshTempDir("job-home");
			const gitLog = join(logs, "git.log");
			const buildLog = join(logs, "build.log");
			const awsLog = join(logs, "aws.log");
			for (const name of toolNames) writeTool(join(binDir, name), "exit 0");
			const bun = writeTool(join(binDir, "bun"), "exit 0");
			writeTool(
				join(binDir, "git"),
				[
					`printf '%s\\n' "$*" >> ${quote(gitLog)}`,
					"export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1",
					`exec ${quote(REAL_GIT)} "$@"`,
				].join("\n"),
			);
			const lines = (file: string): string[] =>
				existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0) : [];
			return {
				dgHome,
				paths: pathsOf(dgHome),
				binDir,
				home,
				bun,
				recorder: {
					content: `#!/bin/sh\nprintf '%s|%s\\n' "$0" "$(pwd -P)" >> ${quote(buildLog)}\n`,
					executable: true,
				},
				which: (name) => (existsSync(join(binDir, name)) ? join(binDir, name) : null),
				removeBun: () => rmSync(bun, { force: true }),
				gitCalls: () => lines(gitLog),
				builds: () =>
					lines(buildLog).map((line) => {
						const [program, cwd] = line.split("|");
						return { argv: [program], cwd };
					}),
				awsCalls: () => lines(awsLog).map((line) => line.split(" ")),
				fakeAws: (answers) =>
					writeTool(
						join(binDir, "aws"),
						[
							`printf '%s\\n' "$*" >> ${quote(awsLog)}`,
							'id=""; prev=""; for a in "$@"; do [ "$prev" = "--secret-id" ] && id="$a"; prev="$a"; done',
							'case "$id" in',
							...Object.entries(answers).map(
								([id, { code, stdout, stderr }]) =>
									`  ${quote(id)}) printf '%s' ${quote(stdout)}; printf '%s' ${quote(stderr)} >&2; exit ${code} ;;`,
							),
							'  *) echo "unexpected secret $id" >&2; exit 254 ;;',
							"esac",
						].join("\n"),
					),
				run: (args, env = {}) =>
					runCli(dgHome, ["job", ...args], { env: { PATH: binDir, HOME: home, ...env } }),
			};
		},
		cleanup: () => homes.cleanup(),
	};
}

export const readConfig = (box: { paths: DgPaths }): { jobs: Record<string, Record<string, unknown>> } =>
	JSON.parse(readFileSync(box.paths.daemonConfigPath, "utf8"));

export const readRegistry = (box: { paths: DgPaths }): Record<string, Record<string, unknown>> => {
	try {
		return JSON.parse(readFileSync(box.paths.jobSourcesPath, "utf8"));
	} catch {
		return {};
	}
};
