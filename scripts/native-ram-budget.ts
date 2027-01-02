#!/usr/bin/env bun
/** Peak RSS and p50 latency of the native dg front door per case, checked against native/budgets. */
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	closeSync,
	existsSync,
	fstatSync,
	fsyncSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkFallbacks, LOADED_DEFAULTS, measureLinkedListener, measureListener, measureLoadedListener } from "./native-listener-ram";
import { quantile } from "./ram-budget/judge";

type FrontCase = { name: string; args: string[]; expect: RegExp; stdin?: string };
type Measurement = { peakRssBytes?: number; p50Ms: number };
type Budget = Record<string, Partial<Measurement>>;

const ROOT = resolve(import.meta.dir, "..");
const LISTENER_RUNS = 15;
const LOADED_RUNS = 3;
const LINKED_RUNS = 3;
const PLACEHOLDER_OUTPUT = "dg";
const MARKER = "dg-measure";
const OWN_MARKER = "dg-measure-own";
export const EXACT_RSS_FLAG = "DG_MEASURE_EXACT_RSS";
const HELPER_SOURCE = `#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <sys/wait.h>
#include <sys/resource.h>
#ifdef __linux__
#include <sys/ptrace.h>
static long mapped_kb(pid_t pid, long *own) {
	char path[64], line[256];
	long kb = 0;
	snprintf(path, sizeof path, "/proc/%d/smaps_rollup", (int)pid);
	FILE *rollup = fopen(path, "r");
	while (rollup && fgets(line, sizeof line, rollup)) {
		sscanf(line, "Rss: %ld", &kb);
		sscanf(line, "Anonymous: %ld", own);
	}
	if (rollup) fclose(rollup);
	return kb;
}
#endif
int main(int argc, char **argv) {
	struct timespec start, end;
	struct rusage usage;
	int status, exact = getenv("${EXACT_RSS_FLAG}") != NULL;
	long at_exit = 0, own = 0;
	clock_gettime(CLOCK_MONOTONIC, &start);
	pid_t pid = fork();
	if (pid == 0) {
#ifdef __linux__
		if (exact) {
			if (ptrace(PTRACE_TRACEME, 0, 0, 0) != 0) _exit(126);
			raise(SIGSTOP);
		}
#endif
		execv(argv[1], argv + 1);
		_exit(127);
	}
#ifdef __linux__
	if (exact) {
		if (waitpid(pid, &status, 0) != pid || !WIFSTOPPED(status)) {
			fprintf(stderr, "the exact RSS needs ptrace, and this machine denies it\\n");
			return 1;
		}
		ptrace(PTRACE_SETOPTIONS, pid, 0, PTRACE_O_TRACEEXIT | PTRACE_O_TRACEEXEC);
		ptrace(PTRACE_CONT, pid, 0, 0);
		while (wait4(pid, &status, 0, &usage) == pid && WIFSTOPPED(status)) {
			int signal = WSTOPSIG(status);
			if (status >> 8 == (SIGTRAP | (PTRACE_EVENT_EXIT << 8))) at_exit = mapped_kb(pid, &own);
			ptrace(PTRACE_CONT, pid, 0, signal == SIGTRAP ? 0 : signal);
		}
		if (at_exit == 0) {
			fprintf(stderr, "no exact RSS for %s\\n", argv[1]);
			return 1;
		}
	} else
#endif
	wait4(pid, &status, 0, &usage);
	clock_gettime(CLOCK_MONOTONIC, &end);
	long long ns = (end.tv_sec - start.tv_sec) * 1000000000LL + (end.tv_nsec - start.tv_nsec);
	long peak = usage.ru_maxrss > at_exit ? usage.ru_maxrss : at_exit;
	if (own > 0) fprintf(stderr, "\\n${OWN_MARKER} %ld\\n", own);
	fprintf(stderr, "\\n${MARKER} %d %ld %lld\\n", WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status), peak, ns);
	return 0;
}
`;

