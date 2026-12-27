/** Counts the revokes of each subject, so an answer, a grant or a reply from before one can be told apart. */
export function createRevokeMarks() {
	const counts = new Map<string, number>();
	const running = new Map<string, number>();
	const EVERY = "every";
	const keyOf = (subject: readonly string[] | undefined) => (subject === undefined ? EVERY : JSON.stringify(subject));
	const listeners = new Set<() => void>();
	const step = (map: Map<string, number>, key: string, by: number) => void map.set(key, (map.get(key) ?? 0) + by);

	return {
		/** Tells later if one of the subjects was revoked since this call, or if a revoke of one is not done. */
		since(): (...subjects: readonly string[][]) => boolean {
			const before = new Map(counts);
			return (...subjects) =>
				[undefined, ...subjects].map(keyOf).some((key) => (running.get(key) ?? 0) > 0 || counts.get(key) !== before.get(key));
		},

		/** Runs a function at the start of each revoke, until the returned function ends that. */
		atRevoke(run: () => void): () => void {
			listeners.add(run);
			return () => void listeners.delete(run);
		},

		/** Runs the removal of one subject, or of every subject when none is given, as one revoke. A request that arrives before the removal is done counts as revoked too. */
		async during(subject: readonly string[] | undefined, task: () => Promise<unknown>): Promise<void> {
			const key = keyOf(subject);
			step(counts, key, 1);
			step(running, key, 1);
			for (const run of listeners) run();
			try {
				await task();
			} finally {
				step(running, key, -1);
				step(counts, key, 1);
			}
		},
	};
}
