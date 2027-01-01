import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lowerBudgets, run } from "../../../scripts/budget-ratchet";
import { judge, MB, parseBudgets } from "../../../scripts/ram-budget/judge";
import { makeTempDir, readRepoFile, removeTempDirs, REPO_ROOT } from "./test-support";
import { parseWorkflow, type WorkflowJob, type WorkflowStep } from "./workflow-support";

afterEach(removeTempDirs);

const BUDGET_PATH = "native/budgets/native-daemon-ram-linux-x64.json";
const BUDGET_NAME = "native-daemon-ram-linux-x64.json";
const IDLE = "daemon idle";
const JOBS = "daemon with 15 jobs";
const repoBudgets = parseBudgets(readRepoFile(...BUDGET_PATH.split("/")), BUDGET_PATH);
const FIXTURE = {
	version: 1,
	cases: { [IDLE]: { peakMB: 30, growthMB: 4.31 }, [JOBS]: { peakMB: 30, growthMB: 1 } },
};
const fixtureText = JSON.stringify(FIXTURE);
const budgets = parseBudgets(fixtureText, BUDGET_PATH);
const native = parseWorkflow("native.yml");
const daemonJob = native.jobs["native-daemon"] as WorkflowJob;
const steps = daemonJob.steps ?? [];
const flat = (step: WorkflowStep): string => (step.run ?? "").replace(/\\\n/g, " ").replace(/\s+/g, " ");
const measureStep = steps.find((s) => (s.run ?? "").includes("scripts/ram-budget.ts")) as WorkflowStep;
const parityStep = steps.find((s) => (s.run ?? "").includes("native-daemon-parity.ts")) as WorkflowStep;
const uploadStep = steps.find((s) => s.uses?.startsWith("actions/upload-artifact@")) as WorkflowStep;

function flag(command: string, name: string): string | undefined {
	return new RegExp(`${name} ("[^"]*"|\\S+)`).exec(command)?.[1]?.replace(/^"|"$/g, "");
}

describe("native-daemon-ram-linux-x64.json", () => {
	test("keeps both daemon cases, a peak at or under its hard ceiling, and the owner growth ceilings", () => {
		for (const [name, ceiling] of [[IDLE, 30], [JOBS, 31]] as const) {
			const peak = repoBudgets.cases[name]?.peakMB as number;
			expect(peak).toBeGreaterThan(0);
			expect(peak).toBeLessThanOrEqual(ceiling);
		}
		expect(repoBudgets.cases[IDLE]?.growthMB).toBe(4.31);
		expect(repoBudgets.cases[JOBS]?.growthMB).toBe(1);
	});

	test("a daemon that grows more than 4.31 MB idle or 1 MB with 15 jobs fails the gate", () => {
		const sample = (growth: number) => ({ peak: 20 * MB, ms: 1, growth: growth * MB });
		expect(judge(sample(4.32), budgets.cases[IDLE]!, false).leaking).toBe(true);
		expect(judge(sample(4.31), budgets.cases[IDLE]!, false).leaking).toBe(false);
		expect(judge(sample(1.01), budgets.cases[JOBS]!, false).leaking).toBe(true);
		expect(judge(sample(1), budgets.cases[JOBS]!, false).leaking).toBe(false);
	});

	test("a daemon peak over the budget fails the gate on both cases", () => {
		for (const name of [IDLE, JOBS]) {
			expect(judge({ peak: 30.1 * MB, ms: 1 }, budgets.cases[name]!, false).over).toBe(true);
			expect(judge({ peak: 29.9 * MB, ms: 1 }, budgets.cases[name]!, false).over).toBe(false);
		}
	});

	test("the peakMB of the repo file is the judged ceiling on both cases", () => {
		for (const name of [IDLE, JOBS]) {
			const peak = repoBudgets.cases[name]?.peakMB as number;
			expect(judge({ peak: (peak + 0.1) * MB, ms: 1 }, repoBudgets.cases[name]!, false).over).toBe(true);
			expect(judge({ peak: (peak - 0.1) * MB, ms: 1 }, repoBudgets.cases[name]!, false).over).toBe(false);
		}
	});
});

