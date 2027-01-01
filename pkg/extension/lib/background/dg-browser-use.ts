import type { AgentTabsStorage } from "./agent-tabs";

const PREFIX = "dgBrowserUse:";
const SEEN_PREFIX = "dgBrowserSeen:";
const ENDED_PREFIX = "dgBrowserEnded:";
const ENDED_ALL = "dgBrowserEndedAll";
const ENDED_ALWAYS = "dgBrowserEndedAlways";
const keyOf = (sessionId: string): string => `${PREFIX}${sessionId}`;

/** Longer than the time in which a pw daemon ends its access after a removal: a 5 s timer, an 8 s alive timeout and 5 s for the reply. */
export const DG_ENDED_MS = 20_000;
/** A pw daemon asks every 5 s while it holds access, so a session that is silent for this long has no open dg browser. */
export const DG_SEEN_MS = 30_000;

export type DgBrowserUseView = { sessionId: string; agent: string };
/** `askedAt` is the time of the newest question, `always` that of the newest automatic answer or 0, and `endedAt` that of the last end before this access. */
type Held = { agent: string; askedAt: number; always: number; endedAt: number; at: number };

const timeOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const timesOf = (value: unknown): number[] => (Array.isArray(value) ? value.map(timeOf) : []);
const heldOf = (value: unknown): Held | undefined => {
	const { agent, askedAt, always, endedAt, at } = (value ?? {}) as Partial<Held>;
	return typeof agent === "string" ? { agent, askedAt: timeOf(askedAt), always: timeOf(always), endedAt: timeOf(endedAt), at: timeOf(at) } : undefined;
};

/** Runs one task after the other. */
function inTurn() {
	let last: Promise<unknown> = Promise.resolve();
	return <T>(task: () => Promise<T>): Promise<T> => {
		const result = last.then(task);
		last = result.catch(() => undefined);
		return result;
	};
}

/** The agent sessions that hold an allowance or a login approval in dg's own browser. The pw daemon asks for it as its alive check, so a removal ends everything that session holds there. A removal only writes its time. An access counts while its question is newer than each removal, so no late answer can bring one back. */
export function createDgBrowserUse({ storage, now = () => Date.now() }: { storage: Pick<AgentTabsStorage, "session">; now?: () => number }) {
	const marking = inTurn();
	const recording = inTurn();
	const mark = (key: string): Promise<void> => {
		const at = now();
		return marking(() => storage.session.set({ [key]: at }));
	};
	const markTurnedOff = (): Promise<void> => {
		const at = now();
		return marking(async () => storage.session.set({ [ENDED_ALWAYS]: [...timesOf((await storage.session.get(ENDED_ALWAYS))[ENDED_ALWAYS]), at] }));
	};

	function stateIn(stored: Record<string, unknown>, sessionId: string) {
		const held = heldOf(stored[keyOf(sessionId)]);
		const turnedOff = timesOf(stored[ENDED_ALWAYS]);
		const turnedOffAfter = (askedAt: number): number => turnedOff.find((at) => at >= askedAt) ?? 0;
		const stoppedAt = Math.max(timeOf(stored[`${ENDED_PREFIX}${sessionId}`]), timeOf(stored[ENDED_ALL]));
		const endedAt = Math.max(stoppedAt, held?.endedAt ?? 0, held && held.always > stoppedAt ? turnedOffAfter(held.always) : 0);
		const refuses = (askedAt: number, viaAlways = false): boolean => (viaAlways && turnedOffAfter(askedAt) > 0) || (endedAt > 0 && (now() - endedAt < DG_ENDED_MS || askedAt <= endedAt));
		return { held: held && !refuses(held.askedAt) ? held : undefined, endedAt, refuses };
	}
	const stateOf = async (sessionId: string) => stateIn(await storage.session.get(null), sessionId);

	return {
		remove: (sessionId: string): Promise<void> => mark(`${ENDED_PREFIX}${sessionId}`),
		/** True for a fixed time after a removal, and for a question that opened before it. */
		refuses: async (sessionId: string, askedAt = Number.POSITIVE_INFINITY): Promise<boolean> => (await stateOf(sessionId)).refuses(askedAt),
		/** False when the access was removed after the question opened, or a short time ago. */
		record: (sessionId: string, agent: string, viaAlways: boolean, askedAt: number): Promise<boolean> =>
			recording(async () => {
				const { held, endedAt, refuses } = await stateOf(sessionId);
				if (refuses(askedAt, viaAlways)) return false;
				const next: Held = { agent, askedAt: Math.max(held?.askedAt ?? 0, askedAt), always: Math.max(held?.always ?? 0, viaAlways ? askedAt : 0), endedAt, at: now() };
				await storage.session.set({ [keyOf(sessionId)]: next });
				return !(await stateOf(sessionId)).refuses(askedAt, viaAlways);
			}),
		has: async (sessionId: string): Promise<boolean> => (await stateOf(sessionId)).held !== undefined,
		/** The answer to the pw daemon's check, and the sign that its browser is still open. */
		async alive(sessionId: string): Promise<boolean> {
			if ((await stateOf(sessionId)).held === undefined) return false;
			await storage.session.set({ [`${SEEN_PREFIX}${sessionId}`]: now() });
			return true;
		},
		async list(): Promise<DgBrowserUseView[]> {
			const stored = await storage.session.get(null);
			return Object.keys(stored).flatMap((key) => {
				if (!key.startsWith(PREFIX)) return [];
				const sessionId = key.slice(PREFIX.length);
				const { held } = stateIn(stored, sessionId);
				return held && now() - Math.max(held.at, timeOf(stored[`${SEEN_PREFIX}${sessionId}`])) < DG_SEEN_MS ? [{ sessionId, agent: held.agent }] : [];
			});
		},
		clear: (): Promise<void> => mark(ENDED_ALL),
		removeAlways: markTurnedOff,
	};
}

export type DgBrowserUse = ReturnType<typeof createDgBrowserUse>;
