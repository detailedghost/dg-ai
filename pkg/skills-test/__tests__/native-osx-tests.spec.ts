import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./test-support";
import { parseWorkflow, type WorkflowJob } from "./workflow-support";

const workflow = parseWorkflow("native.yml");
const nativeJob = workflow.jobs.native as WorkflowJob;
const splitJob = workflow.jobs["native-osx-x64-tests"] as WorkflowJob & { "runs-on": string; strategy: { matrix: { project: string[] } } };
const PROJECTS = readdirSync(join(REPO_ROOT, "native", "tests")).filter((name) => name.endsWith(".Tests"));
const own = splitJob?.strategy.matrix.project ?? [];
const steps = nativeJob.steps ?? [];
const sequential = steps.find((step) => step.run?.includes("for project in tests/*.Tests"));

function projectsRunBy(script: string): string[] {
	const stub = 'dotnet() { echo "ran $*"; }\n';
	const result = Bun.spawnSync(["bash", "-c", stub + script], {
		cwd: join(REPO_ROOT, "native"),
		env: { ...process.env, OWN_JOB: own.join(" ") },
	});
	expect(result.exitCode).toBe(0);
	return [...result.stdout.toString().matchAll(/^ran test --project tests\/(\S+) -c Release$/gm)].map((m) => m[1] as string);
}

describe("the native tests on osx-x64", () => {
	test("skip only the projects that have a job", () => {
		expect(sequential?.env?.OWN_JOB?.split(" ").sort()).toEqual([...own].sort());
	});

	test("run each test project one time over all jobs", () => {
		const rest = projectsRunBy(sequential?.run ?? "exit 9");
		expect([...rest, ...own].sort()).toEqual([...PROJECTS].sort());
	});

	test("give the two largest suites a job each on the same runner", () => {
		expect([...own].sort()).toEqual(["Dg.Daemon.Tests", "Dg.Phone.Tests"]);
		for (const project of own) expect(existsSync(join(REPO_ROOT, "native", "tests", project, `${project}.csproj`))).toBe(true);
		expect(splitJob["runs-on"]).toBe("macos-15-intel");
		expect((splitJob.steps ?? []).some((step) => step.run === "dotnet test --project tests/${{ matrix.project }} -c Release")).toBe(true);
	});

	test("replace the whole solution run on that runner only", () => {
		const solution = steps.find((step) => step.run?.includes("dotnet test --solution Dg.slnx"));
		expect(solution?.if).toBe("matrix.rid != 'osx-x64'");
		expect(sequential?.if).toBe("matrix.rid == 'osx-x64'");
	});

	test("run every remaining project after one fails, and still fail the step", () => {
		const stub = 'dotnet() { echo "ran $*"; case "$*" in *Dg.Config.Tests*) return 1;; esac; }\n';
		const result = Bun.spawnSync(["bash", "-c", stub + (sequential?.run ?? "")], {
			cwd: join(REPO_ROOT, "native"),
			env: { ...process.env, OWN_JOB: own.join(" ") },
		});
		expect(result.exitCode).toBe(1);
		expect(result.stdout.toString()).toContain("tests/Dg.Routing.Tests");
	});

	test("generate the same files before the split jobs build", () => {
		const generators = (job: WorkflowJob) => (job.steps ?? []).map((step) => step.run ?? "").filter((run) => /^bun (pkg\/pages\/build|scripts\/native-(routes|completion))\.ts$/.test(run));
		expect(generators(splitJob)).toEqual(generators(nativeJob));
		expect(generators(splitJob)).toHaveLength(3);
	});
});
