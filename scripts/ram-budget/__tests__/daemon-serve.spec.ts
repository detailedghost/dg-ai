import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "..", "ram-budget.ts");
const FAKE_SOURCE = resolve(import.meta.dir, "fake-daemon.ts");
const READY_DELAY_MS = 1500;
const CASE = "daemon idle";

let dir = "";
let layout = "";
let budgets = "";
let compiled = "";
let port = 0;

function freePort(): number {
	const server = Bun.serve({ port: 0, fetch: () => new Response("") });
	const value = server.port as number;
	server.stop(true);
	return value;
}

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "ram-budget-daemon-spec-"));
	compiled = join(dir, "fake-native-dg");
	const built = Bun.spawnSync([process.execPath, "build", "--compile", FAKE_SOURCE, "--outfile", compiled], { stdout: "pipe", stderr: "pipe" });
	if (built.exitCode !== 0) throw new Error(built.stderr.toString());
	layout = join(dir, "layout");
	mkdirSync(layout);
	copyFileSync(compiled, join(layout, "dg"));
	chmodSync(join(layout, "dg"), 0o755);
	writeFileSync(join(layout, "dg-core"), "core");
	writeFileSync(join(layout, "libe_sqlite3.so"), "sqlite");
	writeFileSync(join(layout, "unrelated.txt"), "not part of the layout");
	budgets = join(dir, "budgets.json");
	writeFileSync(budgets, JSON.stringify({ version: 1, cases: { [CASE]: { peakMB: 900, growthMB: 900 } } }));
	port = freePort();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function measure(name: string, dg: string, extraEnv: Record<string, string> = {}, extra: string[] = []) {
	const report = join(dir, `${name}.report.json`);
	const requests = join(dir, `${name}.requests.jsonl`);
	const json = join(dir, `${name}.out.json`);
	const env = { DG_PORT: String(port), FAKE_DAEMON_REPORT: report, FAKE_DAEMON_REQUESTS: requests, ...extraEnv };
	const run = Bun.spawnSync(
		[
			process.execPath, SCRIPT, "--dg", dg, "--budgets", budgets, "--only", CASE, "--idle", "0", "--gate", "--json", json,
			...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
			...extra,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString(), report, requests, json };
}

describe.skipIf(process.platform !== "linux")("ram-budget native daemon measurement", () => {
	test("--runs measures independent daemon starts and retains growth in the report", () => {
		const run = measure("runs", compiled, {}, ["--runs", "3"]);
		expect(run.code).toBe(0);
		const requests = readFileSync(run.requests, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		const ready = requests.filter((entry) => entry.status === 200);
		expect(ready).toHaveLength(3);
		expect(new Set(ready.map((entry) => entry.home)).size).toBe(3);
		const result = JSON.parse(readFileSync(run.json, "utf8")).results[CASE];
		expect(result.peak).toBeGreaterThan(0);
		expect(result.growth).toBeNumber();
	}, 60_000);

	test("a fixed DG_HOME cannot silently share daemon state between samples", () => {
		const fixed = { DG_HOME: join(dir, "fixed") };
		const repeated = measure("fixed-repeat", compiled, fixed, ["--runs", "2"]);
		expect(repeated.code).toBe(2);
		expect(repeated.stderr).toContain("DG_HOME");
		expect(existsSync(repeated.requests)).toBe(false);
		expect(measure("fixed-once", compiled, fixed, ["--runs", "1"]).code).toBe(0);
	}, 60_000);

	test("--layout copies dg-core and libe_sqlite3 beside dg and nothing else", () => {
		const run = measure("layout", join(layout, "dg"), {}, ["--layout", layout]);

		expect(run.stdout).not.toContain("FAILED");
		const { siblings } = JSON.parse(readFileSync(run.report, "utf8")) as { siblings: string[] };
		expect(siblings).toContain("dg");
		expect(siblings).toContain("dg-core");
		expect(siblings).toContain("libe_sqlite3.so");
		expect(siblings).not.toContain("unrelated.txt");
	}, 60_000);

	test("the daemon idle case passes DG_DAEMON_NATIVE to the measured process", () => {
		const run = measure("env", join(layout, "dg"), { DG_DAEMON_NATIVE: "1" }, ["--layout", layout]);

		const { native } = JSON.parse(readFileSync(run.report, "utf8")) as { native: string | null };
		expect(native).toBe("1");
	}, 60_000);

	test("the ready check waits for /healthz 200 on a loopback Host before it takes the sample", () => {
		const run = measure("ready", join(layout, "dg"), { FAKE_DAEMON_READY_DELAY_MS: String(READY_DELAY_MS) }, ["--layout", layout]);

		expect(run.stdout).not.toContain("FAILED");
		expect(run.code).toBe(0);
		const { results } = JSON.parse(readFileSync(run.json, "utf8")) as { results: Record<string, { ms: number }> };
		expect(results[CASE]?.ms).toBeGreaterThanOrEqual(READY_DELAY_MS - 100);
		const seen = readFileSync(run.requests, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { host: string; status: number });
		expect(seen.some((entry) => entry.status === 503)).toBe(true);
		expect(seen.some((entry) => entry.status === 200)).toBe(true);
		expect(seen.every((entry) => entry.host === `127.0.0.1:${port}` || entry.host === `localhost:${port}`)).toBe(true);
	}, 60_000);

	test("the run fails when the measured pid is not the native dg", () => {
		const wrapper = join(dir, "impostor-dg");
		writeFileSync(wrapper, '#!/bin/sh\n"$FAKE_REAL" "$@" &\nchild=$!\ntrap \'kill $child\' TERM\nwait $child\n');
		chmodSync(wrapper, 0o755);

		const run = measure("impostor", wrapper, { FAKE_REAL: compiled });

		expect(run.stdout).toMatch(/FAILED:.*exe/i);
		expect(run.code).toBe(1);
	}, 60_000);

	test("the run passes the exe check when the measured pid is the native dg", () => {
		const run = measure("native", join(layout, "dg"), {}, ["--layout", layout]);

		expect(run.stdout).not.toMatch(/FAILED/);
		expect(run.code).toBe(0);
		expect(existsSync(run.json)).toBe(true);
	}, 60_000);
});
