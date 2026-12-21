#!/usr/bin/env bun
/** Runs the Bun daemon specs of the `native` list against a published native dg, with a dg-core shim that runs the Bun dg from source. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dir, "..");
const DAEMON_PACKAGE = join(ROOT, "pkg", "dg-daemon");
const LISTS = join(DAEMON_PACKAGE, "__tests__", "native-parity.json");
const BUN_DG_ENTRY = join(ROOT, "pkg", "dg", "src", "index.ts");
const CORE_LOG = "dg-core-calls.log";
const SPEC_TIMEOUT_MS = 600_000;

const USAGE = [
	"usage: bun scripts/native-daemon-parity.ts [--dg <published dg>] [--layout <dir>] [--layout-only] [--shim-log <file>] [--jobs n] [--keep-going] [--json file] [--logs dir] [spec...]",
	"  --dg defaults to $DG_DAEMON_TEST_BIN, then native/publish/linux-x64/dg.",
	"  With no spec, runs every spec of the `native` list of pkg/dg-daemon/__tests__/native-parity.json.",
].join("\n");

const { values, positionals } = parseArgs({
	args: Bun.argv.slice(2),
	allowPositionals: true,
	options: {
		dg: { type: "string" },
		layout: { type: "string" },
		"layout-only": { type: "boolean", default: false },
		"shim-log": { type: "string" },
		jobs: { type: "string", default: "1" },
		"keep-going": { type: "boolean", default: false },
		json: { type: "string" },
		logs: { type: "string" },
	},
});

function fail(detail: string): never {
	console.error(`${detail}\n${USAGE}`);
	process.exit(2);
}

if (process.platform === "win32") fail("native-daemon-parity runs on Linux and macOS only");
const DG = resolve(values.dg ?? process.env.DG_DAEMON_TEST_BIN ?? join(ROOT, "native", "publish", "linux-x64", "dg"));
if (!existsSync(DG)) fail(`the native dg ${DG} does not exist`);
const PAGES = Bun.spawnSync([process.execPath, join(ROOT, "pkg", "pages", "build.ts")], { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
if (PAGES.exitCode !== 0) fail("bun pkg/pages/build.ts failed");
const JOBS = Number(values.jobs);
if (!Number.isInteger(JOBS) || JOBS < 1) fail(`--jobs must be a whole number of 1 or more, got "${values.jobs}"`);

const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const shimScript = (log: string): string =>
	[
		"#!/bin/sh",
		`printf '%s %s\\n' "$1" "$2" >> ${shellQuote(log)}`,
		`exec ${shellQuote(process.execPath)} ${shellQuote(BUN_DG_ENTRY)} "$@"`,
		"",
	].join("\n");

/** Copies dg and its SQLite library, restores the execute bit an artifact download drops, and adds the dg-core shim. */
function layOut(source: string, layout: string, shimLog?: string): { dg: string; coreLog: string } {
	mkdirSync(layout, { recursive: true });
	const dg = join(layout, "dg");
	copyFileSync(source, dg);
	chmodSync(dg, 0o755);
	for (const name of readdirSync(dirname(source))) {
		if (name.includes("e_sqlite3")) copyFileSync(join(dirname(source), name), join(layout, name));
	}
	const coreLog = shimLog === undefined ? join(layout, CORE_LOG) : resolve(shimLog);
	writeFileSync(coreLog, "", { mode: 0o600 });
	chmodSync(coreLog, 0o600);
	const core = join(layout, "dg-core");
	writeFileSync(core, shimScript(coreLog));
	chmodSync(core, 0o755);
	return { dg, coreLog };
}

function nativeList(): string[] {
	const lists = JSON.parse(readFileSync(LISTS, "utf8")) as { native: string[] };
	return lists.native.map((path) => resolve(ROOT, path));
}

type Outcome = { spec: string; exitCode: number; nativeProcesses: number; failed: string[]; seconds: number };

