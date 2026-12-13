import { THRASH_REVIEW_HEADING_PREFIX } from "@dg/common";
import { THRASH_REVIEW_MARKER } from "../thrash/constants";
import type { ShellTag } from "../utils/git";
import { makeBinPreflightTag } from "./preflight";
import {
	accountName,
	type CiFailure,
	COPILOT_BOT_NAME,
	type CreateIssueInput,
	type CreatePullRequestInput,
	checkAuthStatus,
	deriveHostFromUrl,
	extractNumberFromUrl,
	flattenPaginated,
	hostnameFlags,
	type Issue,
	isAlreadyExistsError,
	isCliErrorContaining,
	isNotFoundError,
	type ListIssuesOptions,
	type ListPullRequestsOptions,
	type ListUnresolvedThreadsOptions,
	normalizeIssueStateFilter,
	normalizePrStateFilter,
	type PostedReview,
	type PostReviewInput,
	type Provider,
	isFileComment,
	ProviderError,
	type PrRef,
	type PrState,
	type PrStateFilter,
	type PullRequest,
	type RepoInfo,
	type RepoRef,
	type ReviewComment,
	type ReviewCommentInput,
	type ReviewSummary,
	type ReviewThread,
	type ReviewVerdict,
	truncateLogExcerpt,
} from "./types";

const PR_JSON_FIELDS = "number,title,url,state,headRefName,baseRefName,body,mergedAt,headRefOid";
const PAGE_SIZE = 100;
const MAX_LIST_PAGES = 50;
const DEFAULT_HOST = "github.com";

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

export function resolveGhBin(): string {
	return process.env.GH_BIN ?? "gh";
}

function repoFlags(repo?: RepoRef): string[] {
	if (!repo) return [];
	const path = `${repo.owner}/${repo.repo}`;
	return repo.host && repo.host !== DEFAULT_HOST ? ["-R", `${repo.host}/${path}`] : ["-R", path];
}

function repoSlug(repo?: RepoRef): string {
	if (!repo) return "";
	const path = `${repo.owner}/${repo.repo}`;
	return repo.host && repo.host !== DEFAULT_HOST ? `${repo.host}/${path}` : path;
}

function ownerRepoPath(repo?: RepoRef): string {
	return repo ? `${repo.owner}/${repo.repo}` : "{owner}/{repo}";
}

function apiHostFlags(repo?: RepoRef): string[] {
	return hostnameFlags(repo, DEFAULT_HOST);
}

function isNoPrError(err: unknown): boolean {
	return isCliErrorContaining(err, "no pull requests found");
}

function normalizeGhPr(raw: Record<string, unknown>): PullRequest {
	const state = raw.state as PrState;
	return {
		number: raw.number as number,
		title: raw.title as string,
		url: raw.url as string,
		state,
		headRefName: raw.headRefName as string,
		baseRefName: raw.baseRefName as string,
		headSha: raw.headRefOid as string | undefined,
		body: (raw.body as string) ?? "",
		mergedAt: (raw.mergedAt as string | null) ?? null,
		merged: state === "MERGED",
	};
}

function restPrState(rawState: string | undefined, mergedAt: string | null): PrState {
	if (mergedAt !== null) return "MERGED";
	return rawState === "closed" ? "CLOSED" : "OPEN";
}

/** Maps `gh api repos/{owner}/{repo}/pulls` REST payloads (snake_case, no computed state) onto the normalized DTO. */
function normalizeGhPrRest(raw: Record<string, unknown>): PullRequest {
	const rawState = raw.state as string | undefined;
	const mergedAt = (raw.merged_at as string | null) ?? null;
	const state = restPrState(rawState, mergedAt);
	const head = raw.head as Record<string, unknown> | undefined;
	const base = raw.base as Record<string, unknown> | undefined;
	return {
		number: raw.number as number,
		title: raw.title as string,
		url: (raw.html_url as string) ?? "",
		state,
		headRefName: (head?.ref as string) ?? "",
		baseRefName: (base?.ref as string) ?? "",
		headSha: head?.sha as string | undefined,
		body: (raw.body as string) ?? "",
		mergedAt,
		merged: mergedAt !== null,
	};
}

function extractPrNumber(url: string): number {
	return extractNumberFromUrl(url, /\/pull\/(\d+)/, "gh pr create");
}

async function repoInfo(tag: ShellTag, repo?: RepoRef): Promise<RepoInfo> {
	const result = await tag`repo view ${repoSlug(repo)} --json owner,name,defaultBranchRef,url`;
	const raw = JSON.parse(result.stdout.toString());
	return {
		host: deriveHostFromUrl(raw.url) ?? repo?.host ?? DEFAULT_HOST,
		owner: raw.owner?.login ?? repo?.owner ?? "",
		repo: raw.name ?? repo?.repo ?? "",
		defaultBranch: raw.defaultBranchRef?.name ?? "",
	};
}

