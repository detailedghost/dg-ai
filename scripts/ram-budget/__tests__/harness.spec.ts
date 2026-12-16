import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "..", "..", "ram-budget.ts");
let dir = "";
let fakeDg = "";

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "ram-budget-spec-"));
	fakeDg = join(dir, "dg");
	writeFileSync(fakeDg, "#!/bin/sh\nsleep 0.2\necho 1.0.0\n");
	chmodSync(fakeDg, 0o755);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function harness(msBudget: number, extra: string[] = []) {
	const budgets = join(dir, `budgets-${msBudget}.json`);
	writeFileSync(budgets, JSON.stringify({ version: 1, cases: { version: { peakMB: 64, msBudget } } }));
	const out = join(dir, `out-${msBudget}.json`);
	const run = Bun.spawnSync(
		[process.execPath, SCRIPT, "--dg", fakeDg, "--budgets", budgets, "--only", "version", "--latency-runs", "5", "--json", out, ...extra],
		{ stdout: "pipe", stderr: "pipe" },
	);
	return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString(), out };
}

describe.skipIf(process.platform === "win32")("ram-budget latency cases", () => {
	test("a case over msBudget prints SLOW and fails --gate on linux", () => {
		const run = harness(50, ["--gate"]);
		expect(run.stdout).toContain("50 SLOW");
		expect(run.code).toBe(process.platform === "linux" ? 1 : 0);
	});

	test("a case inside msBudget passes --gate and reports peak, ms, p90 and p95", () => {
		const run = harness(5000, ["--gate"]);
		expect(run.stdout).not.toContain("SLOW");
		expect(run.code).toBe(0);
		const { results } = JSON.parse(readFileSync(run.out, "utf8")) as { results: Record<string, Record<string, number>> };
		expect(results.version).toMatchObject({ budget: 64, msBudget: 5000 });
		for (const key of ["peak", "ms", "p90", "p95"]) expect(results.version?.[key]).toBeGreaterThan(0);
		expect(results.version?.ms).toBeGreaterThanOrEqual(150);
	});

	test("without --gate a slow case is reported and the run still exits 0", () => {
		const run = harness(50);
		expect(run.stdout).toContain("50 SLOW");
		expect(run.code).toBe(0);
	});

	test("a case with no budget stops the run before it measures", () => {
		const budgets = join(dir, "empty.json");
		writeFileSync(budgets, JSON.stringify({ version: 1, cases: {} }));
		const run = Bun.spawnSync(["bun", SCRIPT, "--dg", fakeDg, "--budgets", budgets, "--only", "version"], { stdout: "pipe", stderr: "pipe" });
		expect(run.exitCode).toBe(2);
		expect(run.stderr.toString()).toContain('case "version" has no budget in');
	});
});

