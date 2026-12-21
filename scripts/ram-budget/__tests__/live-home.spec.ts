import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO, "scripts", "ram-budget.ts");
const FAKE_SOURCE = resolve(import.meta.dir, "fake-daemon.ts");
const LIVE = "daemon idle on a live home";
const BACKUP = "backup create";

type Call = { args: string[]; migrate: string | null; identity: string | null; mode: number | null; pq: boolean | null };

let dir = "";
let layout = "";
let budgets = "";
let port = 0;

function freePort(): number {
	const server = Bun.serve({ port: 0, fetch: () => new Response("") });
	const value = server.port as number;
	server.stop(true);
	return value;
}

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "ram-budget-live-spec-"));
	const compiled = join(dir, "fake-dg");
	const built = Bun.spawnSync([process.execPath, "build", "--compile", FAKE_SOURCE, "--outfile", compiled], { stdout: "pipe", stderr: "pipe" });
	if (built.exitCode !== 0) throw new Error(built.stderr.toString());
	layout = join(dir, "layout");
	mkdirSync(layout);
	copyFileSync(compiled, join(layout, "dg"));
	chmodSync(join(layout, "dg"), 0o755);
	budgets = join(dir, "budgets.json");
	writeFileSync(budgets, JSON.stringify({ version: 1, cases: { [LIVE]: { peakMB: 900 }, "daemon idle": { peakMB: 900 } } }));
	port = freePort();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function measure(name: string, only: string, extraEnv: Record<string, string> = {}, extra: string[] = []) {
	const calls = join(dir, `${name}.calls.jsonl`);
	const json = join(dir, `${name}.out.json`);
	const env = { DG_PORT: String(port), FAKE_DAEMON_CALLS: calls, ...extraEnv };
	const run = Bun.spawnSync(
		[
			process.execPath, SCRIPT, "--dg", join(layout, "dg"), "--budgets", budgets, "--only", only, "--idle", "0", "--gate", "--json", json,
			...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
			...extra,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const seen: Call[] = existsSync(calls)
		? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call)
		: [];
	return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString(), calls: seen, json };
}

describe.skipIf(process.platform !== "linux")("ram-budget daemon idle on a live home", () => {
	test("the one-shot runs with the gate on and the measured starts run with no gate", () => {
		const run = measure("gate", LIVE, {}, ["--runs", "2"]);

		expect(run.stdout).not.toContain("FAILED");
		expect(run.code).toBe(0);
		const [oneShot, ...serves] = run.calls;
		expect(oneShot?.args).toEqual(["daemon", "__prestart"]);
		expect(oneShot?.migrate).toBe("1");
		expect(serves).toHaveLength(2);
		for (const serve of serves) {
			expect(serve.args).toEqual(["daemon", "serve"]);
			expect(serve.migrate).toBeNull();
		}
	}, 60_000);

	test("every dg process gets the same DG_AGE_IDENTITY, a 0600 post-quantum file under the temp root that is gone after the run", () => {
		const run = measure("identity", LIVE, {}, ["--runs", "2"]);

		expect(run.code).toBe(0);
		expect(run.calls).toHaveLength(3);
		const path = run.calls[0]?.identity as string;
		expect(path).toStartWith(join(tmpdir(), "dg-ram-"));
		for (const call of run.calls) {
			expect(call.identity).toBe(path);
			expect(call.mode).toBe(0o600);
			expect(call.pq).toBe(true);
		}
		expect(existsSync(path)).toBe(false);
	}, 60_000);

	test("the case fails with a line that says the home is not live, and no daemon starts", () => {
		const run = measure("not-live", LIVE, { FAKE_DAEMON_LIVE: "0" });

		expect(run.stdout).toContain(`${LIVE}\tFAILED: the home is not live: cred_live is missing`);
		expect(run.code).toBe(1);
		expect(run.calls.map((call) => call.args.join(" "))).toEqual(["daemon __prestart"]);
	}, 60_000);

	test("--only daemon idle leaves the live-home case out", () => {
		const run = measure("only", "daemon idle");

		expect(run.stdout).not.toContain(LIVE);
		expect(run.code).toBe(0);
		expect(run.calls.every((call) => call.args[1] === "serve")).toBe(true);
	}, 60_000);
});

