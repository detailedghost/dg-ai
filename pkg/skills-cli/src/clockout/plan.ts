import { DgCliError, type WeekRange, addDays, weekForMonday, zonedDateTimeToUtc } from "@dg/common";
import type { ApprovalDetail } from "./client";

export type PlanEntry = { date: string; project: string; task?: string; description?: string; minutes: number };
export type Plan = { weekStart: string; timeZone?: string; entries: PlanEntry[] };

export type ExistingEntry = {
	date: string;
	start: Date;
	end: Date;
	projectId: string | null;
	taskId: string | null;
	description: string;
};

export type ResolvedEntry = {
	date: string;
	projectId: string;
	billable: boolean;
	taskId: string | null;
	project: string;
	task: string | null;
	description: string;
	minutes: number;
};

export type ScheduledEntry = ResolvedEntry & { start: Date; end: Date };
export type DayTotal = { date: string; existing: number; proposed: number; total: number };

export const DAY_SECONDS = 8 * 3600;
const START_OF_DAY = "09:00";

export const hours = (seconds: number): number => Math.round((seconds / 3600) * 100) / 100;

export const secondsOf = (entries: ExistingEntry[]): number =>
	entries.reduce((sum, entry) => sum + Math.round((entry.end.getTime() - entry.start.getTime()) / 1000), 0);

function dayLabel(date: string): string {
	const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
	return `${weekday} ${date}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(raw: unknown, index: number, week: WeekRange): PlanEntry {
	const where = `plan.entries[${index}]`;
	if (!isObject(raw)) throw new DgCliError(`${where} must be an object`);
	const { date, project, task, description, minutes } = raw;
	if (typeof date !== "string" || !week.dates.includes(date))
		throw new DgCliError(`${where}.date must be a day from ${week.weekStart} to ${week.weekEnd}`);
	if (typeof project !== "string" || project.trim() === "") throw new DgCliError(`${where}.project must be a non-empty string`);
	if (task !== undefined && (typeof task !== "string" || task.trim() === "")) throw new DgCliError(`${where}.task must be a non-empty string`);
	if (description !== undefined && typeof description !== "string") throw new DgCliError(`${where}.description must be a string`);
	if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes <= 0)
		throw new DgCliError(`${where}.minutes must be a positive integer`);
	return {
		date,
		project,
		minutes,
		...(task === undefined ? {} : { task: task as string }),
		...(description === undefined ? {} : { description }),
	};
}

export function parsePlan(raw: unknown): Plan {
	if (!isObject(raw)) throw new DgCliError("plan must be a JSON object");
	const { weekStart, timeZone, entries } = raw;
	if (typeof weekStart !== "string") throw new DgCliError("plan.weekStart must be a YYYY-MM-DD string");
	const week = weekForMonday(weekStart);
	if (timeZone !== undefined && (typeof timeZone !== "string" || timeZone === "")) throw new DgCliError("plan.timeZone must be a non-empty string");
	if (!Array.isArray(entries)) throw new DgCliError("plan.entries must be a list");
	return {
		weekStart,
		entries: entries.map((entry, index) => parseEntry(entry, index, week)),
		...(timeZone === undefined ? {} : { timeZone }),
	};
}

export function findOne<T extends { name: string }>(items: T[], name: string, kind: string): T {
	const wanted = name.trim().toLowerCase();
	const matches = items.filter((item) => item.name.trim().toLowerCase() === wanted);
	const [match] = matches;
	if (!match) throw new DgCliError(`No live ${kind} is named "${name}"`);
	if (matches.length > 1) throw new DgCliError(`${matches.length} live ${kind}s are named "${name}"; rename one in Clockify`);
	return match;
}

export function totalsFor(week: WeekRange, existing: ExistingEntry[], proposed: ScheduledEntry[] = []): DayTotal[] {
	return week.dates.map((date) => {
		const existingSeconds = secondsOf(existing.filter((entry) => entry.date === date));
		const proposedSeconds = proposed.filter((entry) => entry.date === date).reduce((sum, entry) => sum + entry.minutes * 60, 0);
		return { date, existing: existingSeconds, proposed: proposedSeconds, total: existingSeconds + proposedSeconds };
	});
}

export function schedule(week: WeekRange, timeZone: string, existing: ExistingEntry[], lines: ResolvedEntry[]): ScheduledEntry[] {
	const scheduled: ScheduledEntry[] = [];
	for (const date of week.dates) {
		const limit = zonedDateTimeToUtc(addDays(date, 1), "00:00", timeZone).getTime();
		let cursor = Math.max(
			zonedDateTimeToUtc(date, START_OF_DAY, timeZone).getTime(),
			...existing.filter((entry) => entry.date === date).map((entry) => entry.end.getTime()),
		);
		for (const line of lines.filter((candidate) => candidate.date === date)) {
			const end = cursor + line.minutes * 60_000;
			if (end > limit) throw new DgCliError(`${dayLabel(date)}: the entries do not fit before local midnight`);
			scheduled.push({ ...line, start: new Date(cursor), end: new Date(end) });
			cursor = end;
		}
	}
	return scheduled;
}

export function assertExactDays(totals: DayTotal[]): void {
	const off = totals.filter((day) => day.total !== DAY_SECONDS);
	if (off.length === 0) return;
	const lines = off.map(
		(day) => `${dayLabel(day.date)}: existing ${hours(day.existing)}h, proposed ${hours(day.proposed)}h, total ${hours(day.total)}h`,
	);
	throw new DgCliError(`${lines.join("; ")}. Every weekday must total exactly 8h.`);
}

const BLOCKING_STATES = new Set(["PENDING", "APPROVED"]);

export function hasBlockingApproval(details: ApprovalDetail[], userId: string, periodStart: Date): boolean {
	return details.some(
		({ approvalRequest }) =>
			approvalRequest.owner.userId === userId &&
			BLOCKING_STATES.has(approvalRequest.status.state) &&
			Date.parse(approvalRequest.dateRange.start) === periodStart.getTime(),
	);
}