async function currentPullRequest(tag: ShellTag, repo?: RepoRef): Promise<PullRequest | null> {
	try {
		const result = await tag`pr view ${repoFlags(repo)} --json ${PR_JSON_FIELDS}`;
		return normalizeGhPr(JSON.parse(result.stdout.toString()));
	} catch (err) {
		if (isNoPrError(err)) return null;
		throw err;
	}
}

async function viewPullRequest(tag: ShellTag, ref: PrRef): Promise<PullRequest> {
	const result = await tag`pr view ${String(ref.number)} ${repoFlags(ref.repo)} --json ${PR_JSON_FIELDS}`;
	return normalizeGhPr(JSON.parse(result.stdout.toString()));
}

async function createPullRequest(tag: ShellTag, input: CreatePullRequestInput, repo?: RepoRef): Promise<PullRequest> {
	const draftFlags = input.draft ? ["--draft"] : [];
	const result = await tag.withInput(
		input.body,
	)`pr create ${draftFlags} --title ${input.title} --base ${input.base} --head ${input.head} --body-file - ${repoFlags(repo)}`;
	const number = extractPrNumber(result.stdout.toString().trim());
	return viewPullRequest(tag, { number, repo });
}

function normalizeGhIssue(raw: Record<string, unknown>): Issue {
	const labels = Array.isArray(raw.labels)
		? raw.labels.map((label) =>
				typeof label === "string" ? label : String((label as Record<string, unknown>).name ?? ""),
			)
		: [];
	return {
		number: raw.number as number,
		title: raw.title as string,
		url: (raw.url as string) ?? "",
		state: raw.state === "CLOSED" ? "CLOSED" : "OPEN",
		body: (raw.body as string) ?? "",
		labels: labels.filter(Boolean),
		createdAt: (raw.createdAt as string) ?? "",
		commentCount: Array.isArray(raw.comments) ? raw.comments.length : Number(raw.comments ?? 0),
	};
}

const ISSUE_JSON_FIELDS = "number,title,url,state,body,labels,createdAt,comments";

const GH_ISSUE_STATES = { ALL: "all", CLOSED: "closed", OPEN: "open" } as const;

function issueStateFlags(opts?: ListIssuesOptions): string[] {
	return ["--state", GH_ISSUE_STATES[normalizeIssueStateFilter(opts?.state)]];
}

async function listIssues(tag: ShellTag, opts?: ListIssuesOptions, repo?: RepoRef): Promise<Issue[]> {
	const limit = opts?.limit ?? 100;
	const labelFlags = opts?.label ? ["--label", opts.label] : [];
	const result =
		await tag`issue list ${issueStateFlags(opts)} --limit ${String(limit)} --json ${ISSUE_JSON_FIELDS} ${labelFlags} ${repoFlags(repo)}`;
	const raw = JSON.parse(result.stdout.toString());
	return (Array.isArray(raw) ? raw : []).map(normalizeGhIssue).slice(0, limit);
}

async function viewIssue(tag: ShellTag, number: number, repo?: RepoRef): Promise<Issue> {
	const result = await tag`issue view ${String(number)} --json ${ISSUE_JSON_FIELDS} ${repoFlags(repo)}`;
	return normalizeGhIssue(JSON.parse(result.stdout.toString()));
}

