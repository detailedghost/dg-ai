import { describe, expect, it } from "bun:test";
import { ClockOverrun, ScenarioClock, retryOnClockOverrun } from "./scenario-clock";

const arm = { op: "send", socket: "C", frame: { type: "cli-proto-request", timeoutMs: 300 } };
const progress = { op: "send", socket: "E", frame: { type: "proto-browser-progress" } };

describe("ScenarioClock", () => {
	it("passes an advance when the frame that races the timer went out in time", () => {
		let now = 1000;
		const clock = new ScenarioClock(() => now);
		clock.note(arm);
		now = 1150;
		clock.note(progress);
		now = 1400;

		expect(() => clock.check({ op: "advance", ms: 300 })).not.toThrow();
	});

	it("throws ClockOverrun when the racing frame went out after the timer could have fired", () => {
		let now = 1000;
		const clock = new ScenarioClock(() => now);
		clock.note(arm);
		now = 1300;
		clock.note(progress);

		expect(() => clock.check({ op: "advance", ms: 300 })).toThrow(ClockOverrun);
	});

	it("leaves room for the daemon to read the racing frame before the timer", () => {
		let now = 1000;
		const clock = new ScenarioClock(() => now);
		clock.note(arm);
		now = 1250;
		clock.note(progress);

		expect(() => clock.check({ op: "advance", ms: 300 })).toThrow(ClockOverrun);
	});

	it("does not judge an advance that follows no racing frame", () => {
		let now = 1000;
		const clock = new ScenarioClock(() => now);
		clock.note(arm);
		now = 99_000;

		expect(() => clock.check({ op: "advance", ms: 300 })).not.toThrow();
	});

	it("starts again after an advance", () => {
		let now = 1000;
		const clock = new ScenarioClock(() => now);
		clock.note(arm);
		now = 1100;
		clock.note(progress);
		clock.note({ op: "advance", ms: 300 });
		now = 9000;
		clock.note(progress);

		expect(() => clock.check({ op: "advance", ms: 300 })).not.toThrow();
	});
});

describe("retryOnClockOverrun", () => {
	it("runs again after a ClockOverrun and returns the first clean result", async () => {
		let calls = 0;

		const result = await retryOnClockOverrun(async () => {
			calls += 1;
			if (calls < 3) throw new ClockOverrun("slow");
			return "ok";
		}, 5);

		expect(result).toBe("ok");
		expect(calls).toBe(3);
	});

	it("rethrows any other error at once", async () => {
		let calls = 0;

		const run = retryOnClockOverrun(async () => {
			calls += 1;
			throw new Error("broken");
		}, 5);

		await expect(run).rejects.toThrow("broken");
		expect(calls).toBe(1);
	});

	it("rethrows the ClockOverrun after the last attempt", async () => {
		let calls = 0;

		const run = retryOnClockOverrun(async () => {
			calls += 1;
			throw new ClockOverrun("slow");
		}, 3);

		await expect(run).rejects.toBeInstanceOf(ClockOverrun);
		expect(calls).toBe(3);
	});
});
