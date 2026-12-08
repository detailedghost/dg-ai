import { readFileSync } from "node:fs";
import { DgCliError, type WeekRange, addDays, dateInTimeZone, lastCompletedWorkweek, weekForMonday, zonedDateTimeToUtc } from "@dg/common";
import {
	type ClockifyClient,
	type ClockifyEntry,
	type ClockifyProject,
	type ClockifyTask,
	ClockifyError,
	type FetchLike,
	createClient,
} from "./client";
import { type ClockoutSettings, type ConfigDeps, apiBaseUrl, effectiveTimeZone, readSettings, resolveApiKey } from "./config";
import {
	DAY_SECONDS,
	type ExistingEntry,
	type Plan,
	type ResolvedEntry,
	type ScheduledEntry,
	assertExactDays,
	findOne,
	hasBlockingApproval,
	hours,
	parsePlan,
	schedule,
	secondsOf,
	totalsFor,
} from "./plan";

export type Subcommand = "week" | "inspect" | "preview" | "apply" | "verify" | "submit";

export type ClockoutOptions = {
	today?: string;
	week?: string;
	historyDays?: string;
	plan?: string;
	confirm?: boolean;
	timeZone?: string;
};

export type ClockoutDeps = ConfigDeps & {
	fetch?: FetchLike;
	now?: () => Date;
	write?: (text: string) => void;
	retryDelayMs?: number;
};

type Session = {
	client: ClockifyClient;
	workspaceId: string;
	userId: string;
	timeZone: string;
	settings: ClockoutSettings;
};

const DEFAULT_HISTORY_DAYS = 90;
const MAX_HISTORY_DAYS = 93;

const isoSeconds = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, "Z");

function readPlan(path: string | undefined): Plan {
	if (!path) throw new DgCliError("--plan FILE is required");
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		throw new DgCliError(`Cannot read ${path} as JSON`);
	}
	return parsePlan(raw);
}

function requireWeek(value: string | undefined): WeekRange {
	if (!value) throw new DgCliError("--week YYYY-MM-DD is required");
	return weekForMonday(value);
}

function parseHistoryDays(value: string | undefined): number {
	if (value === undefined) return DEFAULT_HISTORY_DAYS;
	const days = Number(value);
	if (!/^\d+$/.test(value) || days > MAX_HISTORY_DAYS) throw new DgCliError(`--history-days must be a whole number from 0 to ${MAX_HISTORY_DAYS}`);
	return days;
}

async function connect(settings: ClockoutSettings, timeZone: string, deps: ClockoutDeps): Promise<Session> {
	const baseUrl = apiBaseUrl(settings.region);
	const apiKey = await resolveApiKey(settings, deps);
	const client = createClient({ baseUrl, apiKey, fetch: deps.fetch, retryDelayMs: deps.retryDelayMs });
	const user = await client.getUser();
	return { client, workspaceId: settings.workspaceId || user.activeWorkspace, userId: user.id, timeZone, settings };
}

function toExisting(entry: ClockifyEntry, timeZone: string): ExistingEntry | { running: string } {
	const start = new Date(entry.timeInterval.start);
	const date = dateInTimeZone(start, timeZone);
	if (entry.timeInterval.end === null) return { running: date };
	return {
		date,
		start,
		end: new Date(entry.timeInterval.end),
		projectId: entry.projectId ?? null,
		taskId: entry.taskId ?? null,
		description: entry.description ?? "",
	};
}