describe.skipIf(process.platform !== "linux")("ram-budget long-running cases", () => {
	function longRun(): { stdout: string; results: Record<string, Record<string, number>>; code: number } {
		const longDg = join(dir, "long-dg");
		const built = Bun.spawnSync([process.execPath, "build", "--compile", join(import.meta.dir, "fake-daemon.ts"), "--outfile", longDg], { stdout: "pipe", stderr: "pipe" });
		if (built.exitCode !== 0) throw new Error(built.stderr.toString());
		const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
		const port = probe.port as number;
		probe.stop(true);
		const budgets = join(dir, "budgets-long.json");
		writeFileSync(budgets, JSON.stringify({ version: 1, cases: { "daemon idle": { peakMB: 64 } } }));
		const out = join(dir, "out-long.json");
		const run = Bun.spawnSync([process.execPath, SCRIPT, "--dg", longDg, "--budgets", budgets, "--only", "daemon idle", "--idle", "0", "--env", `DG_PORT=${port}`, "--json", out], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const { results } = JSON.parse(readFileSync(out, "utf8")) as { results: Record<string, Record<string, number>> };
		return { stdout: run.stdout.toString(), results, code: run.exitCode };
	}

	test("reports PSS next to RSS and anon in the table and the JSON", () => {
		const run = longRun();
		expect(run.code).toBe(0);
		expect(run.stdout.split("\n").find((line) => line.startsWith("case"))).toContain("idle MB\tanon MB\tpss MB\t");
		const sample = run.results["daemon idle"];
		expect(sample?.pss).toBeGreaterThan(0);
		expect(sample?.pss).toBeLessThanOrEqual(sample?.idle ?? 0);
		expect(sample?.anon).toBeGreaterThan(0);
		expect(sample?.budget).toBe(64);
		expect(sample?.peak).toBeGreaterThan(0);
	}, 60_000);
});

describe.skipIf(process.platform === "win32")("ram-budget case setup and teardown", () => {
	function statRun(opts: { failSamples?: boolean; extra?: string[]; only?: string } = {}) {
		const log = join(dir, `stat-calls-${Math.random().toString(36).slice(2)}.log`);
		const counter = `${log}.n`;
		const stub = join(dir, `stat-dg-${Math.random().toString(36).slice(2)}`);
		writeFileSync(
			stub,
			[
				"#!/bin/sh",
				`printf '%s|%s\\n' "$*" "$CLAUDE_CODE_SESSION_ID" >> '${log}'`,
				'case "$1 $2" in',
				'  "bg run") echo \'{"id":"job-1"}\' ;;',
				'  "bg status") echo \'{"state":"canceled"}\' ;;',
				'  "stat checklist")',
				`    n=$(cat '${counter}' 2>/dev/null || echo 0); echo $((n + 1)) > '${counter}'`,
				`    ${opts.failSamples ? 'if [ "$n" -ge 1 ]; then kill -9 $PPID; fi' : ":"} ;;`,
				"esac",
				"",
			].join("\n"),
		);
		chmodSync(stub, 0o755);
		const budgets = join(dir, "budgets-stat.json");
		writeFileSync(budgets, JSON.stringify({ version: 1, cases: { "stat checklist": { peakMB: 64 }, version: { peakMB: 64 } } }));
		const run = Bun.spawnSync(
			[process.execPath, SCRIPT, "--dg", stub, "--budgets", budgets, "--only", opts.only ?? "stat checklist", "--runs", "2", ...(opts.extra ?? [])],
			{ stdout: "pipe", stderr: "pipe" },
		);
		let calls: string[] = [];
		try {
			calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
		} catch {}
		return { code: run.exitCode, stdout: run.stdout.toString(), calls };
	}

	test("setup seeds once before the samples and teardown cancels the bg job", () => {
		const { calls } = statRun();
		const adds = calls.filter((c) => c.startsWith("stat add "));
		expect(adds).toHaveLength(6);
		const firstSample = calls.findIndex((c, i) => i > calls.indexOf("stat checklist|ram-budget") && c.startsWith("stat checklist"));
		expect(calls.lastIndexOf(adds.at(-1) as string)).toBeLessThan(firstSample);
		expect(calls.filter((c) => c.startsWith("bg run "))).toHaveLength(1);
		expect(calls.at(-2)).toBe("bg cancel job-1|ram-budget");
		expect(calls.at(-1)).toBe("bg status job-1|ram-budget");
	});

	test("the case env wins over --env", () => {
		const { calls } = statRun({ extra: ["--env", "CLAUDE_CODE_SESSION_ID=other"] });
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every((c) => c.endsWith("|ram-budget"))).toBe(true);
	});

	test("teardown runs once after a sample throws", () => {
		const { calls, stdout } = statRun({ failSamples: true });
		expect(stdout).toContain("stat checklist\tFAILED");
		expect(calls.filter((c) => c.startsWith("bg cancel "))).toHaveLength(1);
	});

	test("setup does not run for a case that --only leaves out", () => {
		const { calls } = statRun({ only: "version" });
		expect(calls.some((c) => c.startsWith("stat add"))).toBe(false);
		expect(calls.some((c) => c.startsWith("bg run"))).toBe(false);
	});
});
