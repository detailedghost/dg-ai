import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { standupDates } from "../src/standup";

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 9, 30);

describe("standupDates", () => {
	test("uses the day before on a mid-week day", () => {
		expect(standupDates(day(2026, 12, 3))).toEqual({
			date: "2026-12-03",
			title: "Standup - Thursday, December 3, 2026",
			previous: "2026-12-02",
		});
	});

	test("uses Friday on Monday", () => {
		expect(standupDates(day(2026, 12, 7))).toMatchObject({ date: "2026-12-07", previous: "2026-12-04" });
	});

	test("uses Friday on Saturday and Sunday", () => {
		expect(standupDates(day(2026, 12, 5)).previous).toBe("2026-12-04");
		expect(standupDates(day(2026, 12, 6)).previous).toBe("2026-12-04");
	});

	test("crosses a month and year boundary", () => {
		expect(standupDates(day(2027, 1, 1)).previous).toBe("2026-12-31");
	});

	test("takes an explicit date instead of the clock", () => {
		expect(standupDates(day(2020, 1, 1), "2026-03-02")).toEqual({
			date: "2026-03-02",
			title: "Standup - Monday, March 2, 2026",
			previous: "2026-02-27",
		});
	});

	test.each(["2026-3-2", "03/02/2026", "tomorrow", "2026-02-30", "2026-13-01"])("rejects %s", (value) => {
		expect(() => standupDates(day(2026, 12, 3), value)).toThrow("--date must be a real date as YYYY-MM-DD");
	});
});

describe("dg standup", () => {
	test("prints the dates as JSON", async () => {
		const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "index.ts"), "standup", "--date", "2026-12-07"], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		expect(code).toBe(0);
		expect(JSON.parse(out)).toEqual({ date: "2026-12-07", title: "Standup - Monday, December 7, 2026", previous: "2026-12-04" });
	});
});
