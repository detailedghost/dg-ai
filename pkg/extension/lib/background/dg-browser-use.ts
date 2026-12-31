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
type Held = { agent: string; always: boolean; at: number };

const timeOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const heldOf = (value: unknown): Held | undefined => {
	const { agent, always, at } = (value ?? {}) as Partial<Held>;
	return typeof agent === "string" ? { agent, always: always === true, at: timeOf(at) } : undefined;
};

/** The agent sessions that hold an allowance or a login approval in dg's own browser. The pw daemon asks for it as its alive check, so removing an entry ends everything that session holds there. A removal wins over an answer that is still on its way. */
export function createDgBrowserUse({ storage, now = () => Date.now() }: { storage: Pick<AgentTabsStorage, "session">; now?: () => number }) {
	const read = async (key: string): Promise<unknown> => (await storage.session.get(key))[key];
	const all = async (): Promise<[string, Held][]> =>
		Object.entries(await storage.session.get(null)).flatMap(([key, value]) => {
			const held = key.startsWith(PREFIX) ? heldOf(value) : undefined;
			return held ? [[key.slice(PREFIX.length), held] as [string, Held]] : [];
		});

	/** True for a fixed time after a removal, and for a question that opened before it. */
	async function refuses(sessionId: string, askedAt = Number.POSITIVE_INFINITY): Promise<boolean> {
		const endedAt = Math.max(timeOf(await read(`${ENDED_PREFIX}${sessionId}`)), timeOf(await read(ENDED_ALL)));
		return endedAt > 0 && (now() - endedAt < DG_ENDED_MS || askedAt <= endedAt);
	}
	let last: Promise<unknown> = Promise.resolve();
	/** One change of the records at a time, so no change works on an old record. */
	function change<T>(task: () => Promise<T>): Promise<T> {
		const changed = last.then(task);
		last = changed.catch(() => undefined);
		return changed;
	}
	const markEnded = (sessionId: string): Promise<void> => storage.session.set({ [`${ENDED_PREFIX}${sessionId}`]: now() });
	async function remove(sessionId: string): Promise<void> {
		await markEnded(sessionId);
		await change(() => storage.session.remove(keyOf(sessionId)));
	}

	return {
		refuses,
		remove,
		/** False when the access was removed after the question opened, or a short time ago. */
		record: (sessionId: string, agent: string, viaAlways: boolean, askedAt: number): Promise<boolean> => change(async () => {
			const before = heldOf(await read(keyOf(sessionId)));
			await storage.session.set({ [keyOf(sessionId)]: { agent, always: viaAlways || before?.always === true, at: now() } });
			const turnedOff = viaAlways && askedAt <= timeOf(await read(ENDED_ALWAYS));
			if (!turnedOff && !(await refuses(sessionId, askedAt))) return true;
			await storage.session.remove(keyOf(sessionId));
			return false;
		}),
		async has(sessionId: string): Promise<boolean> {
			return heldOf(await read(keyOf(sessionId))) !== undefined;
		},
		/** The answer to the pw daemon's check, and the sign that its browser is still open. */
		async alive(sessionId: string): Promise<boolean> {
			if (heldOf(await read(keyOf(sessionId))) === undefined || (await refuses(sessionId))) return false;
			await storage.session.set({ [`${SEEN_PREFIX}${sessionId}`]: now() });
			return true;
		},
		async list(): Promise<DgBrowserUseView[]> {
			const stored = await storage.session.get(null);
			return (await all()).filter(([sessionId, { at }]) => now() - Math.max(at, timeOf(stored[`${SEEN_PREFIX}${sessionId}`])) < DG_SEEN_MS).map(([sessionId, { agent }]) => ({ sessionId, agent }));
		},
		async clear(): Promise<void> {
			await storage.session.set({ [ENDED_ALL]: now() });
			await change(async () => {
				for (const [sessionId] of await all()) await storage.session.remove(keyOf(sessionId));
			});
		},
		async removeAlways(): Promise<void> {
			await storage.session.set({ [ENDED_ALWAYS]: now() });
			await change(async () => {
				for (const [sessionId, held] of await all()) {
					if (!held.always) continue;
					await markEnded(sessionId);
					await storage.session.remove(keyOf(sessionId));
				}
			});
		},
	};
}

export type DgBrowserUse = ReturnType<typeof createDgBrowserUse>;
