import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Flat = Record<string, number>;
export type Increase = { budget: string; old: number; next: number; reason: string };
export type Lowered = { budget: string; old: number; next: number };
export type RatchetResult = {
	failures: string[];
	warnings: string[];
	lowered: Lowered[];
};
export type Row = {
	budget: string;
	base: number | null;
	budgetValue: number;
	measured: number | null;
};

const DEFAULT_SLACK_PCT = 5;
const BUDGET_FILES = [
	"scripts/ram-budgets.json",
	"scripts/lean-budgets.json",
	"scripts/skill-token-budgets.json",
];
const BUDGET_DIRS = ["native/budgets", "native/bench/Dg.Bench/budgets"];
const INCREASE_LINE =
	/^Budget-Increase:[ \t]+(\S.*?)[ \t]+(-?\d+(?:\.\d+)?)[ \t]+->[ \t]+(-?\d+(?:\.\d+)?)[ \t]+because[ \t]+(\S.*?)[ \t]*$/;
const REMOVAL_LINE = /^Budget-Removal:[ \t]+(\S.*?)[ \t]+because[ \t]+\S.*$/;

export function flatten(prefix: string, value: unknown, path = ""): Flat {
	if (typeof value === "number") return { [`${prefix}:${path}`]: value };
	if (value === null || typeof value !== "object") return {};
	const out: Flat = {};
	for (const [key, child] of Object.entries(value))
		Object.assign(out, flatten(prefix, child, path ? `${path}/${key}` : key));
	return out;
}

export function parseIncreases(prBody: string): Increase[] {
	const out: Increase[] = [];
	for (const raw of prBody.split(/\r?\n/)) {
		const m = INCREASE_LINE.exec(raw);
		if (m)
			out.push({ budget: m[1], old: Number(m[2]), next: Number(m[3]), reason: m[4] });
	}
	return out;
}

export function parseRemovals(prBody: string): string[] {
	const out: string[] = [];
	for (const raw of prBody.split(/\r?\n/)) {
		const m = REMOVAL_LINE.exec(raw.trimEnd());
		if (m) out.push(m[1]);
	}
	return out;
}

function floorSignificant(value: number): number {
	if (value >= 100) return Math.floor(value);
	const scale = 10 ** (2 - Math.floor(Math.log10(value)));
	return Math.floor(value * scale) / scale;
}

/** The step of a memory limit: 10 MB, in the unit of the budget. */
function memoryStep(name: string): number | undefined {
	const last = name.slice(name.lastIndexOf("/") + 1);
	if (last === "peakMB") return 10;
	if (last === "peakRssBytes") return 10_000_000;
	return undefined;
}

function lowerTarget(name: string, limit: number, value: number, slackPct: number): number | undefined {
	if (value <= 0 || isCeiling(name)) return undefined;
	if ((limit - value) * 100 <= slackPct * value) return undefined;
	const withSlack = value * (1 + slackPct / 100);
	const step = memoryStep(name);
	const next = step === undefined ? floorSignificant(withSlack) : Math.ceil(withSlack / step) * step;
	return next < limit ? next : undefined;
}

/** True for a latency or memory-growth budget, which gates overruns only. */
function isCeiling(name: string): boolean {
	const last = name.slice(name.lastIndexOf("/") + 1);
	return /latency/i.test(name) || /^(ms|p\d+)$/i.test(last) || /ms(budget)?$/i.test(last) || /^growthMB$/i.test(last);
}

