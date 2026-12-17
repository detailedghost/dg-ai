import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { median, overBudget } from "../../../scripts/native-ram-budget";
import { makeTempDir, removeTempDirs, REPO_ROOT } from "./test-support";
import { parseWorkflow } from "./workflow-support";

const SCRIPT = join(REPO_ROOT, "scripts", "native-ram-budget.ts");

afterEach(removeTempDirs);

describe("native ram budget", () => {
	test("a failed RSS gate still publishes its measurements for the base comparison", () => {
		const steps = parseWorkflow("native.yml").jobs.native.steps ?? [];
		const gate = steps.find((step) =>
			step.run?.includes("scripts/native-ram-budget.ts"),
		);
		const upload = steps.find(
			(step) =>
				step.with?.name === "native-budget-measurements-${{ matrix.rid }}",
		);
		expect(gate?.run).toContain("--gate");
		expect(gate).not.toHaveProperty("continue-on-error");
		expect(upload?.if).toContain("success() || failure()");
		expect(upload?.with?.path).toBe("native-measurements/*.json");
	});

	test("takes the upper middle value as the p50 for an even count", () => {
		expect(median([40, 10, 30, 20])).toBe(30);
	});

	test("reports a measured case that has no budget entry", () => {
		const failures = overBudget({ version: { p50Ms: 1 }, extra: { p50Ms: 1 } }, { version: { p50Ms: 5 } });
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("extra");
		expect(failures[0]).toContain("no budget");
	});

	test("exits with a usage error when the budget file is missing", () => {
		const dir = makeTempDir("native-ram-");
		mkdirSync(dir, { recursive: true });
		const fake = join(dir, "dg");
		writeFileSync(fake, "#!/bin/sh\necho 1\n", { mode: 0o755 });
		const proc = Bun.spawnSync(["bun", SCRIPT, "--dg", fake, "--rid", "no-such-rid", "--gate", "--runs", "1"], {
			env: { ...process.env, NO_COLOR: "1" },
		});
		expect(proc.exitCode).toBe(process.platform === "linux" ? 2 : 0);
		if (process.platform !== "linux") return;
		expect(proc.stderr.toString()).toContain("native-ram-no-such-rid.json");
	});
});
