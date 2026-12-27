import type { AgentTabsStorage } from "./agent-tabs";

const PREFIX = "dgBrowserUse:";
const keyOf = (sessionId: string): string => `${PREFIX}${sessionId}`;

export type DgBrowserUseView = { sessionId: string; agent: string };
type Held = { agent: string; always: boolean };

const heldOf = (value: unknown): Held | undefined => {
	const { agent, always } = (value ?? {}) as Partial<Held>;
	return typeof agent === "string" ? { agent, always: always === true } : undefined;
};

/** The agent sessions that hold an allowance or a login approval in dg's own browser. The pw daemon asks for it as its alive check, so removing an entry ends everything that session holds there. */
export function createDgBrowserUse({ storage }: { storage: Pick<AgentTabsStorage, "session"> }) {
	const all = async (): Promise<[string, Held][]> =>
		Object.entries(await storage.session.get(null)).flatMap(([key, value]) => {
			const held = key.startsWith(PREFIX) ? heldOf(value) : undefined;
			return held ? [[key.slice(PREFIX.length), held] as [string, Held]] : [];
		});

	return {
		async record(sessionId: string, agent: string, viaAlways: boolean): Promise<void> {
			const before = heldOf((await storage.session.get(keyOf(sessionId)))[keyOf(sessionId)]);
			await storage.session.set({ [keyOf(sessionId)]: { agent, always: viaAlways || before?.always === true } });
		},
		async has(sessionId: string): Promise<boolean> {
			return heldOf((await storage.session.get(keyOf(sessionId)))[keyOf(sessionId)]) !== undefined;
		},
		async list(): Promise<DgBrowserUseView[]> {
			return (await all()).map(([sessionId, { agent }]) => ({ sessionId, agent }));
		},
		async remove(sessionId: string): Promise<void> {
			await storage.session.remove(keyOf(sessionId));
		},
		async clear(): Promise<void> {
			for (const [sessionId] of await all()) await storage.session.remove(keyOf(sessionId));
		},
		async removeAlways(): Promise<void> {
			for (const [sessionId, held] of await all()) if (held.always) await storage.session.remove(keyOf(sessionId));
		},
	};
}

export type DgBrowserUse = ReturnType<typeof createDgBrowserUse>;
