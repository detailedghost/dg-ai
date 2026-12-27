import { describe, expect, it } from "bun:test";
import { runPool } from "../../../../scripts/record-pool";

describe("runPool", () => {
	it("runs every item and never exceeds the concurrency", async () => {
		let live = 0;
		let peak = 0;
		const seen: number[] = [];

		await runPool([1, 2, 3, 4, 5, 6], 2, async (item) => {
			live += 1;
			peak = Math.max(peak, live);
			await Bun.sleep(5);
			seen.push(item);
			live -= 1;
		});

		expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6]);
		expect(peak).toBe(2);
	});

	it("starts no new item after a failure and waits for the items in flight", async () => {
		const started: number[] = [];
		const finished: number[] = [];

		const run = runPool([1, 2, 3, 4, 5], 2, async (item) => {
			started.push(item);
			if (item === 1) throw new Error("boom");
			await Bun.sleep(30);
			finished.push(item);
		});

		await expect(run).rejects.toThrow("boom");
		expect(started).toEqual([1, 2]);
		expect(finished).toEqual([2]);
	});

	it("rejects with the first failure when several items fail", async () => {
		const run = runPool([1, 2], 2, async (item) => {
			await Bun.sleep(item * 10);
			throw new Error(`fail ${item}`);
		});

		await expect(run).rejects.toThrow("fail 1");
	});
});