describe("the budget ratchet over native-daemon-ram-linux-x64.json", () => {
	function tree(measured: Record<string, { peakMB: number; growthMB: number }>) {
		const root = makeTempDir("daemon-ratchet-");
		const measuredDir = join(root, "m");
		mkdirSync(join(root, "native", "budgets"), { recursive: true });
		mkdirSync(measuredDir);
		writeFileSync(join(root, BUDGET_PATH), fixtureText);
		writeFileSync(join(measuredDir, BUDGET_NAME), JSON.stringify({ version: 1, cases: measured }));
		return { root, measuredDir };
	}
	const judged = (measured: Record<string, { peakMB: number; growthMB: number }>) => {
		const { root, measuredDir } = tree(measured);
		return run({ root, measuredDir, prBody: "", readBase: () => null });
	};

	test("passes a measurement inside both ceilings", () => {
		const result = judged({ [IDLE]: { peakMB: 29.5, growthMB: 4 }, [JOBS]: { peakMB: 29.5, growthMB: 0.9 } });
		expect(result.failures).toEqual([]);
		expect(result.rows.find((r) => r.budget === `native-daemon-ram-linux-x64:cases/${IDLE}/peakMB`)?.measured).toBe(29.5);
	});

	test("fails a peak over its ceiling and a growth over its ceiling, naming the case", () => {
		const result = judged({ [IDLE]: { peakMB: 31, growthMB: 4.32 }, [JOBS]: { peakMB: 29.5, growthMB: 1.5 } });
		const failures = result.failures.join("\n");
		expect(failures).toContain(`native-daemon-ram-linux-x64:cases/${IDLE}/peakMB`);
		expect(failures).toContain(`native-daemon-ram-linux-x64:cases/${IDLE}/growthMB`);
		expect(failures).toContain(`native-daemon-ram-linux-x64:cases/${JOBS}/growthMB`);
		expect(failures).not.toContain(`cases/${JOBS}/peakMB`);
	});

	test("lowers a peakMB to the measured value times 1.05 floored to 3 digits and leaves growthMB alone", () => {
		const { root, measuredDir } = tree({ [IDLE]: { peakMB: 17.3, growthMB: 0.2 }, [JOBS]: { peakMB: 29.5, growthMB: 0.1 } });
		const lowered = lowerBudgets({ root, measuredDir });
		expect(lowered).toEqual([{ budget: `native-daemon-ram-linux-x64:cases/${IDLE}/peakMB`, old: 30, next: 18.1 }]);
		const after = JSON.parse(readFileSync(join(root, BUDGET_PATH), "utf8")).cases;
		expect(after[IDLE]).toEqual({ peakMB: 18.1, growthMB: 4.31 });
		expect(after[JOBS]).toEqual({ peakMB: 30, growthMB: 1 });
	});
});

describe("the Budget-Increase lines for the moved native budgets", () => {
	const keys = {
		"native-linux-x64:rawBytes": [1000, 1100],
		"native-linux-x64:zstdBytes": [400, 430],
		"native-ram-linux-x64:version/peakRssBytes": [10_000, 10_500],
		"native-ram-linux-x64:listener/p50Ms": [50, 60],
	} as const;
	const files = (pick: 0 | 1) => ({
		"native/budgets/native-linux-x64.json": { rawBytes: keys["native-linux-x64:rawBytes"][pick], zstdBytes: keys["native-linux-x64:zstdBytes"][pick] },
		"native/budgets/native-ram-linux-x64.json": {
			version: { peakRssBytes: keys["native-ram-linux-x64:version/peakRssBytes"][pick] },
			listener: { p50Ms: keys["native-ram-linux-x64:listener/p50Ms"][pick] },
		},
	});
	const body = (omit?: string) =>
		Object.entries(keys)
			.filter(([key]) => key !== omit)
			.map(([key, [old, next]]) => `Budget-Increase: ${key} ${old} -> ${next} because CI measured the daemon front door`)
			.join("\n");

	function judgeRaised(prBody: string) {
		const root = makeTempDir("raised-");
		const base = makeTempDir("base-");
		const baseFiles = files(0);
		for (const [dir, tree] of [[root, files(1)], [base, baseFiles]] as const)
			for (const [path, value] of Object.entries(tree)) {
				mkdirSync(dirname(join(dir, path)), { recursive: true });
				writeFileSync(join(dir, path), JSON.stringify(value));
			}
		return run({
			root,
			measuredDir: join(root, "none"),
			prBody,
			readBase: (path) => (path in baseFiles ? readFileSync(join(base, path), "utf8") : null),
		});
	}

	test("pass the ratchet when every changed key has its line", () => {
		expect(judgeRaised(body()).failures).toEqual([]);
	});

	test.each(Object.keys(keys))("fail the ratchet when the line for %s is removed", (key) => {
		const failures = judgeRaised(body(key)).failures;
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain(key);
	});
});