function extractIssueNumber(url: string): number {
	return extractNumberFromUrl(url, /\/issues\/(\d+)(?:[/?#]|$)/, "gh issue create");
}

async function createIssue(tag: ShellTag, input: CreateIssueInput, repo?: RepoRef): Promise<Issue> {
	const labelFlags = (input.labels ?? []).flatMap((l) => ["--label", l]);
	const assigneeFlags = (input.assignees ?? []).flatMap((a) => ["--assignee", a]);
	const result = await tag.withInput(
		input.body ?? "",
	)`issue create --title ${input.title} --body-file - ${labelFlags} ${assigneeFlags} ${repoFlags(repo)}`;
	const number = extractIssueNumber(result.stdout.toString().trim());
	return viewIssue(tag, number, repo);
}

async function addLabelsToIssue(tag: ShellTag, number: number, labels: string[], repo?: RepoRef): Promise<Issue> {
	const labelFlags = labels.flatMap((l) => ["--add-label", l]);
	await tag`issue edit ${String(number)} ${labelFlags} ${repoFlags(repo)}`;
	return viewIssue(tag, number, repo);
}

/** No `--force`: that flag recolors an existing label on every call, a destructive side effect on shared repo state. */
async function ensureLabel(tag: ShellTag, name: string, repo?: RepoRef): Promise<void> {
	try {
		await tag`label create ${name} ${repoFlags(repo)}`;
	} catch (err) {
		if (!isAlreadyExistsError(err)) throw err;
	}
}

async function tryGetCurrentPrNumber(tag: ShellTag, repo?: RepoRef): Promise<number | undefined> {
	try {
		const result = await tag`pr view ${repoFlags(repo)} --json number`;
		const text = result.stdout.toString().trim();
		if (!text) return undefined;
		const parsed = JSON.parse(text);
		return typeof parsed.number === "number" ? parsed.number : undefined;
	} catch (err) {
		if (isNoPrError(err)) {
			throw new ProviderError("NO_CURRENT_PR", "no pull request found for the current branch");
		}
		throw err;
	}
}

function normalizeGhThread(node: {
	id: string;
	isResolved?: boolean;
	resolvedBy?: { login?: string } | null;
	path?: string | null;
	line?: number | null;
	originalLine?: number | null;
	isOutdated?: boolean;
	diffSide?: string | null;
	comments?: {
		nodes?: Array<{
			databaseId: number;
			author?: { login?: string };
			body?: string;
			createdAt?: string;
			diffHunk?: string | null;
		}>;
		pageInfo?: { hasNextPage?: boolean };
	};
}): ReviewThread {
	const comments: ReviewComment[] = (node.comments?.nodes ?? []).map((c) => ({
		id: String(c.databaseId),
		author: c.author?.login ?? "",
		body: c.body ?? "",
		createdAt: c.createdAt ?? "",
		diffHunk: c.diffHunk ?? "",
	}));
	return {
		threadId: node.id,
		resolved: Boolean(node.isResolved),
		resolvedBy: node.resolvedBy?.login,
		comments,
		commentId: comments[0]?.id,
		path: node.path ?? "",
		line: node.line ?? null,
		originalLine: node.originalLine ?? null,
		outdated: node.isOutdated ?? (node.line == null && node.originalLine != null),
		side: node.diffSide === "LEFT" || node.diffSide === "RIGHT" ? node.diffSide : undefined,
	};
}

const LIST_THREADS_QUERY =
	"query($owner:String!,$repo:String!,$number:Int!,$after:String){repository(owner:$owner,name:$repo){" +
	"pullRequest(number:$number){reviewThreads(first:100,after:$after){nodes{id isResolved resolvedBy{login} isOutdated diffSide path line originalLine " +
	"comments(first:50){nodes{databaseId author{login} body createdAt diffHunk} pageInfo{hasNextPage}}} pageInfo{hasNextPage endCursor}}}}}";

async function listUnresolvedThreads(
	tag: ShellTag,
	opts?: ListUnresolvedThreadsOptions,
	ref?: PrRef,
): Promise<ReviewThread[]> {
	const number = ref?.number ?? (await tryGetCurrentPrNumber(tag, ref?.repo));
	if (number === undefined) {
		throw new ProviderError("NO_CURRENT_PR", "no pull request found for the current branch");
	}
	const numberFlag = ["-F", `number=${number}`];
	const ownerFlags = ref?.repo
		? ["-f", `owner=${ref.repo.owner}`, "-f", `repo=${ref.repo.repo}`]
		: ["-F", "owner={owner}", "-F", "repo={repo}"];
	const nodes: Array<Parameters<typeof normalizeGhThread>[0]> = [];
	let after: string | null = null;
	let page = 0;
	do {
		const afterFlag = after !== null ? ["-f", `after=${after}`] : [];
		const result =
			await tag`api graphql -f query=${LIST_THREADS_QUERY} ${ownerFlags} ${numberFlag} ${afterFlag} ${apiHostFlags(ref?.repo)}`;
		const parsed = JSON.parse(result.stdout.toString());
		const threadsPage = parsed?.data?.repository?.pullRequest?.reviewThreads;
		nodes.push(...(threadsPage?.nodes ?? []));
		after = threadsPage?.pageInfo?.hasNextPage ? (threadsPage.pageInfo.endCursor ?? null) : null;
		page += 1;
	} while (after !== null && page < MAX_LIST_PAGES);
	if (after !== null) {
		throw new ProviderError(
			"PAGE_LIMIT_EXCEEDED",
			`listUnresolvedThreads: exceeded ${MAX_LIST_PAGES} pages of review threads without reaching the end`,
		);
	}
	if (nodes.some((node) => node.comments?.pageInfo?.hasNextPage)) {
		throw new ProviderError(
			"PAGE_LIMIT_EXCEEDED",
			"listUnresolvedThreads: a review thread has more comments than one page can carry",
		);
	}
	const threads = nodes.map(normalizeGhThread);
	return opts?.includeResolved ? threads : threads.filter((t: ReviewThread) => !t.resolved);
}

/** GitHub review-thread node ids are globally unique, so resolving needs no repo or PR targeting. */
async function resolveThread(tag: ShellTag, threadId: string, ref?: PrRef): Promise<void> {
	const mutation = "mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{id}}}";
	await tag`api graphql -f query=${mutation} -F threadId=${threadId} ${apiHostFlags(ref?.repo)}`;
}

async function replyToThread(tag: ShellTag, thread: ReviewThread, body: string, ref?: PrRef): Promise<ReviewComment> {
	if (ref?.number === undefined) {
		throw new ProviderError("INVALID_ARGUMENT", "replyToThread requires a pull request number on GitHub");
	}
	const commentId = thread.commentId;
	if (commentId === undefined) {
		throw new ProviderError("INVALID_ARGUMENT", "replyToThread requires a thread with a root comment");
	}
	const result =
		await tag`api repos/${ownerRepoPath(ref.repo)}/pulls/${String(ref.number)}/comments/${commentId}/replies --method POST -f body=${body} ${apiHostFlags(ref.repo)}`;
	const c = JSON.parse(result.stdout.toString());
	if (c?.id === undefined || c?.body === undefined) {
		throw new ProviderError(
			"PARSE_ERROR",
			"gh api review-comment reply response is missing the expected comment shape",
		);
	}
	if (String(c.in_reply_to_id) !== commentId) {
		throw new ProviderError(
			"PARSE_ERROR",
			`gh api review-comment reply targeted ${String(c.in_reply_to_id)}, expected ${commentId}`,
		);
	}
	return {
		id: String(c.id),
		author: c.user?.login ?? "",
		body: c.body ?? "",
		createdAt: c.created_at ?? "",
		diffHunk: c.diff_hunk ?? "",
	};
}

/** Normalizes `gh api --paginate --slurp` check-runs output (an array of per-page `{check_runs}` objects) into a flat run array. */
function collectCheckRuns(raw: unknown): Array<Record<string, unknown>> {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((page) => {
		const obj = page as Record<string, unknown>;
		return Array.isArray(obj?.check_runs) ? (obj.check_runs as Array<Record<string, unknown>>) : [];
	});
}

/** Extracts the parent workflow run id from a check-run's `.../actions/runs/{runId}/job/{jobId}` details URL. */
function parseWorkflowRunId(detailsUrl: unknown): string | undefined {
	if (typeof detailsUrl !== "string") return undefined;
	const match = /\/actions\/runs\/(\d+)\/job\/\d+/.exec(detailsUrl);
	return match ? match[1] : undefined;
}

async function listCiFailures(tag: ShellTag, ref: PrRef): Promise<CiFailure[]> {
	const prResult = await tag`pr view ${String(ref.number)} ${repoFlags(ref.repo)} --json headRefOid`;
	const { headRefOid } = JSON.parse(prResult.stdout.toString());
	const listResult =
		await tag`api repos/${ownerRepoPath(ref.repo)}/commits/${headRefOid}/check-runs --method GET --paginate --slurp -F per_page=${String(PAGE_SIZE)} ${apiHostFlags(ref.repo)}`;
	const raw = JSON.parse(listResult.stdout.toString());
	const runs = collectCheckRuns(raw);
	const failing = runs.filter((r) => FAILING_CONCLUSIONS.has(r.conclusion as string));

	const results: CiFailure[] = [];
	for (const run of failing) {
		const jobId = String(run.id);
		const runId = parseWorkflowRunId(run.details_url) ?? parseWorkflowRunId(run.html_url);
		let logExcerpt = "";
		try {
			const logPath = `repos/${ownerRepoPath(ref.repo)}/actions/jobs/${jobId}/logs`;
			let logResult: Awaited<ReturnType<ShellTag>>;
			try {
				logResult = await tag`api ${logPath} --allow-escape-sequences ${apiHostFlags(ref.repo)}`;
			} catch (err) {
				if (!isCliErrorContaining(err, "unknown flag")) throw err;
				logResult = await tag`api ${logPath} ${apiHostFlags(ref.repo)}`;
			}
			logExcerpt = truncateLogExcerpt(logResult.stdout.toString());
		} catch (err) {
			if (!isNotFoundError(err)) throw err;
		}
		let configFile = "";
		if (runId !== undefined) {
			try {
				const runResult =
					await tag`api repos/${ownerRepoPath(ref.repo)}/actions/runs/${runId} ${apiHostFlags(ref.repo)}`;
				const runRaw = JSON.parse(runResult.stdout.toString());
				configFile = (runRaw.path as string) ?? "";
			} catch (err) {
				if (!isNotFoundError(err)) throw err;
			}
		}
		results.push({
			executionId: runId ?? jobId,
			jobId,
			configFile,
			name: (run.name as string) ?? "",
			conclusion: (run.conclusion as string) ?? "",
			logExcerpt,
			url: (run.details_url as string) ?? (run.html_url as string) ?? "",
		});
	}
	return results;
}

async function retargetPullRequest(tag: ShellTag, ref: PrRef, newBase: string): Promise<void> {
	await tag`pr edit ${String(ref.number)} ${repoFlags(ref.repo)} --base ${newBase}`;
}

async function markReady(tag: ShellTag, ref: PrRef): Promise<void> {
	await tag`pr ready ${String(ref.number)} ${repoFlags(ref.repo)}`;
}

async function getPullRequestBody(tag: ShellTag, ref: PrRef): Promise<string> {
	return (await viewPullRequest(tag, ref)).body;
}

async function setPullRequestBody(tag: ShellTag, ref: PrRef, body: string): Promise<void> {
	await tag.withInput(body)`pr edit ${String(ref.number)} ${repoFlags(ref.repo)} --body-file -`;
}

async function closePullRequest(tag: ShellTag, ref: PrRef, comment?: string): Promise<void> {
	const commentFlags = comment === undefined ? [] : ["--comment", comment];
	await tag`pr close ${String(ref.number)} ${repoFlags(ref.repo)} ${commentFlags}`;
}

/** gh itself supports --author/--label; this adapter's REST /pulls path doesn't implement them yet — an adapter gap, not a provider one. */
function assertSupportedListFilters(opts?: ListPullRequestsOptions): void {
	if (opts?.author) {
		throw new ProviderError(
			"REST_FILTER_UNIMPLEMENTED",
			"listPullRequests({ author }) is not yet implemented by this adapter's REST /pulls listing path, though gh itself supports --author",
		);
	}
	if (opts?.label) {
		throw new ProviderError(
			"REST_FILTER_UNIMPLEMENTED",
			"listPullRequests({ label }) is not yet implemented by this adapter's REST /pulls listing path, though gh itself supports --label",
		);
	}
}

/** GitHub's REST /pulls endpoint requires `head=owner:ref` — a bare ref is silently ignored and returns the unfiltered list. */
async function resolveHeadOwner(tag: ShellTag, repo?: RepoRef): Promise<string> {
	if (repo) return repo.owner;
	const info = await repoInfo(tag, repo);
	return info.owner;
}

const GH_REST_STATES = { OPEN: "open", CLOSED: "closed", MERGED: "all", ALL: "all" } as const;

async function restFilterFlags(tag: ShellTag, opts?: ListPullRequestsOptions, repo?: RepoRef): Promise<string[]> {
	const stateValue = GH_REST_STATES[normalizePrStateFilter(opts?.state)];
	const flags: string[] = ["-F", `state=${stateValue}`];
	if (opts?.head) {
		const owner = await resolveHeadOwner(tag, repo);
		flags.push("-F", `head=${owner}:${opts.head}`);
	}
	if (opts?.base) flags.push("-F", `base=${opts.base}`);
	return flags;
}

function matchesStateFilter(pr: PullRequest, filter: PrStateFilter): boolean {
	if (filter === "MERGED") return pr.merged;
	if (filter === "CLOSED") return !pr.merged;
	return true;
}

async function listPullRequests(tag: ShellTag, opts?: ListPullRequestsOptions, repo?: RepoRef): Promise<PullRequest[]> {
	assertSupportedListFilters(opts);
	const filterFlags = await restFilterFlags(tag, opts, repo);
	const stateFilter = normalizePrStateFilter(opts?.state);
	const matches: PullRequest[] = [];
	let done = false;
	for (let page = 1; page <= MAX_LIST_PAGES && !done; page++) {
		const result =
			await tag`api repos/${ownerRepoPath(repo)}/pulls --method GET -F per_page=${String(PAGE_SIZE)} -F page=${String(page)} ${filterFlags} ${apiHostFlags(repo)}`;
		const batch = flattenPaginated<Record<string, unknown>>(JSON.parse(result.stdout.toString()));
		matches.push(...batch.map(normalizeGhPrRest).filter((pr) => matchesStateFilter(pr, stateFilter)));
		done = batch.length < PAGE_SIZE || (opts?.limit !== undefined && matches.length >= opts.limit);
	}
	if (!done) {
		throw new ProviderError(
			"PAGE_LIMIT_EXCEEDED",
			`listPullRequests: exceeded ${MAX_LIST_PAGES} pages of pull requests without reaching the end`,
		);
	}
	return opts?.limit ? matches.slice(0, opts.limit) : matches;
}

async function fetchDiff(tag: ShellTag, ref: PrRef): Promise<string> {
	const result = await tag`pr diff ${String(ref.number)} ${repoFlags(ref.repo)} --color never`;
	return result.stdout.toString();
}

async function listReviews(tag: ShellTag, ref: PrRef): Promise<ReviewSummary[]> {
	const result =
		await tag`api repos/${ownerRepoPath(ref.repo)}/pulls/${String(ref.number)}/reviews --paginate --slurp ${apiHostFlags(ref.repo)}`;
	type RawReview = { user?: { login?: string } | null; body?: string | null; state?: string; commit_id?: string };
	return flattenPaginated<RawReview>(JSON.parse(result.stdout.toString())).map((raw) => ({
		author: raw.user?.login ?? "",
		body: raw.body ?? "",
		state: raw.state ?? "",
		commitId: raw.commit_id ?? "",
	}));
}

const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;
const COMPARE_DIFF_ACCEPT = "Accept: application/vnd.github.diff";

async function fetchDiffSince(tag: ShellTag, ref: PrRef, sha: string): Promise<string | null> {
	if (!COMMIT_SHA.test(sha)) return null;
	const headResult = await tag`pr view ${String(ref.number)} ${repoFlags(ref.repo)} --json headRefOid`;
	const { headRefOid } = JSON.parse(headResult.stdout.toString());
	try {
		const status =
			await tag`api repos/${ownerRepoPath(ref.repo)}/compare/${sha}...${headRefOid} --jq .status ${apiHostFlags(ref.repo)}`;
		if (status.stdout.toString().trim() !== "ahead") return null;
		const diff =
			await tag`api repos/${ownerRepoPath(ref.repo)}/compare/${sha}...${headRefOid} -H ${COMPARE_DIFF_ACCEPT} ${apiHostFlags(ref.repo)}`;
		return diff.stdout.toString();
	} catch (err) {
		if (isNotFoundError(err) || isCliErrorContaining(err, "http 422")) return null;
		throw err;
	}
}

const RAW_CONTENT_ACCEPT = "Accept: application/vnd.github.raw+json";
const LISTING_ENTRY_TYPES = new Set(["file", "dir", "submodule", "symlink"]);

function isContentsMetadata(entry: unknown): boolean {
	if (typeof entry !== "object" || entry === null) return false;
	const { type, path, sha, _links } = entry as Record<string, unknown>;
	return typeof type === "string" && LISTING_ENTRY_TYPES.has(type) && typeof path === "string" && typeof sha === "string" && typeof _links === "object";
}

function isDirectoryOrSubmodule(text: string): boolean {
	const head = text.trimStart()[0];
	if (head !== "[" && head !== "{") return false;
	try {
		const parsed: unknown = JSON.parse(text);
		if (Array.isArray(parsed)) return parsed.length > 0 && parsed.every(isContentsMetadata);
		return isContentsMetadata(parsed);
	} catch {
		return false;
	}
}

async function getFileAtRef(tag: ShellTag, ref: PrRef, path: string, sha: string): Promise<string | null> {
	const encodedPath = path.split("/").map(encodeURIComponent).join("/");
	try {
		const result =
			await tag`api repos/${ownerRepoPath(ref.repo)}/contents/${encodedPath}?ref=${sha} -H ${RAW_CONTENT_ACCEPT} ${apiHostFlags(ref.repo)}`;
		const text = result.stdout.toString();
		return isDirectoryOrSubmodule(text) ? null : text;
	} catch (err) {
		if (isCliErrorContaining(err, "http 404")) return null;
		throw err;
	}
}

const GITHUB_REVIEW_EVENTS: Record<ReviewVerdict, string> = {
	approve: "APPROVE",
	request_changes: "REQUEST_CHANGES",
	comment: "COMMENT",
};

/** Phrases GitHub uses to refuse a verdict (own PR, or Actions may not approve); the review is retried as COMMENT. */
const REFUSED_VERDICT_NEEDLES = ["your own pull request", "not permitted to approve pull requests"];

const EMPTY_REVIEW_BODY = "Review submitted.";

const PENDING_REVIEW_NEEDLE = "one pending review";

const ADD_FILE_THREAD = `mutation($reviewId: ID!, $path: String!, $body: String!) {
  addPullRequestReviewThread(input: {pullRequestReviewId: $reviewId, path: $path, body: $body, subjectType: FILE}) { thread { id } }
}`;

function toGithubReviewComment(c: ReviewCommentInput): Record<string, unknown> {
	const onNewSide = c.newLine !== undefined;
	return {
		path: c.path,
		line: onNewSide ? c.newLine : c.oldLine,
		side: onNewSide ? "RIGHT" : "LEFT",
		body: c.body,
	};
}

function reviewsPath(ref: PrRef): string {
	return `repos/${ownerRepoPath(ref.repo)}/pulls/${String(ref.number)}/reviews`;
}

/**
 * Only this bot's own stale pending review, never a human's draft review on the
 * same PR — even one under the same login, which the daemon's own account often
 * is, since it runs under the owner's own `gh` auth. The login check alone can't
 * tell those two apart, so this also requires the thrash heading this bot always
 * writes into a review's body, pending or submitted.
 */
function isOwnStalePendingReview(review: Record<string, unknown>, login: string): boolean {
	const user = review.user as Record<string, unknown> | undefined;
	const body = (review.body as string) ?? "";
	const isThrash = body.startsWith(THRASH_REVIEW_HEADING_PREFIX) || body.includes(THRASH_REVIEW_MARKER);
	return review.state === "PENDING" && user?.login === login && isThrash;
}

async function ownPendingReviews(tag: ShellTag, ref: PrRef): Promise<Record<string, unknown>[]> {
	const whoami = await tag`api user --jq ${".login"} ${apiHostFlags(ref.repo)}`;
	const login = whoami.stdout.toString().trim();
	const result = await tag`api ${reviewsPath(ref)} --paginate --slurp ${apiHostFlags(ref.repo)}`;
	const reviews = flattenPaginated<Record<string, unknown>>(JSON.parse(result.stdout.toString()));
	return reviews.filter((r) => isOwnStalePendingReview(r, login));
}

async function deletePendingReviews(tag: ShellTag, ref: PrRef): Promise<void> {
	for (const review of await ownPendingReviews(tag, ref)) {
		await tag`api ${reviewsPath(ref)}/${String(review.id)} --method DELETE ${apiHostFlags(ref.repo)}`;
	}
}

function submitPending(
	tag: ShellTag,
	ref: PrRef,
	reviewId: string,
	verdict: ReviewVerdict,
	body: string,
): Promise<{ raw: Record<string, unknown>; verdict: ReviewVerdict; degraded: boolean }> {
	return withOwnPrFallback(verdict, async (event) => {
		const submitted = await tag.withInput(
			JSON.stringify({ event: GITHUB_REVIEW_EVENTS[event], body }),
		)`api ${reviewsPath(ref)}/${reviewId}/events --method POST --input - ${apiHostFlags(ref.repo)}`;
		return JSON.parse(submitted.stdout.toString());
	});
}

/** GitHub can answer a large review POST with a gateway error after it saved the review as pending. */
const GATEWAY_NEEDLES = ["http 502", "http 503", "http 504"];

/** Submits only a draft with the failed request's commit and exact body. */
async function submitKeptPending(
	tag: ShellTag,
	ref: PrRef,
	input: PostReviewInput,
	commitId: string,
	err: unknown,
): Promise<{ raw: Record<string, unknown>; verdict: ReviewVerdict; degraded: boolean }> {
	if (!GATEWAY_NEEDLES.some((needle) => isCliErrorContaining(err, needle))) throw err;
	const body = input.body.trim() || EMPTY_REVIEW_BODY;
	const kept = (await ownPendingReviews(tag, ref))
		.filter((r) => r.commit_id === commitId && r.body === body)
		.sort((a, b) => Number(b.id) - Number(a.id));
	if (kept.length === 0) throw err;
	return submitPending(tag, ref, String(kept[0].id), input.verdict, body);
}

async function clearingStalePending<T>(tag: ShellTag, ref: PrRef, post: () => Promise<T>): Promise<T> {
	try {
		return await post();
	} catch (err) {
		if (!isCliErrorContaining(err, PENDING_REVIEW_NEEDLE)) throw err;
		await deletePendingReviews(tag, ref);
		return post();
	}
}

async function withOwnPrFallback(
	verdict: ReviewVerdict,
	submit: (verdict: ReviewVerdict) => Promise<Record<string, unknown>>,
): Promise<{ raw: Record<string, unknown>; verdict: ReviewVerdict; degraded: boolean }> {
	try {
		return { raw: await submit(verdict), verdict, degraded: false };
	} catch (err) {
		if (verdict === "comment" || !REFUSED_VERDICT_NEEDLES.some((needle) => isCliErrorContaining(err, needle))) throw err;
		return { raw: await submit("comment"), verdict: "comment", degraded: true };
	}
}

async function submitReview(
	tag: ShellTag,
	ref: PrRef,
	verdict: ReviewVerdict,
	input: PostReviewInput,
	commitId: string,
): Promise<Record<string, unknown>> {
	const payload = JSON.stringify({
		commit_id: commitId,
		event: GITHUB_REVIEW_EVENTS[verdict],
		body: input.body.trim() || EMPTY_REVIEW_BODY,
		comments: input.comments.map(toGithubReviewComment),
	});
	const result = await tag.withInput(payload)`api ${reviewsPath(ref)} --method POST --input - ${apiHostFlags(ref.repo)}`;
	return JSON.parse(result.stdout.toString());
}

async function submitWithFileThreads(
	tag: ShellTag,
	ref: PrRef,
	input: PostReviewInput,
	commitId: string,
): Promise<{ raw: Record<string, unknown>; verdict: ReviewVerdict; degraded: boolean }> {
	const hostFlags = apiHostFlags(ref.repo);
	const body = input.body.trim() || EMPTY_REVIEW_BODY;
	const pendingPayload = JSON.stringify({
		commit_id: commitId,
		body,
		comments: input.comments.filter((c) => !isFileComment(c)).map(toGithubReviewComment),
	});
	const created = await tag.withInput(pendingPayload)`api ${reviewsPath(ref)} --method POST --input - ${hostFlags}`;
	const pending = JSON.parse(created.stdout.toString()) as { id: number; node_id: string };
	try {
		for (const c of input.comments.filter(isFileComment)) {
			const thread = JSON.stringify({ query: ADD_FILE_THREAD, variables: { reviewId: pending.node_id, path: c.path, body: c.body } });
			await tag.withInput(thread)`api graphql --input - ${hostFlags}`;
		}
		return await submitPending(tag, ref, String(pending.id), input.verdict, body);
	} catch (err) {
		await tag`api ${reviewsPath(ref)}/${String(pending.id)} --method DELETE ${hostFlags}`.catch(() => undefined);
		throw err;
	}
}

async function postReview(tag: ShellTag, ref: PrRef, input: PostReviewInput): Promise<PostedReview> {
	const prResult = await tag`pr view ${String(ref.number)} ${repoFlags(ref.repo)} --json headRefOid`;
	const { headRefOid } = JSON.parse(prResult.stdout.toString());
	if (input.commitId !== undefined && input.commitId !== headRefOid) {
		throw new Error("PR head changed since preparation; run prepare and review again");
	}
	const commitId = input.commitId ?? headRefOid;
	const posted = await clearingStalePending(tag, ref, () =>
		input.comments.some(isFileComment)
			? submitWithFileThreads(tag, ref, input, commitId)
			: withOwnPrFallback(input.verdict, (verdict) => submitReview(tag, ref, verdict, input, commitId)).catch(
					(err: unknown) => submitKeptPending(tag, ref, input, commitId, err),
				),
	);
	return {
		url: (posted.raw.html_url as string) ?? "",
		verdict: posted.verdict,
		degraded: posted.degraded,
		commentCount: input.comments.length,
	};
}

/** Create an inert GitHub adapter using GH_BIN or gh; commands validate CLI availability when invoked. */
export function createGithubProvider(): Provider {
	const bin = resolveGhBin();
	const tag = makeBinPreflightTag(bin, {
		code: "GH_NOT_FOUND",
		label: "gh",
		installHint: "https://cli.github.com",
		envVar: "GH_BIN",
	});

	return {
		capabilities: Object.freeze({
			aiReviewBot: true,
			aiReviewBotNames: Object.freeze([COPILOT_BOT_NAME]),
			nativeStacking: true,
		}),
		repoInfo: (repo) => repoInfo(tag, repo),
		currentPullRequest: (repo) => currentPullRequest(tag, repo),
		createPullRequest: (input, repo) => createPullRequest(tag, input, repo),
		viewPullRequest: (ref) => viewPullRequest(tag, ref),
		listUnresolvedThreads: (opts, ref) => listUnresolvedThreads(tag, opts, ref),
		resolveThread: (threadId, ref) => resolveThread(tag, threadId, ref),
		replyToThread: (thread, body, ref) => replyToThread(tag, thread, body, ref),
		listCiFailures: (ref) => listCiFailures(tag, ref),
		fetchDiff: (ref) => fetchDiff(tag, ref),
		listReviews: (ref) => listReviews(tag, ref),
		fetchDiffSince: (ref, sha) => fetchDiffSince(tag, ref, sha),
		postReview: (ref, input) => postReview(tag, ref, input),
		markReady: (ref) => markReady(tag, ref),
		retargetPullRequest: (ref, newBase) => retargetPullRequest(tag, ref, newBase),
		getPullRequestBody: (ref) => getPullRequestBody(tag, ref),
		setPullRequestBody: (ref, body) => setPullRequestBody(tag, ref, body),
		closePullRequest: (ref, comment) => closePullRequest(tag, ref, comment),
		listPullRequests: (opts, repo) => listPullRequests(tag, opts, repo),
		listIssues: (opts, repo) => listIssues(tag, opts, repo),
		viewIssue: (number, repo) => viewIssue(tag, number, repo),
		createIssue: (input, repo) => createIssue(tag, input, repo),
		addLabelsToIssue: (number, labels, repo) => addLabelsToIssue(tag, number, labels, repo),
		ensureLabel: (name, repo) => ensureLabel(tag, name, repo),
		getFileAtRef: (ref, path, sha) => getFileAtRef(tag, ref, path, sha),
		checkAuth: () => checkAuthStatus(tag),
		currentUser: async () => accountName(JSON.parse((await tag`api user`).stdout.toString()), "login"),
	};
}