const HOOK_PR_CREATE = JSON.stringify({
	hook_event_name: "PreToolUse",
	tool_name: "Bash",
	tool_input: { command: "gh pr create --fill" },
	cwd: ".",
});

export const CASES: FrontCase[] = [
	{ name: "version", args: ["--version"], expect: /\S/ },
	{ name: "completion", args: ["__complete", "stat", "ch"], expect: /\S/ },
	{ name: "hooks", args: ["hooks", "run", "pr-confirm"], expect: /"permissionDecision":"ask"/, stdin: HOOK_PR_CREATE },
];

export function defaultRid(platform = process.platform, arch = process.arch): string {
	const os = platform === "win32" ? "win" : platform === "darwin" ? "osx" : "linux";
	return `${os}-${arch === "arm64" ? "arm64" : "x64"}`;
}

export function median(values: number[]): number {
	return quantile([...values].sort((a, b) => a - b), 0.5);
}

export function overBudget(measured: Record<string, Measurement>, budget: Budget): string[] {
	const failures: string[] = [];
	for (const name of Object.keys(measured))
		if (!(name in budget)) failures.push(`${name}: measured but has no budget entry`);
	for (const [name, limits] of Object.entries(budget)) {
		const got = measured[name];
		if (!got) continue;
		for (const key of ["peakRssBytes", "p50Ms"] as const) {
			const limit = limits[key];
			const value = got[key];
			if (limit !== undefined && value !== undefined && value > limit)
				failures.push(`${name}/${key}: measured ${value} is over the budget ${limit}`);
		}
	}
	return failures;
}

/** The linked case binds a LAN address, so it never runs on the machine of a person. */
export function runsLinkedCase(env: Record<string, string | undefined>): boolean {
	return env.CI === "true";
}

