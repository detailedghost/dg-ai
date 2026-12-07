import { afterEach, describe, expect, it } from "bun:test";
import {
	addDays,
	dateInTimeZone,
	lastCompletedWorkweek,
	weekForMonday,
	zonedDateTimeToUtc,
} from "../src/zoned-date";

const DST_ZONE = "America/New_York";

describe("addDays", () => {
	it.each([
		["2026-01-30", 3, "2026-02-02"],
		["2026-12-31", 1, "2027-01-01"],
		["2028-02-28", 1, "2028-02-29"],
		["2026-03-02", -1, "2026-03-01"],
	])("shifts %p by %p days to %p", (date, days, expected) => {
		expect(addDays(date, days)).toBe(expected);
	});

	it.each(["2026-02-30", "2026-13-01", "2026-1-01", "not-a-date", "2027-02-29"])("rejects %p", (date) => {
		expect(() => addDays(date, 1)).toThrow(/^date: /);
	});
});

describe("weekForMonday", () => {
	it("returns the Monday-Friday range for a Monday", () => {
		expect(weekForMonday("2026-12-07")).toEqual({
			weekStart: "2026-12-07",
			weekEnd: "2026-12-11",
			dates: ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"],
		});
	});

	it("crosses a month end", () => {
		expect(weekForMonday("2026-11-30").dates).toEqual([
			"2026-11-30",
			"2026-12-01",
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
		]);
	});

	it("crosses a year end", () => {
		expect(weekForMonday("2029-12-31").weekEnd).toBe("2030-01-04");
	});

	it("includes a leap day", () => {
		expect(weekForMonday("2028-02-28").dates).toContain("2028-02-29");
	});

	it("throws for a day that is not a Monday", () => {
		expect(() => weekForMonday("2026-12-08")).toThrow('monday: "2026-12-08" is not a Monday');
	});
});

describe("lastCompletedWorkweek", () => {
	it.each([
		["2026-12-07", "2026-11-30"],
		["2026-12-09", "2026-11-30"],
		["2026-12-11", "2026-11-30"],
		["2026-12-12", "2026-12-07"],
		["2026-12-13", "2026-12-07"],
	])("given today %p starts the week on %p", (today, weekStart) => {
		const week = lastCompletedWorkweek(today);
		expect(week.weekStart).toBe(weekStart);
		expect(week.dates).toHaveLength(5);
		expect(week.weekEnd).toBe(addDays(weekStart, 4));
	});

	it("crosses a year end", () => {
		expect(lastCompletedWorkweek("2027-01-02")).toMatchObject({ weekStart: "2026-12-28", weekEnd: "2027-01-01" });
	});

	it("rejects an invalid date", () => {
		expect(() => lastCompletedWorkweek("2026-02-30")).toThrow(/^today: /);
	});
});

describe("dateInTimeZone", () => {
	it("reads the calendar date in the zone", () => {
		const instant = new Date("2026-12-08T03:00:00Z");
		expect(dateInTimeZone(instant, "UTC")).toBe("2026-12-08");
		expect(dateInTimeZone(instant, DST_ZONE)).toBe("2026-12-07");
	});

	it("rejects an unknown zone", () => {
		expect(() => dateInTimeZone(new Date(), "Nowhere/Place")).toThrow('timeZone: unknown time zone "Nowhere/Place"');
	});
});

describe("zonedDateTimeToUtc", () => {
	it("converts in UTC", () => {
		expect(zonedDateTimeToUtc("2026-12-07", "09:00", "UTC").toISOString()).toBe("2026-12-07T09:00:00.000Z");
	});

	it("applies standard and daylight offsets", () => {
		expect(zonedDateTimeToUtc("2026-01-05", "09:00", DST_ZONE).toISOString()).toBe("2026-01-05T14:00:00.000Z");
		expect(zonedDateTimeToUtc("2026-07-06", "09:00:30", DST_ZONE).toISOString()).toBe("2026-07-06T13:00:30.000Z");
	});

	it.each(["2026-03-06", "2026-03-09", "2026-10-30", "2026-11-02"])(
		"round-trips across a DST change on %p",
		(date) => {
			for (const zone of [DST_ZONE, "UTC"]) {
				const instant = zonedDateTimeToUtc(date, "23:30", zone);
				expect(dateInTimeZone(instant, zone)).toBe(date);
			}
		},
	);

	it("shifts a time in a spring-forward gap forward", () => {
		expect(zonedDateTimeToUtc("2026-03-08", "02:30", DST_ZONE).toISOString()).toBe("2026-03-08T07:30:00.000Z");
	});

	it("takes the earlier instant for a repeated fall-back time", () => {
		expect(zonedDateTimeToUtc("2026-11-01", "01:30", DST_ZONE).toISOString()).toBe("2026-11-01T05:30:00.000Z");
	});

	it.each(["9:00", "24:00", "09:60", "09:00:61", "0900", ""])("rejects the time %p", (time) => {
		expect(() => zonedDateTimeToUtc("2026-12-07", time, "UTC")).toThrow(/^time: /);
	});

	it("rejects an unknown zone", () => {
		expect(() => zonedDateTimeToUtc("2026-12-07", "09:00", "Mars/Base")).toThrow(
			'timeZone: unknown time zone "Mars/Base"',
		);
	});

	it("rejects an invalid date", () => {
		expect(() => zonedDateTimeToUtc("2026-02-30", "09:00", "UTC")).toThrow(/^date: /);
	});
});

describe("host time zone independence", () => {
	const original = process.env.TZ;
	afterEach(() => {
		if (original === undefined) delete process.env.TZ;
		else process.env.TZ = original;
	});

	it("gives the same results with a non-UTC host zone", () => {
		process.env.TZ = "Pacific/Kiritimati";
		expect(new Date(Date.UTC(2026, 0, 1)).getHours()).not.toBe(0);
		expect(lastCompletedWorkweek("2026-12-09").weekStart).toBe("2026-11-30");
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
		expect(dateInTimeZone(new Date("2026-12-08T03:00:00Z"), DST_ZONE)).toBe("2026-12-07");
		expect(zonedDateTimeToUtc("2026-11-01", "01:30", DST_ZONE).toISOString()).toBe("2026-11-01T05:30:00.000Z");
	});
});