async function loadEntries(session: Session, fromDate: string, week: WeekRange): Promise<ExistingEntry[]> {
	const { client, workspaceId, userId, timeZone } = session;
	const range = {
		start: isoSeconds(zonedDateTimeToUtc(fromDate, "00:00", timeZone)),
		end: isoSeconds(zonedDateTimeToUtc(addDays(week.weekEnd, 3), "00:00", timeZone)),
	};
	const listed = await client.listTimeEntries(workspaceId, userId, range);
	const running = await client.listRunningEntries(workspaceId, userId);
	const byId = new Map([...listed, ...running].map((entry) => [entry.id, entry]));
	const existing: ExistingEntry[] = [];
	for (const entry of byId.values()) {
		const converted = toExisting(entry, timeZone);
		if ("running" in converted) {
			if (converted.running <= week.weekEnd)
				throw new DgCliError(`A running timer that started on ${converted.running} blocks this week. Stop it in Clockify first.`);
			continue;
		}
		existing.push(converted);
	}
	return existing;
}

function assertCleanWeek(week: WeekRange, timeZone: string, existing: ExistingEntry[]): void {
	for (const entry of existing) {
		if (entry.date < week.weekStart || entry.date > addDays(week.weekEnd, 2)) continue;
		if (entry.date > week.weekEnd)
			throw new DgCliError(`An entry on the weekend ${entry.date} falls inside the approval period. Remove or move it in Clockify first.`);
		if (dateInTimeZone(new Date(entry.end.getTime() - 1), timeZone) !== entry.date)
			throw new DgCliError(`An entry that starts on ${entry.date} crosses local midnight. Split it in Clockify first.`);
	}
}

async function resolveLines(session: Session, plan: Plan): Promise<ResolvedEntry[]> {
	const { client, workspaceId } = session;
	const projects = await client.listProjects(workspaceId);
	const tasks = new Map<string, ClockifyTask[]>();
	const lines: ResolvedEntry[] = [];
	for (const entry of plan.entries) {
		const project = findOne(projects, entry.project, "project");
		let task: ClockifyTask | undefined;
		if (entry.task !== undefined) {
			const known = tasks.get(project.id) ?? (await client.listTasks(workspaceId, project.id));
			tasks.set(project.id, known);
			task = findOne(known, entry.task, "task");
		}
		lines.push({
			date: entry.date,
			projectId: project.id,
			billable: project.billable === true,
			taskId: task?.id ?? null,
			project: project.name,
			task: task?.name ?? null,
			description: entry.description ?? "",
			minutes: entry.minutes,
		});
	}
	return lines;
}

async function planWeek(session: Session, plan: Plan) {
	const week = weekForMonday(plan.weekStart);
	const existing = await loadEntries(session, week.weekStart, week);
	assertCleanWeek(week, session.timeZone, existing);
	const lines = await resolveLines(session, plan);
	const scheduled = schedule(week, session.timeZone, existing, lines);
	const totals = totalsFor(week, existing, scheduled);
	assertExactDays(totals);
	return { week, scheduled, totals };
}

const entryView = (entry: ScheduledEntry) => ({
	date: entry.date,
	start: isoSeconds(entry.start),
	end: isoSeconds(entry.end),
	project: entry.project,
	task: entry.task,
	description: entry.description,
	minutes: entry.minutes,
});

async function verifyWeek(session: Session, week: WeekRange) {
	const existing = await loadEntries(session, week.weekStart, week);
	assertCleanWeek(week, session.timeZone, existing);
	const totals = totalsFor(week, existing);
	const days = totals.map((day) => ({
		date: day.date,
		hours: hours(day.total),
		entries: existing.filter((entry) => entry.date === day.date).length,
	}));
	return {
		totals,
		result: {
			week,
			days,
			totalHours: hours(totals.reduce((sum, day) => sum + day.total, 0)),
			exact: totals.every((day) => day.total === DAY_SECONDS),
		},
	};
}

