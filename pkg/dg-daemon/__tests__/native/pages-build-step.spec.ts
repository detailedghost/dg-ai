import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Step = { name?: string; run?: string };
type Job = { steps?: Step[] };

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const PAGES = "bun pkg/pages/build.ts";
const DOTNET = /\bdotnet (build|test|publish|run|msbuild)\b/;

const read = (...parts: string[]): string => readFileSync(join(ROOT, ...parts), "utf8");
const jobsOf = (workflow: string): Record<string, Job> => (Bun.YAML.parse(read(".github", "workflows", workflow)) as { jobs: Record<string, Job> }).jobs;
const runsOf = (job: Job): string[] => (job.steps ?? []).map((step) => step.run ?? "");

describe("every job that builds Dg.Daemon builds the page files first", () => {
	for (const workflow of ["native.yml", "release.yml"]) {
		it(`${workflow}: each job that runs dotnet runs ${PAGES} once before its first dotnet step and after its Bun install`, () => {
			const builders = Object.entries(jobsOf(workflow)).filter(([, job]) => runsOf(job).some((run) => DOTNET.test(run)));

			expect(builders.length).toBeGreaterThan(0);
			for (const [name, job] of builders) {
				const runs = runsOf(job);
				const pagesAt = runs.findIndex((run) => run.includes(PAGES));
				const dotnetAt = runs.findIndex((run) => DOTNET.test(run));
				const installAt = runs.findIndex((run) => run.includes("bun install"));

				expect(pagesAt, `${workflow} job ${name} lacks the page build`).toBeGreaterThan(-1);
				expect(pagesAt, `${workflow} job ${name} builds the pages after dotnet`).toBeLessThan(dotnetAt);
				expect(pagesAt, `${workflow} job ${name} builds the pages before the Bun install`).toBeGreaterThan(installAt);
				expect(runs.filter((run) => run.includes(PAGES)), `${workflow} job ${name}`).toHaveLength(1);
			}
		});
	}

	it("budgets.yml: each job that runs dotnet runs the page build first", () => {
		for (const [name, job] of Object.entries(jobsOf("budgets.yml"))) {
			const runs = runsOf(job);
			const dotnetAt = runs.findIndex((run) => DOTNET.test(run));
			if (dotnetAt < 0) continue;
			const pagesAt = runs.findIndex((run) => run.includes(PAGES));
			expect(pagesAt, `budgets.yml job ${name} has no page build`).toBeGreaterThan(-1);
			expect(pagesAt, `budgets.yml job ${name} builds the pages after dotnet`).toBeLessThan(dotnetAt);
		}
	});

	for (const script of ["native-daemon-parity.ts", "native-ram-budget.ts"]) {
		it(`scripts/${script} runs ${PAGES} from the repo root before it lays out or runs a native dg`, () => {
			const text = read("scripts", script);

			expect(/(Bun\.spawn|Bun\.spawnSync|spawnSync)\([^)]*pages[^)]*build\.ts/s.test(text), `${script} never spawns the page build`).toBe(true);
			expect(text.includes("cwd: ROOT"), `${script} must run the page build from the repo root`).toBe(true);
		});
	}
});
