import { describe, expect, test } from "bun:test";
import { weekForMonday } from "@dg/common";
import {
	type ExistingEntry,
	type ResolvedEntry,
	assertExactDays,
	findOne,
	hasBlockingApproval,
	parsePlan,
	schedule,
	totalsFor,
} from "../src/clockout/plan";

const week = weekForMonday("2026-03-09");
const entry = (extra: Record<string, unknown> = {}) => ({ date: "2026-03-10", project: "Project A", minutes: 60, ...extra });
const plan = (entries: unknown[], extra: Record<string, unknown> = {}) => ({ weekStart: "2026-03-09", entries, ...extra });

describe("clockout plan validation", () => {
	test("accepts the documented shape", () => {
		const parsed = parsePlan(plan([entry({ task: "Meetings", description: "Sync" })], { timeZone: "UTC" }));

		expect(parsed.entries).toEqual([{ date: "2026-03-10", project: "Project A", minutes: 60, task: "Meetings", description: "Sync" }]);
		expect(parsed.timeZone).toBe("UTC");
	});

	test.each([
		["a date outside the week", entry({ date: "2026-03-16" })],
		["a weekend date", entry({ date: "2026-03-14" })],
		["an empty project", entry({ project: "  " })],
		["zero minutes", entry({ minutes: 0 })],
		["negative minutes", entry({ minutes: -5 })],
		["fractional minutes", entry({ minutes: 7.5 })],
		["minutes as text", entry({ minutes: "60" })],
		["an empty task", entry({ task: "" })],
	])("rejects %s", (_name, bad) => {
		expect(() => parsePlan(plan([bad]))).toThrow("plan.entries[0]");
	});

	test("rejects a weekStart that is not a Monday", () => {
		expect(() => parsePlan({ weekStart: "2026-03-10", entries: [] })).toThrow();
	});

	test("rejects a plan without an entries list", () => {
		expect(() => parsePlan({ weekStart: "2026-03-09" })).toThrow("plan.entries");
	});
});

describe("clockout name resolution", () => {
	const items = [{ name: "Project A" }, { name: "Project B" }];

	test("matches case-insensitively", () => {
		expect(findOne(items, "project a", "project")).toBe(items[0]);
	});

	test("fails on zero matches", () => {
		expect(() => findOne(items, "Missing", "project")).toThrow('No live project is named "Missing"');
	});

	test("fails on two matches", () => {
		expect(() => findOne([...items, { name: "PROJECT A" }], "project a", "project")).toThrow("2 live projects");
	});
});

const line = (date: string, minutes: number): ResolvedEntry => ({
	date,
	projectId: "p",
	billable: false,
	taskId: null,
	project: "Project A",
	task: null,
	description: "",
	minutes,
});

const existing = (date: string, start: string, end: string): ExistingEntry => ({
	date,
	start: new Date(`${date}T${start}:00Z`),
	end: new Date(`${date}T${end}:00Z`),
	projectId: "p",
	taskId: null,
	description: "",
});

describe("clockout scheduling", () => {
	test("starts at 09:00 local and chains entries", () => {
		const out = schedule(week, "UTC", [], [line("2026-03-10", 60), line("2026-03-10", 30)]);

		expect(out.map((item) => [item.start.toISOString(), item.end.toISOString()])).toEqual([
			["2026-03-10T09:00:00.000Z", "2026-03-10T10:00:00.000Z"],
			["2026-03-10T10:00:00.000Z", "2026-03-10T10:30:00.000Z"],
		]);
	});

	test("starts after the last existing entry of that day", () => {
		const out = schedule(week, "UTC", [existing("2026-03-10", "09:00", "11:15")], [line("2026-03-10", 60)]);

		expect(out[0]?.start.toISOString()).toBe("2026-03-10T11:15:00.000Z");
	});

	test("uses local 09:00 in a non-UTC zone", () => {
		const out = schedule(week, "America/New_York", [], [line("2026-03-10", 60)]);

		expect(out[0]?.start.toISOString()).toBe("2026-03-10T13:00:00.000Z");
	});

	test("refuses entries that cross local midnight", () => {
		expect(() => schedule(week, "UTC", [existing("2026-03-10", "09:00", "23:00")], [line("2026-03-10", 120)])).toThrow("local midnight");
	});
});

describe("clockout daily totals", () => {
	test("names the weekday, date, existing, proposed and total hours", () => {
		const base = [existing("2026-03-10", "09:00", "11:00")];
		const proposed = schedule(week, "UTC", base, [line("2026-03-10", 330)]);

		expect(() => assertExactDays(totalsFor(week, base, proposed))).toThrow(
			"Tuesday 2026-03-10: existing 2h, proposed 5.5h, total 7.5h",
		);
	});

	test("passes when every weekday totals exactly 8h", () => {
		const lines = week.dates.map((date) => line(date, 480));
		expect(() => assertExactDays(totalsFor(week, [], schedule(week, "UTC", [], lines)))).not.toThrow();
	});
});

describe("clockout approval check", () => {
	const detail = (state: string, start: string, userId = "u1") => ({
		approvalRequest: { owner: { userId }, dateRange: { start }, status: { state } },
	});
	const monday = new Date("2026-03-09T00:00:00Z");

	test("refuses a pending request for the same instant written differently", () => {
		expect(hasBlockingApproval([detail("PENDING", "2026-03-09T00:00:00.000Z")], "u1", monday)).toBe(true);
	});

	test("refuses an approved request", () => {
		expect(hasBlockingApproval([detail("APPROVED", "2026-03-09T00:00:00Z")], "u1", monday)).toBe(true);
	});

	test("ignores another week, another user and a withdrawn request", () => {
		const details = [
			detail("PENDING", "2026-03-02T00:00:00Z"),
			detail("PENDING", "2026-03-09T00:00:00Z", "u2"),
			detail("WITHDRAWN_APPROVAL", "2026-03-09T00:00:00Z"),
		];

		expect(hasBlockingApproval(details, "u1", monday)).toBe(false);
	});
});
