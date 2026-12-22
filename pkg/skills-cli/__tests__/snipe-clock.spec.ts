import { describe, expect, test } from "bun:test";
import { sleepUntil } from "../src/snipe/clock";
import { fakeClock } from "./snipe-fixtures";

describe("sleepUntil", () => {
	test.each([
		["3 hours ahead", 3 * 60 * 60 * 1000],
		["1 ms ahead", 1],
		["2.001 s ahead", 2001],
	])("returns at the first clock read at or after an instant %s", async (_name, ahead) => {
		const clock = fakeClock();
		const instant = new Date(clock.now().getTime() + ahead);
		const chunks: number[] = [];
		const sleep = (ms: number, signal?: AbortSignal) => {
			chunks.push(ms);
			return clock.sleep(ms, signal);
		};

		await sleepUntil(instant, { now: clock.now, sleep });

		expect(clock.now().getTime()).toBeGreaterThanOrEqual(instant.getTime());
		expect(clock.now().getTime() - instant.getTime()).toBeLessThan(5);
		expect(Math.max(...chunks)).toBeLessThanOrEqual(1000);
	});

	test("sleeps at most 1000 ms while more than 2 s remain and 5 ms at a time after that", async () => {
		const clock = fakeClock();
		const instant = new Date(clock.now().getTime() + 4500);
		const remaining: Array<[number, number]> = [];
		const sleep = (ms: number, signal?: AbortSignal) => {
			remaining.push([instant.getTime() - clock.now().getTime(), ms]);
			return clock.sleep(ms, signal);
		};

		await sleepUntil(instant, { now: clock.now, sleep });

		for (const [left, ms] of remaining) {
			if (left > 2000) expect(ms).toBeLessThanOrEqual(1000);
			else expect(ms).toBeLessThanOrEqual(5);
		}
	});

	test("returns at once for an instant that has passed", async () => {
		const clock = fakeClock();
		await sleepUntil(new Date(clock.now().getTime() - 1), { now: clock.now, sleep: clock.sleep });

		expect(clock.elapsed()).toBe(0);
	});
});