export function fencedEnv(root: string): Record<string, string> {
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const keep = ["PATH", "LANG", "TERM", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"];
	const base = Object.fromEntries(
		keep.flatMap((name) => (process.env[name] ? [[name, process.env[name] as string]] : [])),
	);
	return {
		...base,
		HOME: home,
		USERPROFILE: home,
		DG_HOME: join(root, "dg"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		AI_SCRATCH_DIR: join(root, "scratch"),
		AI_STATE_DIR: join(root, "state"),
		DG_PATH_FENCE: root,
		DG_KEY_SOURCE: "file",
		DG_DB_MIGRATE: "0",
		DG_FRONT: "1",
		NO_COLOR: "1",
	};
}

const RSS_UNIT_BYTES = process.platform === "darwin" ? 1 : 1024;

export function buildHelper(dir: string): string | undefined {
	if (process.platform === "win32") return undefined;
	const source = join(dir, "measure.c");
	const helper = join(dir, "measure");
	writeFileSync(source, HELPER_SOURCE);
	const built = spawnSync("cc", ["-O1", "-o", helper, source], { encoding: "utf8" });
	if (built.status !== 0) throw new Error(`cc could not build the RSS helper: ${built.stderr || built.error}`);
	return helper;
}

const COPY_BLOCK_BYTES = 4096;
const SQLITE_LIBRARY_PREFIX = "libe_sqlite3";

function copyInPageWrites(from: string, to: string): void {
	const source = openSync(from, "r");
	try {
		const mode = fstatSync(source).mode & 0o777;
		const target = openSync(to, "wx", mode);
		try {
			const block = Buffer.allocUnsafe(COPY_BLOCK_BYTES);
			for (let read = readSync(source, block, 0, COPY_BLOCK_BYTES, null); read > 0; read = readSync(source, block, 0, COPY_BLOCK_BYTES, null))
				writeSync(target, block, 0, read);
			fsyncSync(target);
			chmodSync(to, mode);
		} finally {
			closeSync(target);
		}
	} finally {
		closeSync(source);
	}
}

/** Copies the binary and its SQLite library with one-page writes, so RSS does not depend on the page-cache folios that earlier steps left. */
export function stageBinary(bin: string, root: string, platform: NodeJS.Platform = process.platform): string {
	if (platform !== "linux") return bin;
	const dir = join(root, "staged");
	mkdirSync(dir, { recursive: true });
	for (const name of readdirSync(dirname(bin)))
		if (name.startsWith(SQLITE_LIBRARY_PREFIX)) copyInPageWrites(join(dirname(bin), name), join(dir, name));
	const staged = join(dir, basename(bin));
	copyInPageWrites(bin, staged);
	return staged;
}

async function run(
	bin: string,
	c: FrontCase,
	root: string,
	env: Record<string, string>,
	helper: string | undefined,
	exactRss = false,
) {
	const started = performance.now();
	const child = Bun.spawn(helper ? [helper, bin, ...c.args] : [bin, ...c.args], {
		cwd: root,
		env: exactRss ? { ...env, [EXACT_RSS_FLAG]: "1" } : env,
		stdin: c.stdin === undefined ? "ignore" : new Blob([c.stdin]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exited] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	const wall = performance.now() - started;
	if (!helper) return { code: exited, stdout, ms: wall, peak: undefined, own: undefined };
	const reported = new RegExp(`^${MARKER} (\\d+) (\\d+) (\\d+)$`, "m").exec(stderr);
	if (!reported) throw new Error(`the RSS helper reported nothing for ${c.name}: ${stderr}`);
	const own = new RegExp(`^${OWN_MARKER} (\\d+)$`, "m").exec(stderr);
	return {
		code: Number(reported[1]),
		stdout,
		ms: Number(reported[3]) / 1e6,
		peak: Number(reported[2]) * RSS_UNIT_BYTES,
		own: own ? Number(own[1]) * RSS_UNIT_BYTES : undefined,
	};
}

export async function measureCase(
	bin: string,
	c: FrontCase,
	runs: number,
	root: string,
	env: Record<string, string>,
	helper?: string,
): Promise<Measurement | undefined> {
	const failed = (s: { code: number; stdout: string }) =>
		s.code !== 0 || s.stdout.trim() === PLACEHOLDER_OUTPUT || !c.expect.test(s.stdout);
	const probe = await run(bin, c, root, env, helper);
	if (failed(probe)) return undefined;
	const samples = [probe];
	for (let i = 1; i < runs; i++) samples.push(await run(bin, c, root, env, helper));
	const traced: typeof samples = [];
	if (helper && process.platform === "linux")
		try {
			for (let i = 0; i < runs; i++) traced.push(await run(bin, c, root, env, helper, true));
		} catch (error) {
			console.error(String(error));
			return undefined;
		}
	if (traced.some(failed)) return undefined;
	const own = traced.flatMap((s) => (s.own ? [s.own] : []));
	if (own.length > 0) console.log(`${c.name}: anonymous memory at exit ${median(own)} B`);
	const peaks = (traced.length > 0 ? traced : samples).flatMap((s) => (s.peak === undefined ? [] : [s.peak]));
	return {
		...(peaks.length > 0 ? { peakRssBytes: median(peaks) } : {}),
		p50Ms: Math.round(median(samples.map((s) => s.ms)) * 100) / 100,
	};
}

function usageError(detail: string): never {
	console.error(
		`${detail}\nusage: bun scripts/native-ram-budget.ts --dg <native dg> [--rid <rid>] [--budgets <file>] [--runs n] [--gate] [--json <file>]`,
	);
	process.exit(2);
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			dg: { type: "string" },
			rid: { type: "string", default: defaultRid() },
			budgets: { type: "string" },
			runs: { type: "string", default: "20" },
			gate: { type: "boolean", default: false },
			json: { type: "string" },
		},
	});
	if (!values.dg) usageError("--dg is required");
	const runs = Number(values.runs);
	if (!Number.isInteger(runs) || runs < 1) usageError(`--runs must be a whole number of 1 or more, got "${values.runs}"`);
	const published = resolve(values.dg);
	if (!existsSync(published)) usageError(`${published} does not exist`);
	const pages = spawnSync(process.execPath, [join(ROOT, "pkg", "pages", "build.ts")], { cwd: ROOT, stdio: "inherit" });
	if (pages.status !== 0) usageError("bun pkg/pages/build.ts failed");

	const budgetPath = values.budgets ?? join(ROOT, "native", "budgets", `native-ram-${values.rid}.json`);
	const gating = values.gate && process.platform === "linux";
	if (gating && !existsSync(budgetPath)) usageError(`${budgetPath} does not exist; check --rid ${values.rid}`);
	const budget: Budget = existsSync(budgetPath) ? JSON.parse(readFileSync(budgetPath, "utf8")) : {};

	const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "native-ram-"));
	const measured: Record<string, Measurement> = {};
	let unsupported = 0;
	try {
		const env = fencedEnv(root);
		const helper = buildHelper(root);
		const bin = stageBinary(published, root);
		const listener = await measureListener({
			bin,
			root,
			env,
			helper,
			runs: Math.min(runs, LISTENER_RUNS),
			marker: MARKER,
			rssUnitBytes: RSS_UNIT_BYTES,
		});
		if (listener) {
			measured.listener = listener;
			console.log(`listener: peak RSS ${listener.peakRssBytes ?? "not measured"} B, ready p50 ${listener.p50Ms} ms`);
		} else if (process.platform !== "win32") {
			console.error("FAIL listener: the listener did not start, serve the stub relay, or stop cleanly");
			unsupported++;
		}
		if (gating && "listener-loaded" in budget) {
			const loaded = await measureLoadedListener({
				bin,
				root,
				env,
				helper,
				runs: Math.min(runs, LOADED_RUNS),
				marker: MARKER,
				rssUnitBytes: RSS_UNIT_BYTES,
				...LOADED_DEFAULTS,
			});
			if (loaded) {
				measured["listener-loaded"] = loaded;
				console.log(`listener-loaded: peak RSS ${loaded.peakRssBytes ?? "not measured"} B, ready p50 ${loaded.p50Ms} ms`);
			} else {
				console.error("FAIL listener-loaded: openssl is missing, or the listener did not serve the TLS relays and stop cleanly");
				unsupported++;
			}
		}
		if (gating && runsLinkedCase(process.env)) {
			const linked = await measureLinkedListener({
				bin,
				root,
				env,
				helper,
				runs: Math.min(runs, LINKED_RUNS),
				marker: MARKER,
				rssUnitBytes: RSS_UNIT_BYTES,
			});
			const isBudgeted = "listener-linked" in budget;
			if (linked) {
				if (isBudgeted) measured["listener-linked"] = linked;
				console.log(
					`listener-linked: peak RSS ${linked.peakRssBytes} B, live p50 ${linked.p50Ms} ms${isBudgeted ? "" : " (report only: no budget entry)"}`,
				);
			} else {
				console.error(`${isBudgeted ? "FAIL" : "report"} listener-linked: two listeners did not hold one live link and stop cleanly`);
				if (isBudgeted) unsupported++;
			}
		} else if (gating) {
			console.log("listener-linked: skipped, it binds a LAN address and runs in CI only");
		}
		for (const failure of process.platform === "win32" ? [] : await checkFallbacks({ bin, root, env })) {
			console.error(`FAIL listener fallback ${failure}`);
			unsupported++;
		}
		for (const c of CASES) {
			const result = await measureCase(bin, c, runs, root, env, helper);
			if (!result) {
				console.error(`FAIL ${c.name}: the probe exited non-zero or printed unexpected output`);
				unsupported++;
				continue;
			}
			measured[c.name] = result;
			console.log(`${c.name}: peak RSS ${result.peakRssBytes ?? "not measured"} B, p50 ${result.p50Ms} ms`);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}

	if (values.json) writeFileSync(values.json, `${JSON.stringify(measured, null, "\t")}\n`);

	const failures = overBudget(measured, budget);
	for (const f of failures) console.error(`${gating ? "FAIL" : "report"} ${f}`);
	if (values.gate && !gating) console.log(`report only on ${process.platform}; the gate runs on linux`);
	process.exit(unsupported > 0 || (gating && failures.length > 0) ? 1 : 0);
}