describe("the native-daemon job of native.yml gates the daemon RAM cases", () => {
	const command = flat(measureStep);

	test("runs the gate for both daemon cases against the native daemon budget file", () => {
		expect(command).toContain("--gate");
		expect(command).toContain("--idle 120");
		expect(command).toMatch(/--runs \d+/);
		expect(command).toContain(`--budgets ${BUDGET_PATH}`);
		expect(command).toContain("--env DG_DAEMON_NATIVE=1");
		const only = flag(command, "--only");
		const covers = (name: string) => only === undefined || only.split(",").some((prefix) => name.startsWith(prefix));
		expect(covers(IDLE)).toBe(true);
		expect(covers(JOBS)).toBe(true);
	});

	test("measures the layout that holds dg, dg-core and libe_sqlite3, which the parity step lays out first", () => {
		const layout = flag(command, "--layout");
		expect(layout).toBeDefined();
		expect(flag(command, "--dg")).toBe(`${layout}/dg`);
		expect(flag(flat(parityStep), "--layout")).toBe(layout);
		expect(steps.indexOf(measureStep)).toBeGreaterThan(steps.indexOf(parityStep));
	});

	test("is not report only and does not ignore the gate result", () => {
		expect(measureStep.name ?? "").not.toMatch(/report only/i);
		expect((measureStep as WorkflowStep & { "continue-on-error"?: unknown })["continue-on-error"]).toBeUndefined();
	});

	test("writes the measured cases in the budget file shape that the ratchet reads", () => {
		const rawPath = flag(command, "--json") as string;
		const root = makeTempDir("daemon-transform-");
		mkdirSync(join(root, dirname(rawPath)), { recursive: true });
		const MiB = 1024 * 1024;
		writeFileSync(
			join(root, rawPath),
			JSON.stringify({
				floor: 1,
				results: {
					[IDLE]: { peak: 24.5 * MiB, ms: 40, growth: 2 * MiB, budget: 30, growthBudget: 4.31 },
					[JOBS]: { peak: 26 * MiB, ms: 41, growth: 0.5 * MiB, budget: 30, growthBudget: 1 },
				},
			}),
		);
		const after = steps.slice(steps.indexOf(measureStep) + 1, steps.indexOf(uploadStep));
		expect(after.length).toBeGreaterThan(0);
		for (const step of after) {
			if (!step.run) continue;
			expect(String(step.if ?? "")).toMatch(/cancelled\(\)|always\(\)/);
			const result = Bun.spawnSync(["bash", "-e", "-c", step.run], { cwd: root, env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, "summary.md") } });
			expect(result.exitCode, result.stderr.toString()).toBe(0);
		}
		const target = String(uploadStep.with?.path ?? "").split("\n").map((l) => l.trim()).find((l) => l.endsWith(BUDGET_NAME)) as string;
		expect(target).toBeDefined();
		const written = JSON.parse(readFileSync(join(root, target), "utf8"));
		expect(written.version).toBe(1);
		expect(written.cases[IDLE]).toMatchObject({ peakMB: 24.5, growthMB: 2 });
		expect(written.cases[JOBS]).toMatchObject({ peakMB: 26, growthMB: 0.5 });
		expect(() => parseBudgets(JSON.stringify(written), target)).not.toThrow();
	});

	test("uploads the file under a name that the weekly budget-lower and the ratchet downloads pick up", () => {
		const pattern = "native-budget-measurements-*";
		const patternFlag = `--pattern '${pattern}'`;
		const name = String(uploadStep.with?.name);
		expect(readRepoFile(".github", "workflows", "budget-lower.yml")).toContain(patternFlag);
		expect(readRepoFile(".github", "workflows", "budgets.yml")).toContain(patternFlag);
		expect(name).toBe("native-budget-measurements-daemon-linux-x64");
		expect(new Bun.Glob(pattern).match(name)).toBe(true);
		expect(name).not.toBe("native-budget-measurements-linux-x64");
		expect(String(uploadStep.with?.path)).toContain(BUDGET_NAME);
		expect(String(uploadStep.if ?? "")).toMatch(/cancelled\(\)|always\(\)/);
	});
});

describe("the daemon budget file is a real file of the repo", () => {
	test("sits where the ratchet discovers it", () => {
		expect(Bun.file(join(REPO_ROOT, BUDGET_PATH)).size).toBeGreaterThan(0);
	});
});
