export class ClockOverrun extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ClockOverrun";
	}
}

const DELIVERY_MARGIN_MS = 100;

type ClockStep = { op: string; ms?: number; frame?: Record<string, unknown> };

export class ScenarioClock {
	private armedAt: number | undefined;
	private lastSendAt: number | undefined;

	constructor(private readonly now: () => number = Date.now) {}

	note(step: ClockStep): void {
		if (step.op === "advance") {
			this.armedAt = undefined;
			this.lastSendAt = undefined;
		} else if (step.op === "send" && typeof step.frame?.timeoutMs === "number") {
			this.armedAt = this.now();
			this.lastSendAt = undefined;
		} else if (step.op === "send" && this.armedAt !== undefined) {
			this.lastSendAt = this.now();
		}
	}

	check(step: ClockStep): void {
		if (step.op !== "advance" || step.ms === undefined || this.armedAt === undefined || this.lastSendAt === undefined) return;
		const late = this.lastSendAt - this.armedAt;
		if (late + DELIVERY_MARGIN_MS >= step.ms) {
			throw new ClockOverrun(`a frame went out ${late} ms after the timer was armed, too close to its ${step.ms} ms for the daemon to read it before the timer`);
		}
	}
}

export async function retryOnClockOverrun<T>(run: () => Promise<T>, attempts: number): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await run();
		} catch (error) {
			if (!(error instanceof ClockOverrun) || attempt >= attempts) throw error;
		}
	}
}
