import type { Sleep } from "./driver";

export const COARSE_MAX_MS = 1000;
export const FINE_WINDOW_MS = 2000;
export const FINE_STEP_MS = 5;

export type ClockDeps = { now: () => Date; sleep: Sleep };

/** Sleeps in coarse chunks until 2 s remain, then in 5 ms chunks; returns at the first clock read at or after the instant. */
export async function sleepUntil(instant: Date, deps: ClockDeps): Promise<void> {
	for (;;) {
		const remaining = instant.getTime() - deps.now().getTime();
		if (remaining <= 0) return;
		await deps.sleep(remaining > FINE_WINDOW_MS ? Math.min(COARSE_MAX_MS, remaining - FINE_WINDOW_MS) : Math.min(FINE_STEP_MS, remaining));
	}
}