async function runSpec(spec: string, dg: string, work: string, logs: string | undefined): Promise<Outcome> {
	const name = relative(ROOT, spec);
	const processLog = join(work, `${name.replaceAll("/", "__")}.native.log`);
	writeFileSync(processLog, "");
	const started = performance.now();
	const run = Bun.spawn([process.execPath, "test", relative(DAEMON_PACKAGE, spec)], {
		cwd: DAEMON_PACKAGE,
		env: { ...process.env, DG_DB_MIGRATE: process.env.DG_DB_MIGRATE === "1" ? "1" : "0", DG_DAEMON_TEST_BIN: dg, DG_DAEMON_TEST_BIN_LOG: processLog },
		stdout: "pipe",
		stderr: "pipe",
		timeout: SPEC_TIMEOUT_MS,
		killSignal: "SIGKILL",
	});
	const [out, err, exitCode] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
	const text = `${out}${err}`;
	if (logs) writeFileSync(join(logs, `${name.replaceAll("/", "__")}.log`), text);
	const failed = [...text.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((match) => match[1] as string);
	const nativeProcesses = readFileSync(processLog, "utf8").split("\n").filter((line) => line.length > 0).length;
	return { spec: name, exitCode, nativeProcesses, failed, seconds: (performance.now() - started) / 1000 };
}

async function runAll(specs: string[], dg: string, work: string): Promise<Outcome[]> {
	const logs = values.logs ? resolve(values.logs) : undefined;
	if (logs) mkdirSync(logs, { recursive: true });
	const outcomes: Outcome[] = [];
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < specs.length) {
			const spec = specs[next++] as string;
			const outcome = await runSpec(spec, dg, work, logs);
			outcomes.push(outcome);
			const verdict = outcome.exitCode !== 0 ? "FAIL" : outcome.nativeProcesses === 0 ? "NO-NATIVE" : "ok";
			console.log(`${verdict}\t${outcome.spec}\t${outcome.nativeProcesses} native process(es)\t${outcome.seconds.toFixed(1)}s`);
			if (outcome.exitCode !== 0) for (const test of outcome.failed) console.log(`\t(fail) ${test}`);
			if (verdict !== "ok" && !values["keep-going"]) next = specs.length;
		}
	};
	await Promise.all(Array.from({ length: Math.min(JOBS, specs.length) }, worker));
	return outcomes;
}

async function main(): Promise<number> {
	const keep = values.layout !== undefined;
	const layout = keep ? resolve(values.layout as string) : mkdtempSync(join(tmpdir(), "dg-native-parity-"));
	try {
		const { dg, coreLog } = layOut(DG, layout, values["shim-log"]);
		if (values["layout-only"]) {
			console.log(`laid out ${basename(dg)}, its SQLite library and dg-core in ${layout}`);
			return 0;
		}
		const specs = positionals.length > 0 ? positionals.map((path) => resolve(path)) : nativeList();
		if (specs.length === 0) fail("the native list is empty");
		console.log(`running ${specs.length} spec(s) against ${dg}`);
		const outcomes = await runAll(specs, dg, layout);
		const calls = readFileSync(coreLog, "utf8").split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
		console.log(`dg-core was called ${calls.length} time(s)`);
		for (const line of [...new Set(calls)].slice(0, 20)) console.log(`  dg-core ${line}`);
		if (values.json) writeFileSync(values.json, `${JSON.stringify({ dg, outcomes, coreCalls: calls }, null, 2)}\n`);
		const bad = outcomes.filter((outcome) => outcome.exitCode !== 0 || outcome.nativeProcesses === 0);
		console.log(`${outcomes.length - bad.length} of ${specs.length} spec(s) passed against the native binary`);
		return bad.length === 0 && outcomes.length === specs.length ? 0 : 1;
	} finally {
		if (!keep) rmSync(layout, { recursive: true, force: true });
	}
}

process.exit(await main());