function patterns(history: ExistingEntry[], projects: Map<string, string>, tasks: Map<string, string>) {
	const groups = new Map<string, { project: string | null; task: string | null; entries: number; seconds: number; descriptions: Set<string> }>();
	for (const entry of history) {
		const key = `${entry.projectId}|${entry.taskId}`;
		const group = groups.get(key) ?? {
			project: entry.projectId ? (projects.get(entry.projectId) ?? null) : null,
			task: entry.taskId ? (tasks.get(entry.taskId) ?? null) : null,
			entries: 0,
			seconds: 0,
			descriptions: new Set<string>(),
		};
		group.entries += 1;
		group.seconds += secondsOf([entry]);
		if (entry.description) group.descriptions.add(entry.description);
		groups.set(key, group);
	}
	return [...groups.values()]
		.sort((a, b) => b.seconds - a.seconds)
		.slice(0, 25)
		.map((group) => ({
			project: group.project,
			task: group.task,
			entries: group.entries,
			hours: hours(group.seconds),
			descriptions: [...group.descriptions].slice(0, 3),
		}));
}

async function inspect(session: Session, week: WeekRange, historyDays: number) {
	const { client, workspaceId, settings, timeZone } = session;
	const existing = await loadEntries(session, addDays(week.weekStart, -historyDays), week);
	const projects: ClockifyProject[] = await client.listProjects(workspaceId);
	const projectNames = new Map(projects.map((project) => [project.id, project.name]));
	const relevant = new Set(existing.flatMap((entry) => (entry.projectId && projectNames.has(entry.projectId) ? [entry.projectId] : [])));
	if (settings.defaultProject) relevant.add(findOne(projects, settings.defaultProject, "project").id);
	const taskLists = await Promise.all([...relevant].map(async (id) => [id, await client.listTasks(workspaceId, id)] as const));
	const taskNames = new Map(taskLists.flatMap(([, list]) => list.map((task) => [task.id, task.name] as const)));
	const inWeek = existing.filter((entry) => week.dates.includes(entry.date));
	return {
		week,
		timeZone,
		dailyTotals: week.dates.map((date) => ({ date, hours: hours(secondsOf(inWeek.filter((entry) => entry.date === date))) })),
		entries: inWeek.map((entry) => ({
			date: entry.date,
			start: isoSeconds(entry.start),
			end: isoSeconds(entry.end),
			minutes: Math.round((entry.end.getTime() - entry.start.getTime()) / 60_000),
			project: entry.projectId ? (projectNames.get(entry.projectId) ?? null) : null,
			task: entry.taskId ? (taskNames.get(entry.taskId) ?? null) : null,
			description: entry.description,
		})),
		relevantProjects: [...relevant].map((id, index) => ({
			name: projectNames.get(id) ?? null,
			isDefault: settings.defaultProject !== "" && projectNames.get(id)?.toLowerCase() === settings.defaultProject.toLowerCase(),
			tasks: (taskLists[index]?.[1] ?? []).map((task) => task.name),
		})),
		historyPatterns: patterns(
			existing.filter((entry) => entry.date < week.weekStart),
			projectNames,
			taskNames,
		),
	};
}

function approvalState(response: unknown): string {
	const body = response as { status?: { state?: unknown }; approvalRequest?: { status?: { state?: unknown } } } | null;
	const state = body?.status?.state ?? body?.approvalRequest?.status?.state;
	return typeof state === "string" ? state : "UNKNOWN";
}

async function submit(session: Session, week: WeekRange) {
	const { client, workspaceId, userId, timeZone } = session;
	const { totals } = await verifyWeek(session, week);
	assertExactDays(totals);
	const periodStart = zonedDateTimeToUtc(week.weekStart, "00:00", timeZone);
	for (const status of ["PENDING", "APPROVED"] as const) {
		if (hasBlockingApproval(await client.listApprovalRequests(workspaceId, status), userId, periodStart))
			throw new DgCliError(`A ${status} approval request already exists for the week of ${week.weekStart}. Nothing was submitted.`);
	}
	try {
		const response = await client.submitTimesheet(workspaceId, { period: "WEEKLY", periodStart: isoSeconds(periodStart) });
		let state = approvalState(response);
		if (state === "UNKNOWN") {
			const pending = await client.listApprovalRequests(workspaceId, "PENDING").catch(() => []);
			if (hasBlockingApproval(pending, userId, periodStart)) state = "PENDING";
		}
		return { submitted: true, week, approval: { state } };
	} catch (error) {
		if (error instanceof ClockifyError && error.status !== undefined && error.status >= 400 && error.status < 500)
			throw new DgCliError(
				`Clockify refused the submit with status ${error.status}. The week may already be submitted, or the workspace approval period may not be weekly.`,
			);
		throw error;
	}
}

