import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import type { ClockifyEntry } from "../src/clockout/client";
import { type ClockoutDeps, type ClockoutOptions, type Subcommand, runClockout } from "../src/clockout";
import { fenceEnv } from "./fence-env";

export const API_KEY = "test-key-0123456789abcdef";
export const WORKSPACE = "ws-1";
export const USER = "user-1";
export const WEEK = "2026-03-09";
export const ZONE = "UTC";

export type Call = { method: string; url: string; path: string; query: URLSearchParams; headers: Record<string, string>; redirect: string | undefined; body: unknown };

export type Backend = {
	entries: ClockifyEntry[];
	running: ClockifyEntry[];
	projects: { id: string; name: string; billable?: boolean }[];
	tasks: Record<string, { id: string; name: string }[]>;
	approvals: { PENDING: unknown[]; APPROVED: unknown[] };
	failGet: Record<string, number>;
	failPostAt: number | undefined;
	failSubmit: number | undefined;
	failEntriesAfterWrite: number | undefined;
	failApprovalsAfterSubmit: number | undefined;
	submitBodyless: boolean;
	calls: Call[];
};

export function backend(overrides: Partial<Backend> = {}): Backend {
	return {
		entries: [],
		running: [],
		projects: [
			{ id: "p-a", name: "Project A" },
			{ id: "p-b", name: "Project B" },
		],
		tasks: { "p-a": [{ id: "t-meet", name: "Meetings" }], "p-b": [] },
		approvals: { PENDING: [], APPROVED: [] },
		failGet: {},
		failPostAt: undefined,
		failSubmit: undefined,
		failEntriesAfterWrite: undefined,
		failApprovalsAfterSubmit: undefined,
		submitBodyless: false,
		calls: [],
		...overrides,
	};
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

export function fakeFetch(state: Backend): NonNullable<ClockoutDeps["fetch"]> {
	let posts = 0;
	let submitted = false;
	return async (url, init) => {
		const parsed = new URL(url);
		const path = parsed.pathname.replace(/^\/api\/v1/, "");
		const method = init.method ?? "GET";
		state.calls.push({
			method,
			url,
			path,
			query: parsed.searchParams,
			headers: init.headers as Record<string, string>,
			redirect: init.redirect,
			body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
		});
		const failing = state.failGet[path];
		if (method === "GET" && failing) return json({ message: `secret ${API_KEY}` }, failing);
		if (method === "GET" && state.failEntriesAfterWrite && posts > 0 && path.endsWith("/time-entries")) return json({ message: "later" }, state.failEntriesAfterWrite);
		if (method === "GET" && state.failApprovalsAfterSubmit && submitted && path.endsWith("/approval-requests")) return json({ message: "later" }, state.failApprovalsAfterSubmit);
		if (method === "POST") {
			if (path.endsWith("/approval-requests/TIMESHEET")) {
				if (state.failSubmit) return json({ message: "no" }, state.failSubmit);
				submitted = true;
				if (state.submitBodyless) {
					const body = state.calls.at(-1)?.body as { periodStart: string };
					state.approvals.PENDING.push({ approvalRequest: { owner: { userId: USER }, dateRange: { start: body.periodStart }, status: { state: "PENDING" } } });
					return new Response(null, { status: 201 });
				}
				return json({ id: "approval-1", status: { state: "PENDING" } });
			}
			posts += 1;
			if (state.failPostAt === posts) return json({ message: "boom" }, 500);
			const body = state.calls.at(-1)?.body as { start: string; end: string; projectId: string };
			state.entries.push(entry(`new-${posts}`, body.start, body.end, { projectId: body.projectId }));
			return json({ id: `new-${posts}` });
		}
		if (path === "/user") return json({ id: USER, activeWorkspace: WORKSPACE });
		if (path.endsWith("/time-entries")) {
			const source = parsed.searchParams.get("in-progress") === "true" ? state.running : state.entries;
			const page = Number(parsed.searchParams.get("page") ?? "1");
			return json(source.slice((page - 1) * 200, page * 200));
		}
		if (path.endsWith("/projects")) return json(state.projects);
		const tasks = /\/projects\/([^/]+)\/tasks$/.exec(path);
		if (tasks) return json(state.tasks[tasks[1] ?? ""] ?? []);
		const approvals = /\/approval-requests$/.exec(path);
		if (approvals) return json(state.approvals[parsed.searchParams.get("status") as "PENDING" | "APPROVED"] ?? []);
		return json({}, 404);
	};
}

export function entry(id: string, start: string, end: string | null, extra: Partial<ClockifyEntry> = {}): ClockifyEntry {
	return { id, description: "", projectId: "p-a", taskId: null, timeInterval: { start, end }, ...extra };
}

export function posted(state: Backend): Call[] {
	return state.calls.filter((call) => call.method === "POST");
}

export function workDir(): string {
	return mkdtempSync(join(tmpdir(), "dg-clockout-"));
}

export function writeSettings(root: string, settings: Record<string, string> = {}, withKey = true): Record<string, string> {
	const env = { DG_HOME: join(root, "dg"), ...fenceEnv() };
	const file = resolveDgPaths({ env }).configTomlPath;
	mkdirSync(join(root, "dg", "config"), { recursive: true });
	const lines = Object.entries(settings).map(([key, value]) => `${key} = "${value}"`);
	if (withKey) lines.push('api_key = { credential = "clockify-test" }');
	writeFileSync(file, `[plugins.clockout.settings]\n${lines.join("\n")}\n`);
	return env;
}

export function writePlan(root: string, plan: unknown): string {
	const path = join(root, "plan.json");
	writeFileSync(path, JSON.stringify(plan));
	return path;
}

export const DAYS = ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"];

export const fullWeek = (): ClockifyEntry[] => DAYS.map((day) => entry(`e-${day}`, `${day}T09:00:00Z`, `${day}T17:00:00Z`));

export const exactPlan = (extra: Record<string, unknown> = {}) => ({
	weekStart: WEEK,
	entries: DAYS.map((date) => ({
		date,
		project: "project a",
		task: "Meetings",
		minutes: 480,
	})),
	...extra,
});

export type RunSetup = {
	state?: Backend;
	settings?: Record<string, string>;
	withKey?: boolean;
	deps?: ClockoutDeps;
};

export async function attempt(sub: Subcommand, options: ClockoutOptions, root: string, setup: RunSetup = {}) {
	const state = setup.state ?? backend();
	const out: unknown[] = [];
	const env = writeSettings(root, setup.settings ?? { time_zone: ZONE }, setup.withKey ?? true);
	let error: Error | undefined;
	await runClockout(sub, options, {
		env,
		fetch: fakeFetch(state),
		resolveSecret: async () => API_KEY,
		retryDelayMs: 0,
		write: (text) => void out.push(JSON.parse(text)),
		...setup.deps,
	}).catch((caught: Error) => {
		error = caught;
	});
	return { out, state, error };
}

export async function run(sub: Subcommand, options: ClockoutOptions, root: string, setup: RunSetup = {}) {
	const result = await attempt(sub, options, root, setup);
	if (result.error) throw result.error;
	return result;
}