export function ratchet(input: {
	budgets: Flat;
	measured: Flat;
	prBody: string;
	slackPct?: number;
	baseBudgets?: Flat;
}): RatchetResult {
	const slackPct = input.slackPct ?? DEFAULT_SLACK_PCT;
	const increases = parseIncreases(input.prBody);
	const removals = parseRemovals(input.prBody);
	const failures: string[] = [];
	const warnings: string[] = [];
	const lowered: Lowered[] = [];

	for (const [budget, limit] of Object.entries(input.budgets)) {
		const base = input.baseBudgets?.[budget];
		if (base !== undefined && limit < base) lowered.push({ budget, old: base, next: limit });
		if (base !== undefined && limit > base) {
			const ok = increases.some(
				(i) => i.budget === budget && i.old === base && i.next === limit,
			);
			if (!ok)
				failures.push(
					`${budget}: budget raised ${base} -> ${limit} without a matching "Budget-Increase: ${budget} ${base} -> ${limit} because <reason>" line in the PR body`,
				);
		}

		const step = memoryStep(budget);
		if (step !== undefined && limit % step !== 0)
			failures.push(`${budget}: a memory limit must be a multiple of 10 MB, not ${limit}`);
		if (step !== undefined && base !== undefined && limit > (Math.floor(base / step) + 1) * step)
			failures.push(`${budget}: raise a memory limit one 10 MB step at a time, not ${base} -> ${limit}`);

		const value = input.measured[budget];
		if (value === undefined) {
			warnings.push(`${budget}: no measurement, skipped`);
			continue;
		}
		if (value > limit) {
			failures.push(
				`${budget}: measured ${value} is over the budget ${limit}; fix the regression or raise the budget with a Budget-Increase line`,
			);
			continue;
		}
		const next = lowerTarget(budget, limit, value, slackPct);
		if (next !== undefined)
			warnings.push(
				`${budget}: measured ${value} leaves more than ${slackPct}% slack under the budget ${limit}; lower the budget to ${next}`,
			);
	}

	for (const budget of Object.keys(input.baseBudgets ?? {}))
		if (!(budget in input.budgets) && !removals.includes(budget))
			failures.push(
				`${budget}: budget removed without a matching "Budget-Removal: ${budget} because <reason>" line in the PR body`,
			);

	for (const i of increases)
		if (!(i.budget in input.budgets))
			warnings.push(`${i.budget}: Budget-Increase line names an unknown budget`);

	return { failures, warnings, lowered };
}

export function lowerTree(input: {
	prefix: string;
	tree: unknown;
	measured: Flat;
	slackPct?: number;
}): { tree: unknown; lowered: Lowered[] } {
	const slackPct = input.slackPct ?? DEFAULT_SLACK_PCT;
	const lowered: Lowered[] = [];
	const walk = (node: unknown, path: string): unknown => {
		if (typeof node === "number") {
			const budget = `${input.prefix}:${path}`;
			const value = input.measured[budget];
			const next = value === undefined ? undefined : lowerTarget(budget, node, value, slackPct);
			if (next === undefined) return node;
			lowered.push({ budget, old: node, next });
			return next;
		}
		if (node === null || typeof node !== "object") return node;
		if (Array.isArray(node)) return node;
		const out: Record<string, unknown> = {};
		for (const [key, child] of Object.entries(node))
			out[key] = walk(child, path ? `${path}/${key}` : key);
		return out;
	};
	return { tree: walk(input.tree, ""), lowered };
}

export function lowerBudgets(input: {
	root: string;
	measuredDir: string;
	slackPct?: number;
}): Lowered[] {
	const all: Lowered[] = [];
	const paths = new Set([...BUDGET_FILES, ...discoverBudgetFiles(input.root)]);
	for (const path of paths) {
		const abs = join(input.root, path);
		const measuredPath = join(input.measuredDir, basename(path));
		if (!existsSync(abs) || !existsSync(measuredPath)) continue;
		const prefix = prefixOf(path);
		const measured = flatten(prefix, JSON.parse(readFileSync(measuredPath, "utf8")));
		const { tree, lowered } = lowerTree({
			prefix,
			tree: JSON.parse(readFileSync(abs, "utf8")),
			measured,
			slackPct: input.slackPct,
		});
		if (lowered.length === 0) continue;
		writeFileSync(abs, `${JSON.stringify(tree, null, "\t")}\n`);
		all.push(...lowered);
	}
	return all;
}

export function renderLowered(lowered: Lowered[]): string {
	const lines = ["| Budget | Old | New |", "| --- | ---: | ---: |"];
	for (const l of lowered) lines.push(`| ${l.budget} | ${l.old} | ${l.next} |`);
	return `${lines.join("\n")}\n`;
}

export function discoverBudgetFiles(root: string): string[] {
	const found = BUDGET_FILES.filter((p) => existsSync(join(root, p)));
	for (const dir of BUDGET_DIRS) {
		const abs = join(root, dir);
		if (!existsSync(abs)) continue;
		for (const name of readdirSync(abs).sort())
			if (name.endsWith(".json")) found.push(`${dir}/${name}`);
	}
	return found;
}

function prefixOf(path: string): string {
	return basename(path, ".json");
}

