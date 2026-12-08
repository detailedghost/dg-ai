import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { API_KEY, WEEK, attempt, backend, entry, exactPlan, fullWeek, posted, run, workDir, writePlan } from "./clockout-fixtures";

let root: string;

beforeEach(() => {
	root = workDir();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const previewOf = (plan: unknown, setup = {}) => attempt("preview", { plan: writePlan(root, plan) }, root, setup);

describe("clockout preview", () => {
	test("prints totals and entries without ids or the key", async () => {
		const { out } = await run("preview", { plan: writePlan(root, exactPlan()) }, root);
		const text = JSON.stringify(out[0]);

		const result = out[0] as { dailyTotals: unknown[]; entries: unknown[] };

		expect(result).toMatchObject({ weekStart: WEEK, timeZone: "UTC" });
		expect(result.dailyTotals).toHaveLength(5);
		expect(result.dailyTotals[0]).toEqual({ date: WEEK, existing: 0, proposed: 8, total: 8 });
		expect(result.entries[0]).toEqual({
			date: WEEK,
			start: "2026-03-09T09:00:00Z",
			end: "2026-03-09T17:00:00Z",
			project: "Project A",
			task: "Meetings",
			description: "",
			minutes: 480,
		});
		for (const secret of ["p-a", "t-meet", "ws-1", "user-1", API_KEY]) expect(text).not.toContain(secret);
	});

	test("counts existing entries and starts after the last one", async () => {
		const state = backend({ entries: [entry("x", "2026-03-10T09:00:00Z", "2026-03-10T10:30:00Z")] });
		const plan = exactPlan();
		plan.entries[1] = { ...plan.entries[1], minutes: 390 } as (typeof plan.entries)[number];
		const { out } = await run("preview", { plan: writePlan(root, plan) }, root, { state });
		const tuesday = (out[0] as { entries: { date: string; start: string }[] }).entries.find((item) => item.date === "2026-03-10");

		expect(tuesday?.start).toBe("2026-03-10T10:30:00Z");
	});

	test("exits non-zero and names Tuesday when it would total 7.5h", async () => {
		const plan = exactPlan();
		plan.entries[1] = { ...plan.entries[1], minutes: 450 } as (typeof plan.entries)[number];
		const { error } = await previewOf(plan);

		expect(error?.message).toContain("Tuesday 2026-03-10");
		expect(error?.message).toContain("total 7.5h");
	});

	test("fails when a project name matches no live project", async () => {
		const plan = exactPlan();
		plan.entries[0] = { ...plan.entries[0], project: "Nope" } as (typeof plan.entries)[number];
		const { error } = await previewOf(plan);

		expect(error?.message).toContain('No live project is named "Nope"');
	});

	test("fails when a project name matches two live projects", async () => {
		const state = backend({
			projects: [
				{ id: "p-a", name: "Project A" },
				{ id: "p-c", name: "project a" },
			],
		});
		const { error } = await previewOf(exactPlan(), { state });

		expect(error?.message).toContain("2 live projects");
	});

	test("fails when a task name matches no active task", async () => {
		const plan = exactPlan();
		plan.entries[0] = { ...plan.entries[0], task: "Nope" } as (typeof plan.entries)[number];
		const { error } = await previewOf(plan);

		expect(error?.message).toContain('No live task is named "Nope"');
	});

	test("refuses a running entry by its date", async () => {
		const state = backend({ running: [entry("r", "2026-03-11T08:00:00Z", null, { description: "Standup" })] });
		const { error } = await previewOf(exactPlan(), { state });

		expect(error?.message).toContain("2026-03-11");
		expect(error?.message).toContain("running");
	});

	test("refuses entries that would cross local midnight", async () => {
		const state = backend({ entries: [entry("late", "2026-03-11T17:00:00Z", "2026-03-11T23:00:00Z")] });
		const plan = exactPlan();
		plan.entries[2] = { ...plan.entries[2], minutes: 120 } as (typeof plan.entries)[number];
		const { error } = await previewOf(plan, { state });

		expect(error?.message).toContain("local midnight");
	});

	test("buckets existing entries by start date in the effective zone", async () => {
		const state = backend({
			entries: [
				entry("late-mon", "2026-03-10T03:00:00Z", "2026-03-10T04:00:00Z"),
				entry("tue", "2026-03-10T14:00:00Z", "2026-03-10T15:00:00Z"),
			],
		});
		const { out } = await run("verify", { week: WEEK, timeZone: "America/New_York" }, root, { state });
		const days = (out[0] as { days: { date: string; hours: number }[] }).days;

		expect(days.find((day) => day.date === "2026-03-09")?.hours).toBe(1);
		expect(days.find((day) => day.date === "2026-03-10")?.hours).toBe(1);
	});

	test("queries the week in UTC instants across a DST change", async () => {
		const state = backend();
		await run("inspect", { week: WEEK, historyDays: "7", timeZone: "America/New_York" }, root, { state });
		const query = state.calls.find((call) => call.path.endsWith("/time-entries"))?.query;

		expect(query?.get("start")).toBe("2026-03-02T05:00:00Z");
		expect(query?.get("end")).toBe("2026-03-16T04:00:00Z");
	});
});

describe("clockout apply", () => {
	test("sends the project's billable flag with each entry", async () => {
		const state = backend({ projects: [{ id: "p-a", name: "Project A", billable: true }], tasks: { "p-a": [{ id: "t-meet", name: "Meetings" }] } });
		await run("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });

		expect(posted(state).map((call) => (call.body as { billable: boolean }).billable)).toEqual([true, true, true, true, true]);
	});

	test("writes every entry, then verifies the week", async () => {
		const state = backend();
		const { out } = await run("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });

		expect(posted(state)).toHaveLength(5);
		expect(posted(state)[0]?.body).toEqual({
			start: "2026-03-09T09:00:00Z",
			end: "2026-03-09T17:00:00Z",
			projectId: "p-a",
			billable: false,
			taskId: "t-meet",
		});
		expect(JSON.stringify(out)).not.toContain("p-a");
		expect(out[0]).toMatchObject({ verification: { exact: true, totalHours: 40 } });
	});

	test("does not write when the live week is not exact", async () => {
		const state = backend({ entries: [entry("x", "2026-03-10T09:00:00Z", "2026-03-10T10:00:00Z")] });
		const { error } = await attempt("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });

		expect(error?.message).toContain("Tuesday");
		expect(posted(state)).toEqual([]);
	});

	test("prints created and remaining entries after a partial failure and never deletes", async () => {
		const state = backend({ failPostAt: 3 });
		const { error, out } = await attempt("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });
		const printed = out[0] as { created: unknown[]; remaining: { date: string }[] };

		expect(error?.message).toContain("stopped after 2 of 5");
		expect(printed.created).toHaveLength(2);
		expect(printed.remaining.map((item) => item.date)).toEqual(["2026-03-11", "2026-03-12", "2026-03-13"]);
		expect(posted(state)).toHaveLength(3);
		expect(state.calls.some((call) => call.method === "DELETE")).toBe(false);
	});
});

describe("clockout write recovery", () => {
	test("prints every created entry when the verification read fails", async () => {
		const state = backend({ failEntriesAfterWrite: 500 });
		const { error, out } = await attempt("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });
		const printed = out[0] as { created: unknown[]; verificationError: string };

		expect(printed.created).toHaveLength(5);
		expect(printed.verificationError).toBeString();
		expect(error?.message).toContain("verification");
		expect(posted(state)).toHaveLength(5);
	});

	test("keeps a successful submit when the follow-up pending lookup fails", async () => {
		const state = backend({ entries: fullWeek(), submitBodyless: true, failApprovalsAfterSubmit: 500 });
		const { error, out } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error).toBeUndefined();
		expect(out[0]).toMatchObject({ submitted: true, approval: { state: "UNKNOWN" } });
	});
});

describe("clockout submit", () => {
	const approval = (state: string, start: string, userId = "user-1") => ({
		approvalRequest: { owner: { userId }, dateRange: { start }, status: { state } },
	});

	test("verifies, then posts the weekly period for the Monday in the effective zone", async () => {
		const state = backend({ entries: fullWeek() });
		const { out } = await run("submit", { week: WEEK, confirm: true }, root, { state, settings: { time_zone: "America/New_York" } });

		expect(posted(state)).toHaveLength(1);
		expect(posted(state)[0]?.path).toBe("/workspaces/ws-1/approval-requests/TIMESHEET");
		expect(posted(state)[0]?.body).toEqual({ period: "WEEKLY", periodStart: "2026-03-09T04:00:00Z" });
		expect(out[0]).toMatchObject({ submitted: true, week: { weekStart: WEEK }, approval: { state: "PENDING" } });
		expect(JSON.stringify(out)).not.toContain("approval-1");
	});

	test("accepts a 201 with no body and reads the state from the pending list", async () => {
		const state = backend({ entries: fullWeek(), submitBodyless: true });
		const { out } = await run("submit", { week: WEEK, confirm: true }, root, { state });

		expect(posted(state)).toHaveLength(1);
		expect(out[0]).toMatchObject({ submitted: true, approval: { state: "PENDING" } });
	});

	test("refuses a week that is not exactly 8h per weekday", async () => {
		const state = backend({ entries: fullWeek().slice(0, 4) });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("Friday 2026-03-13");
		expect(posted(state)).toEqual([]);
	});

	test("refuses when a PENDING request exists for the same user and week start", async () => {
		const state = backend({ entries: fullWeek(), approvals: { PENDING: [approval("PENDING", "2026-03-09T00:00:00.000Z")], APPROVED: [] } });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("PENDING");
		expect(posted(state)).toEqual([]);
	});

	test("refuses when an APPROVED request exists", async () => {
		const state = backend({ entries: fullWeek(), approvals: { PENDING: [], APPROVED: [approval("APPROVED", "2026-03-09T00:00:00Z")] } });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("APPROVED");
		expect(posted(state)).toEqual([]);
	});

	test("submits when the only request is for another user", async () => {
		const state = backend({ entries: fullWeek(), approvals: { PENDING: [approval("PENDING", "2026-03-09T00:00:00Z", "user-2")], APPROVED: [] } });
		await run("submit", { week: WEEK, confirm: true }, root, { state });

		expect(posted(state)).toHaveLength(1);
	});

	test("reports a 4xx from Clockify clearly", async () => {
		const state = backend({ entries: fullWeek(), failSubmit: 400 });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("Clockify refused the submit with status 400");
	});

	test("refuses weekend time that would push the approval period past 40h", async () => {
		const state = backend({ entries: [...fullWeek(), entry("sat", "2026-03-14T10:00:00Z", "2026-03-14T13:00:00Z")] });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("weekend");
		expect(posted(state)).toEqual([]);
	});

	test("refuses an existing entry that crosses local midnight", async () => {
		const crossing = [
			entry("x", "2026-03-09T09:00:00Z", "2026-03-09T15:00:00Z"),
			entry("y", "2026-03-09T23:00:00Z", "2026-03-10T01:00:00Z"),
			entry("z", "2026-03-10T09:00:00Z", "2026-03-10T17:00:00Z"),
			...fullWeek().slice(2),
		];
		const state = backend({ entries: crossing });
		const { error } = await attempt("submit", { week: WEEK, confirm: true }, root, { state });

		expect(error?.message).toContain("midnight");
		expect(posted(state)).toEqual([]);
	});

	test("requires --week", async () => {
		const { error } = await attempt("verify", {}, root);

		expect(error?.message).toContain("--week");
	});
});

describe("clockout inspect", () => {
	test("lists history projects and the default project with active task names", async () => {
		const state = backend({
			entries: [
				entry("h1", "2026-03-03T09:00:00Z", "2026-03-03T10:00:00Z", { projectId: "p-a", taskId: "t-meet", description: "Sync" }),
				entry("w1", "2026-03-10T09:00:00Z", "2026-03-10T09:30:00Z", { projectId: "p-a" }),
			],
		});
		const { out } = await run("inspect", { week: WEEK }, root, { state, settings: { time_zone: "UTC", default_project: "project b" } });
		const result = out[0] as Record<string, unknown>;

		expect(Object.keys(result)).toEqual(["week", "timeZone", "dailyTotals", "entries", "relevantProjects", "historyPatterns"]);
		expect(result.relevantProjects).toEqual([
			{ name: "Project A", isDefault: false, tasks: ["Meetings"] },
			{ name: "Project B", isDefault: true, tasks: [] },
		]);
		expect(result.historyPatterns).toEqual([{ project: "Project A", task: "Meetings", entries: 1, hours: 1, descriptions: ["Sync"] }]);
		expect((result.entries as unknown[]).length).toBe(1);
		for (const secret of ["p-a", "t-meet", "ws-1"]) expect(JSON.stringify(out)).not.toContain(secret);
	});

	test("defaults to 90 days of history and accepts 0 to 93", async () => {
		const state = backend();
		await run("inspect", { week: WEEK }, root, { state });

		expect(state.calls.find((call) => call.path.endsWith("/time-entries"))?.query.get("start")).toBe("2025-12-09T00:00:00Z");
		for (const bad of ["94", "-1", "abc", "1.5"]) {
			const { error } = await attempt("inspect", { week: WEEK, historyDays: bad }, root);
			expect(error?.message).toContain("--history-days");
		}
	});

	test("fails when default_project matches no live project", async () => {
		const { error } = await attempt("inspect", { week: WEEK }, root, { settings: { time_zone: "UTC", default_project: "Nope" } });

		expect(error?.message).toContain('No live project is named "Nope"');
	});
});
