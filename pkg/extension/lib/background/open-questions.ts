/** Shares one open question per key; a question that a revoke made stale is not shared with a newer request. */
export function createOpenQuestions<T>() {
	const open = new Map<string, { answer: Promise<T>; stale: () => boolean }>();
	return {
		share(key: string, stale: () => boolean, ask: () => Promise<T>): Promise<T> {
			const held = open.get(key);
			if (held && !held.stale()) return held.answer;
			const entry = { answer: ask(), stale };
			open.set(key, entry);
			void entry.answer.finally(() => open.get(key) === entry && open.delete(key)).catch(() => undefined);
			return entry.answer;
		},
	};
}
