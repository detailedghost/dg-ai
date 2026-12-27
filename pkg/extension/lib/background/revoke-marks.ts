/** Counts the revokes of each subject, so an answer, a grant or a reply from before one can be told apart. */
export function createRevokeMarks() {
	const counts = new Map<string, number>();
	let all = 0;
	const keyOf = (subject: readonly string[]) => JSON.stringify(subject);

	/** Marks one subject, or every subject when none is given. */
	function note(subject?: readonly string[]): void {
		if (subject === undefined) all += 1;
		else counts.set(keyOf(subject), (counts.get(keyOf(subject)) ?? 0) + 1);
	}

	return {
		note,

		/** Tells later if one of the subjects was revoked since this call. */
		since(): (...subjects: readonly string[][]) => boolean {
			const [allBefore, before] = [all, new Map(counts)];
			return (...subjects) => all !== allBefore || subjects.some((subject) => counts.get(keyOf(subject)) !== before.get(keyOf(subject)));
		},

		/** Marks before and after the task, so a request that read a grant while it was being removed counts as older too. */
		async during(subject: readonly string[] | undefined, task: () => Promise<unknown>): Promise<void> {
			note(subject);
			try {
				await task();
			} finally {
				note(subject);
			}
		},
	};
}