async function apply(session: Session, plan: Plan, print: (value: unknown) => void) {
	const { scheduled } = await planWeek(session, plan);
	const created: ReturnType<typeof entryView>[] = [];
	for (const entry of scheduled) {
		try {
			await session.client.createTimeEntry(session.workspaceId, {
				start: isoSeconds(entry.start),
				end: isoSeconds(entry.end),
				projectId: entry.projectId,
				billable: entry.billable,
				...(entry.taskId ? { taskId: entry.taskId } : {}),
				...(entry.description ? { description: entry.description } : {}),
			});
		} catch (error) {
			print({ created, remaining: scheduled.slice(created.length).map(entryView) });
			throw new DgCliError(
				`apply stopped after ${created.length} of ${scheduled.length} entries: ${error instanceof Error ? error.message : String(error)}. Nothing was deleted.`,
			);
		}
		created.push(entryView(entry));
	}
	let result: Awaited<ReturnType<typeof verifyWeek>>["result"];
	try {
		({ result } = await verifyWeek(session, weekForMonday(plan.weekStart)));
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		print({ created, verificationError: reason });
		throw new DgCliError(`apply wrote all ${created.length} entries but verification failed: ${reason}. Run verify before applying again.`);
	}
	print({ created, verification: result });
	if (!result.exact) throw new DgCliError("apply finished but the week is not exactly 8h per weekday. Run verify and review the week in Clockify.");
}

/** Runs one dg clockout subcommand and prints its JSON result. */
export async function runClockout(sub: Subcommand, options: ClockoutOptions, deps: ClockoutDeps = {}): Promise<void> {
	const write = deps.write ?? ((text: string) => void process.stdout.write(text));
	const print = (value: unknown) => write(`${JSON.stringify(value)}\n`);
	const settings = readSettings(deps.env);
	const needsPlan = sub === "preview" || sub === "apply";
	if ((sub === "apply" || sub === "submit") && !options.confirm) throw new DgCliError(`${sub} needs --confirm. Nothing was written.`);
	const plan = needsPlan ? readPlan(options.plan) : undefined;
	const timeZone = effectiveTimeZone(options.timeZone, plan?.timeZone, settings.timeZone);

	if (sub === "week") {
		const today = options.today ?? dateInTimeZone((deps.now ?? (() => new Date()))(), timeZone);
		return print({ ...lastCompletedWorkweek(today), timeZone });
	}

	if (sub === "inspect") {
		const week = options.week ? weekForMonday(options.week) : lastCompletedWorkweek(dateInTimeZone((deps.now ?? (() => new Date()))(), timeZone));
		const historyDays = parseHistoryDays(options.historyDays);
		return print(await inspect(await connect(settings, timeZone, deps), week, historyDays));
	}

	if (plan) {
		const session = await connect(settings, timeZone, deps);
		if (sub === "apply") return apply(session, plan, print);
		const { week, scheduled, totals } = await planWeek(session, plan);
		return print({
			weekStart: week.weekStart,
			timeZone,
			dailyTotals: totals.map((day) => ({ date: day.date, existing: hours(day.existing), proposed: hours(day.proposed), total: hours(day.total) })),
			entries: scheduled.map(entryView),
		});
	}

	const week = requireWeek(options.week);
	const session = await connect(settings, timeZone, deps);
	if (sub === "verify") return print((await verifyWeek(session, week)).result);
	return print(await submit(session, week));
}