describe.skipIf(process.platform !== "linux")("ram-budget backup create", () => {
	const MIB = 1024 * 1024;

	function backupRun() {
		const log = join(dir, `backup-${Math.random().toString(36).slice(2)}.log`);
		const stub = join(dir, `backup-dg-${Math.random().toString(36).slice(2)}`);
		writeFileSync(
			stub,
			[
				"#!/bin/sh",
				'dir="$DG_HOME/state/backup"',
				`printf '%s|%s|%s|%s\\n' "$*" "$(stat -c %s "$DG_HOME/state/dg.db")" "$(ls "$DG_HOME/config/age-recipients.txt" 2>/dev/null)" "$(ls "$dir" 2>/dev/null | wc -l)" >> '${log}'`,
				'mkdir -p "$dir"',
				'[ ! -e "$dir/dg-same-second.db.age" ] || exit 1; head -c 33554432 /dev/zero > "$dir/dg-same-second.db.age"',
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const file = join(dir, `backup-budgets-${Math.random().toString(36).slice(2)}.json`);
		writeFileSync(file, JSON.stringify({ version: 1, cases: { [BACKUP]: { peakMB: 900 } } }));
		const run = Bun.spawnSync([process.execPath, SCRIPT, "--dg", stub, "--budgets", file, "--only", BACKUP, "--runs", "3", "--gate"], { stdout: "pipe", stderr: "pipe" });
		const rows = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
		return { code: run.exitCode, stdout: run.stdout.toString(), rows: rows.map((row) => row.split("|")) };
	}

	test("seeds a 32 MiB dg.db and a recipients file once, and each sample starts with no backup folder", () => {
		const run = backupRun();

		expect(run.stdout).not.toContain("FAILED");
		expect(run.code).toBe(0);
		expect(run.rows).toHaveLength(3);
		for (const [args, size, recipients, existing] of run.rows) {
			expect(args).toBe("backup create");
			expect(Number(size)).toBeGreaterThanOrEqual(32 * MIB);
			expect(Number(size)).toBeLessThan(40 * MIB);
			expect(recipients).toEndWith("age-recipients.txt");
			expect(existing).toBe("0");
		}
	}, 120_000);
});

describe("the budget files and the native workflow name the new cases", () => {
	const read = (...parts: string[]) => readFileSync(join(REPO, ...parts), "utf8");

	test("scripts/ram-budgets.json has a peak for each case", () => {
		const { cases } = JSON.parse(read("scripts", "ram-budgets.json")) as { cases: Record<string, { peakMB: number }> };

		expect(cases[LIVE]?.peakMB).toBeGreaterThan(0);
		expect(cases[BACKUP]?.peakMB).toBeGreaterThan(0);
	});

	test("the native daemon budget holds the live-home case at 30 MB", () => {
		const { cases } = JSON.parse(read("native", "budgets", "native-daemon-ram-linux-x64.json")) as { cases: Record<string, { peakMB: number }> };

		expect(cases[LIVE]?.peakMB).toBe(30);
	});

	test("native.yml gates the live-home case in the native-daemon job", () => {
		const job = read(".github", "workflows", "native.yml").split("\n  native-daemon:")[1] as string;

		expect(job).toContain(`--only "daemon idle,${LIVE},daemon with 15 jobs"`);
	});
});

describe.skipIf(process.platform !== "linux")("ram-budget usage guards", () => {
	function usage(only: string, extra: string[] = []) {
		const run = Bun.spawnSync([process.execPath, SCRIPT, "--dg", join(layout, "dg"), "--budgets", budgets, "--only", only, "--gate", ...extra], { stdout: "pipe", stderr: "pipe" });
		return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
	}

	test.each([LIVE, BACKUP])("refuses --env DG_HOME for %s, so a real home is never written", (name) => {
		const home = join(dir, `untouched-${name.replace(/ /g, "-")}`);
		mkdirSync(home);
		const run = usage(name, ["--env", `DG_HOME=${home}`]);

		expect(run.code).not.toBe(0);
		expect(run.out).toContain("writes into DG_HOME");
		expect(readdirSync(home)).toEqual([]);
	});

	test("refuses an --only name that matches no case, so the gate never passes with no measurement", () => {
		const run = usage("daemon");

		expect(run.code).not.toBe(0);
		expect(run.out).toContain("--only names no case: daemon");
	});
});
