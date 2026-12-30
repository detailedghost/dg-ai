import { describe, expect, test } from "bun:test";
import {
	type Annotation,
	decide,
	type Evidence,
	type Job,
	NO_RUNNER_MESSAGE,
	retryRelease,
} from "../../../scripts/release-retry";

const SHA = "a".repeat(40);
const RUN_PATH = ".github/workflows/release.yml";

const failure = (message: string): Annotation => ({
	annotation_level: "failure",
	message,
});
const unacquired = failure(`${NO_RUNNER_MESSAGE} even after multiple attempts`);
const capacity: Annotation = {
	annotation_level: "notice",
	message: "Due to capacity constraints, jobs may queue longer.",
};

const job = (id: number, over: Partial<Job> = {}): Job => ({
	id,
	name: `job-${id}`,
	conclusion: "success",
	runner_id: 7,
	runner_name: "GitHub Actions 7",
	steps: [{}],
	...over,
});
const stranded = (id: number, over: Partial<Job> = {}) =>
	job(id, {
		conclusion: "cancelled",
		runner_id: 0,
		runner_name: "",
		steps: [],
		...over,
	});
const skipped = job(9, {
	conclusion: "skipped",
	runner_id: null,
	runner_name: null,
	steps: [],
});

type Over = Partial<Omit<Evidence, "run">> & { run?: Partial<Evidence["run"]> };

function evidence(over: Over = {}): Evidence {
	const jobs = over.jobs ?? [job(1), stranded(2), skipped];
	return {
		jobs,
		totalJobs: jobs.length,
		annotations: new Map([[2, [unacquired, capacity]]]),
		masterSha: SHA,
		otherActiveRuns: 0,
		...over,
		run: {
			status: "completed",
			conclusion: "failure",
			run_attempt: 1,
			head_sha: SHA,
			head_branch: "master",
			path: RUN_PATH,
			...over.run,
		},
	};
}

describe("release retry decision", () => {
	test("retries when the only blocking job never got a runner", () => {
		expect(decide(evidence())).toEqual({
			retry: true,
			reason: "no runner for: job-2",
		});
	});

	test.each([1, 2])("retries attempt %i", (run_attempt) => {
		expect(decide(evidence({ run: { run_attempt } })).retry).toBe(true);
	});

	test.each([3, 4])("stops at attempt %i", (run_attempt) => {
		expect(decide(evidence({ run: { run_attempt } })).retry).toBe(false);
	});

	test("never retries a real failure", () => {
		const jobs = [job(2, { conclusion: "failure" })];
		const annotations = new Map([[2, [failure("Process completed with exit code 1.")]]]);

		expect(decide(evidence({ jobs, annotations })).retry).toBe(false);
	});

	test("never retries when a real failure sits beside a stranded job", () => {
		const jobs = [stranded(2), job(3, { conclusion: "failure" })];

		expect(decide(evidence({ jobs }))).toEqual({
			retry: false,
			reason: "job-3 did not fail for lack of a runner",
		});
	});

	test("never retries a run a person canceled", () => {
		expect(decide(evidence({ run: { conclusion: "cancelled" } })).retry).toBe(false);
	});

	test("never retries a queued job a person canceled", () => {
		const annotations = new Map([[2, [failure("The run was canceled by @someone.")]]]);

		expect(decide(evidence({ annotations })).retry).toBe(false);
	});

	test("never retries when a person cancel joins the runner message", () => {
		const annotations = new Map([
			[2, [unacquired, failure("The run was canceled by @someone.")]],
		]);

		expect(decide(evidence({ annotations })).retry).toBe(false);
	});

	test.each([
		["no annotation", stranded(2), []],
		["only a notice", stranded(2), [capacity]],
		["a runner id", stranded(2, { runner_id: 5 }), [unacquired]],
		["a runner name", stranded(2, { runner_name: "x" }), [unacquired]],
		["a step", stranded(2, { steps: [{}] }), [unacquired]],
		["no steps field", stranded(2, { steps: undefined }), [unacquired]],
		["a timeout", stranded(2, { conclusion: "timed_out" }), [unacquired]],
		["no conclusion", stranded(2, { conclusion: null }), [unacquired]],
	])("never retries a job with %s", (_, candidate, found) => {
		const decision = decide(
			evidence({ jobs: [candidate], annotations: new Map([[2, found]]) }),
		);

		expect(decision.retry).toBe(false);
	});

	test.each([
		["nothing blocks", { jobs: [job(1), skipped] }],
		["jobs are missing from the page", { totalJobs: 101 }],
		["master moved on", { masterSha: "b".repeat(40) }],
		["another release is active", { otherActiveRuns: 1 }],
		["the run is still going", { run: { status: "in_progress", conclusion: null } }],
		["the run is another workflow", { run: { path: ".github/workflows/native.yml" } }],
		["the run is on another branch", { run: { head_branch: "feature" } }],
	] as [string, Over][])("does not retry when %s", (_, over) => {
		expect(decide(evidence(over)).retry).toBe(false);
	});
});

