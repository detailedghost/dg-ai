import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { budgetMismatch, gateExit, judge, MB, parseBudgets } from "../../../../scripts/ram-budget/judge";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const budgets = parseBudgets(readFileSync(join(ROOT, "native", "budgets", "native-daemon-ram-linux-x64.json"), "utf8"), "native-daemon-ram-linux-x64.json");
const bunBudgets = parseBudgets(readFileSync(join(ROOT, "scripts", "ram-budgets.json"), "utf8"), "ram-budgets.json");

describe("native-daemon-ram-linux-x64.json", () => {
	it("holds the daemon idle case and the daemon with 15 jobs case", () => {
		expect(Object.keys(budgets.cases).sort()).toEqual(["daemon idle", "daemon with 15 jobs"]);
	});

	it("limits the 15 jobs case to the Bun limit of 30 MB peak and 1 MB growth", () => {
		expect(budgets.cases["daemon with 15 jobs"]).toEqual({ peakMB: 30, growthMB: 1 });
	});

	it("keeps the idle case at 30 MB peak", () => {
		expect(budgets.cases["daemon idle"]?.peakMB).toBe(30);
	});

	it("names no case that the Bun budget file does not also name", () => {
		expect(budgetMismatch(Object.keys(bunBudgets.cases), budgets, Object.keys(budgets.cases))).toEqual([]);
	});

	it("marks a sample over its limit as OVER, and the gate then exits nonzero", () => {
		const budget = budgets.cases["daemon with 15 jobs"];
		if (!budget) throw new Error("the 15 jobs case is missing");
		const over = judge({ peak: 31 * MB, ms: 0, growth: 0 }, budget, false);
		const leaking = judge({ peak: 20 * MB, ms: 0, growth: 2 * MB }, budget, false);
		const inside = judge({ peak: 29 * MB, ms: 0, growth: 0.5 * MB }, budget, false);

		expect(over.over).toBe(true);
		expect(leaking.leaking).toBe(true);
		expect(inside).toEqual({ over: false, slow: false, leaking: false });
		expect(gateExit("linux", true, [over, leaking].filter((verdict) => verdict.over || verdict.leaking).length)).toBe(1);
		expect(gateExit("linux", true, [inside].filter((verdict) => verdict.over || verdict.leaking).length)).toBe(0);
	});
});
