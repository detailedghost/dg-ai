export const MAX_ATTEMPTS = 3;
export const NO_RUNNER_MESSAGE =
	"The job was not acquired by Runner of type hosted";

const WORKFLOW_FILE = "release.yml";
const POLL_MS = 10_000;
const TIMEOUT_MS = 10 * 60_000;

export type Run = {
	status: string;
	conclusion: string | null;
	run_attempt: number;
	head_sha: string;
	head_branch: string;
	path: string;
};

export type Job = {
	id: number;
	name: string;
	conclusion: string | null;
	runner_id: number | null;
	runner_name: string | null;
	steps?: readonly unknown[];
};

export type Annotation = { annotation_level: string; message: string };

export type Evidence = {
	run: Run;
	jobs: readonly Job[];
	totalJobs: number;
	annotations: ReadonlyMap<number, readonly Annotation[]>;
	masterSha: string;
	otherActiveRuns: number;
};

export type Decision = { retry: boolean; reason: string };

export function blockingJobs(jobs: readonly Job[]): Job[] {
	return jobs.filter(
		(job) => job.conclusion !== "success" && job.conclusion !== "skipped",
	);
}

export function neverGotRunner(
	job: Job,
	annotations: readonly Annotation[],
): boolean {
	const failures = annotations.filter((a) => a.annotation_level === "failure");
	return (
		job.conclusion === "cancelled" &&
		!job.runner_id &&
		!job.runner_name &&
		job.steps?.length === 0 &&
		failures.length > 0 &&
		failures.every((a) => a.message.startsWith(NO_RUNNER_MESSAGE))
	);
}

export function decide(evidence: Evidence): Decision {
	const { run, jobs, totalJobs, annotations, masterSha } = evidence;
	const no = (reason: string): Decision => ({ retry: false, reason });
	if (run.path !== `.github/workflows/${WORKFLOW_FILE}`) {
		return no(`run belongs to ${run.path}, not the Release workflow`);
	}
	if (run.head_branch !== "master") return no("run is not on master");
	if (run.status !== "completed" || run.conclusion !== "failure") {
		return no(`run is ${run.status} with conclusion ${run.conclusion}`);
	}
	if (run.run_attempt >= MAX_ATTEMPTS) {
		return no(`attempt ${run.run_attempt} of ${MAX_ATTEMPTS} was the last one`);
	}
	if (totalJobs !== jobs.length) {
		return no(`saw ${jobs.length} of ${totalJobs} jobs`);
	}
	const blocking = blockingJobs(jobs);
	if (blocking.length === 0) return no("no job blocks the release");
	const other = blocking.find(
		(job) => !neverGotRunner(job, annotations.get(job.id) ?? []),
	);
	if (other) {
		return no(`${other.name} did not fail for lack of a runner`);
	}
	if (run.head_sha !== masterSha) {
		return no("master moved on; the newer run releases these commits");
	}
	if (evidence.otherActiveRuns > 0) {
		return no("another Release run is active and a rerun could cancel it");
	}
	return {
		retry: true,
		reason: `no runner for: ${blocking.map((job) => job.name).join(", ")}`,
	};
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export type RetryDeps = {
	fetch: FetchFn;
	now: () => number;
	sleep: (ms: number) => Promise<void>;
};

const defaultDeps: RetryDeps = { fetch, now: Date.now, sleep: Bun.sleep };

export type RetryOptions = {
	repo: string;
	token: string;
	runId: string;
	attempt: number;
	dryRun: boolean;
};

export async function retryRelease(
	options: RetryOptions,
	deps: Partial<RetryDeps> = {},
): Promise<Decision> {
	const { fetch: fetchImpl, now, sleep } = { ...defaultDeps, ...deps };
	const { repo, token, runId, attempt, dryRun } = options;

	async function api(path: string, method = "GET"): Promise<Response> {
		const res = await fetchImpl(`https://api.github.com/repos/${repo}/${path}`, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/vnd.github+json",
			},
		});
		if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
		return res;
	}
	const read = async <T>(path: string): Promise<T> =>
		(await api(path)).json() as Promise<T>;

	const deadline = now() + TIMEOUT_MS;
	let run = await read<Run>(`actions/runs/${runId}`);
	while (run.run_attempt === attempt && run.status !== "completed") {
		if (now() > deadline) {
			throw new Error(`timed out waiting for run ${runId} to finish`);
		}
		await sleep(POLL_MS);
		run = await read<Run>(`actions/runs/${runId}`);
	}
	if (run.run_attempt !== attempt) {
		return {
			retry: false,
			reason: `attempt ${run.run_attempt} already replaced attempt ${attempt}`,
		};
	}

	const { jobs, total_count } = await read<{ jobs: Job[]; total_count: number }>(
		`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
	);
	const annotations = new Map<number, Annotation[]>();
	for (const job of blockingJobs(jobs)) {
		annotations.set(job.id, await read(`check-runs/${job.id}/annotations`));
	}
	const master = await read<{ object: { sha: string } }>(
		"git/ref/heads/master",
	);
	const recent = await read<{
		workflow_runs: { id: number; status: string; head_branch: string }[];
	}>(`actions/workflows/${WORKFLOW_FILE}/runs?per_page=50`);
	const decision = decide({
		run,
		jobs,
		totalJobs: total_count,
		annotations,
		masterSha: master.object.sha,
		otherActiveRuns: recent.workflow_runs.filter(
			(r) =>
				String(r.id) !== runId &&
				r.status !== "completed" &&
				r.head_branch === "master",
		).length,
	});
	if (decision.retry && !dryRun) {
		await api(`actions/runs/${runId}/rerun-failed-jobs`, "POST");
	}
	return decision;
}

function flag(args: string[], name: string): string | undefined {
	const index = args.indexOf(`--${name}`);
	return index === -1 ? undefined : args[index + 1];
}

async function main(args: string[]): Promise<void> {
	const { GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
	const runId = flag(args, "run") ?? "";
	const attempt = Number(flag(args, "attempt"));
	if (!GITHUB_REPOSITORY || !GITHUB_TOKEN) {
		throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN are required");
	}
	if (!/^\d+$/.test(runId) || !Number.isInteger(attempt) || attempt < 1) {
		throw new Error(
			"usage: release-retry.ts --run ID --attempt N [--dry-run]",
		);
	}
	const dryRun = args.includes("--dry-run");
	const decision = await retryRelease({
		repo: GITHUB_REPOSITORY,
		token: GITHUB_TOKEN,
		runId,
		attempt,
		dryRun,
	});
	const verb = !decision.retry ? "No retry" : dryRun ? "Would retry" : "Retrying";
	console.log(`${verb}: ${decision.reason}`);
}

if (import.meta.main) await main(process.argv.slice(2));