describe("release retry against the API", () => {
	function api(
		runs: Partial<Evidence["run"]>[],
		active: number[] = [],
		branch = "master",
	) {
		const posts: string[] = [];
		let reads = 0;
		const fetch = async (url: string, init: RequestInit) => {
			const path = url.replace("https://api.github.com/repos/o/r/", "");
			if (init.method === "POST") {
				posts.push(path);
				return new Response("{}", { status: 201 });
			}
			if (path === "actions/runs/5") {
				const run = runs[Math.min(reads++, runs.length - 1)];
				return Response.json(evidence({ run }).run);
			}
			if (path.startsWith("actions/runs/5/attempts/1/jobs")) {
				return Response.json({ total_count: 1, jobs: [stranded(2)] });
			}
			if (path === "check-runs/2/annotations") return Response.json([unacquired]);
			if (path === "git/ref/heads/master") return Response.json({ object: { sha: SHA } });
			if (path.startsWith("actions/workflows/release.yml/runs")) {
				return Response.json({
					workflow_runs: [
						{ id: 5, status: "completed", head_branch: "master" },
						...active.map((id) => ({
							id,
							status: "pending",
							head_branch: branch,
						})),
					],
				});
			}
			return new Response("", { status: 404 });
		};
		return { fetch, posts };
	}

	const options = { repo: "o/r", token: "t", runId: "5", attempt: 1, dryRun: false };
	const sleep = async () => {};

	test("waits for the run to finish, then reruns its failed jobs once", async () => {
		const { fetch, posts } = api([{ status: "in_progress", conclusion: null }, {}]);

		const decision = await retryRelease(options, { fetch, sleep });

		expect(decision.retry).toBe(true);
		expect(posts).toEqual(["actions/runs/5/rerun-failed-jobs"]);
	});

	test("a dry run posts nothing", async () => {
		const { fetch, posts } = api([{}]);

		const decision = await retryRelease({ ...options, dryRun: true }, { fetch, sleep });

		expect(decision.retry).toBe(true);
		expect(posts).toEqual([]);
	});

	test("does nothing once a newer attempt exists", async () => {
		const { fetch, posts } = api([{ run_attempt: 2 }]);

		expect((await retryRelease(options, { fetch, sleep })).retry).toBe(false);
		expect(posts).toEqual([]);
	});

	test("does not rerun while another release is pending", async () => {
		const { fetch, posts } = api([{}], [6]);

		expect((await retryRelease(options, { fetch, sleep })).retry).toBe(false);
		expect(posts).toEqual([]);
	});

	test("a branch dry run does not block the retry", async () => {
		const { fetch } = api([{}], [6], "feature");

		expect((await retryRelease(options, { fetch, sleep })).retry).toBe(true);
	});

	test("gives up if the run never finishes", async () => {
		const { fetch, posts } = api([{ status: "in_progress" }]);
		let time = 0;
		const now = () => (time += 60_000);

		await expect(retryRelease(options, { fetch, sleep, now })).rejects.toThrow("timed out");
		expect(posts).toEqual([]);
	});
});