export function run(input: {
	root: string;
	measuredDir: string;
	prBody: string;
	readBase: (path: string) => string | null;
}): RatchetResult & { rows: Row[] } {
	const budgets: Flat = {};
	const baseBudgets: Flat = {};
	const measured: Flat = {};
	const paths = new Set([...BUDGET_FILES, ...discoverBudgetFiles(input.root)]);
	for (const path of paths) {
		const prefix = prefixOf(path);
		if (existsSync(join(input.root, path)))
			Object.assign(
				budgets,
				flatten(prefix, JSON.parse(readFileSync(join(input.root, path), "utf8"))),
			);
		const base = input.readBase(path);
		if (base !== null) Object.assign(baseBudgets, flatten(prefix, JSON.parse(base)));
		const measuredPath = join(input.measuredDir, basename(path));
		if (existsSync(measuredPath))
			Object.assign(measured, flatten(prefix, JSON.parse(readFileSync(measuredPath, "utf8"))));
	}
	const result = ratchet({ budgets, baseBudgets, measured, prBody: input.prBody });
	const rows = Object.entries(budgets).map(([budget, budgetValue]) => ({
		budget,
		base: baseBudgets[budget] ?? null,
		budgetValue,
		measured: measured[budget] ?? null,
	}));
	return { ...result, rows };
}

export function renderReport(
	result: RatchetResult & { rows: Row[] },
	growth: string,
): string {
	const status = result.failures.length === 0 ? "passing" : "failing";
	const lines = [`### Budget ratchet: ${status}`, ""];
	if (result.failures.length > 0) {
		lines.push(...result.failures.map((f) => `- FAIL ${f}`), "");
	}
	if (result.warnings.length > 0) {
		lines.push(...result.warnings.map((w) => `- warn ${w}`), "");
	}
	lines.push("| Budget | Base | Budget now | Measured |", "| --- | ---: | ---: | ---: |");
	for (const r of result.rows)
		lines.push(`| ${r.budget} | ${r.base ?? "new"} | ${r.budgetValue} | ${r.measured ?? "none"} |`);
	if (growth.trim() !== "") lines.push("", "#### Module growth", "", "```", growth.trim(), "```");
	return `${lines.join("\n")}\n`;
}

function readBaseFrom(root: string, ref: string): (path: string) => string | null {
	return (path) => {
		const r = spawnSync("git", ["show", `${ref}:${path}`], { cwd: root, encoding: "utf8" });
		return r.status === 0 ? r.stdout : null;
	};
}

function flag(name: string): string | undefined {
	const i = process.argv.indexOf(name);
	return i === -1 ? undefined : process.argv[i + 1];
}

export function runLower(input: { root: string; measuredDir: string; loweredPath?: string }): Lowered[] {
	const lowered = lowerBudgets({ root: input.root, measuredDir: input.measuredDir });
	if (input.loweredPath) writeFileSync(input.loweredPath, lowered.length === 0 ? "" : renderLowered(lowered));
	return lowered;
}

if (import.meta.main && process.argv.includes("--lower")) {
	const lowered = runLower({
		root: process.cwd(),
		measuredDir: flag("--measured") ?? "budget-measurements",
		loweredPath: flag("--lowered"),
	});
	console.log(lowered.length === 0 ? "No budget has more than the slack; nothing to lower." : renderLowered(lowered));
} else if (import.meta.main) {
	const root = process.cwd();
	const baseRef = flag("--base-ref") ?? process.env.BASE_SHA;
	const growthPath = flag("--growth");
	const result = run({
		root,
		measuredDir: flag("--measured") ?? "budget-measurements",
		prBody: process.env.PR_BODY ?? "",
		readBase: baseRef ? readBaseFrom(root, baseRef) : () => null,
	});
	if (process.env.NATIVE_MEASUREMENTS_OUTCOME === "failure")
		result.failures.push("Could not collect native measurements. Check the native download step.");
	const growth =
		growthPath && existsSync(growthPath) ? readFileSync(growthPath, "utf8") : "";
	const report = renderReport(result, growth);
	const reportPath = flag("--report");
	if (reportPath) writeFileSync(reportPath, report);
	console.log(report);
	if (process.env.GITHUB_ACTIONS === "true")
		for (const failure of result.failures) console.log(`::error title=Budget ratchet::${failure}`);
	process.exit(result.failures.length === 0 ? 0 : 1);
}
