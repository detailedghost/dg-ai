type Waiting = { name: string; go(): void };

/** Holds each pause until the test releases it. The same seed gives the same order; without a seed the first one goes first. */
export function steps(seed?: number) {
	const held: Waiting[] = [];
	let state = seed ?? 0;
	const random = (): number => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return state / 2 ** 32;
	};
	const pick = <T>(items: readonly T[]): T => items[seed === undefined ? 0 : Math.floor(random() * items.length)] as T;
	const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
	const release = (): void => {
		const next = pick(held);
		held.splice(held.indexOf(next), 1);
		next.go();
	};
	return {
		pick,
		settle,
		release,
		waiting: (): number => held.length,
		pause: (name = ""): Promise<void> => new Promise((go) => void held.push({ name, go })),
		/** Releases pauses until one with this name waits. */
		async until(name: string): Promise<void> {
			for (await settle(); !held.some((waiting) => waiting.name === name); await settle()) {
				if (held.length === 0) throw new Error(`nothing waits at ${name}`);
				release();
			}
		},
		/** Takes the pause with this name out, so only the returned function releases it. */
		take(name: string): () => void {
			const at = held.findIndex((waiting) => waiting.name === name);
			const [taken] = at < 0 ? [] : held.splice(at, 1);
			if (!taken) throw new Error(`nothing waits at ${name}`);
			return taken.go;
		},
		/** Takes any pause out, so only the returned function releases it. */
		takeAny(): () => void {
			const next = pick(held);
			held.splice(held.indexOf(next), 1);
			return next.go;
		},
		/** Releases pauses until none waits. */
		async drain(): Promise<void> {
			for (await settle(); held.length > 0; await settle()) release();
		},
		/** Releases pauses until each piece of work ended. */
		async all(...work: readonly Promise<unknown>[]): Promise<void> {
			let done = false;
			const ended = Promise.all(work).finally(() => (done = true));
			ended.catch(() => undefined);
			for (await settle(); !done; await settle()) {
				if (held.length === 0) throw new Error("the work waits for nothing");
				release();
			}
			await ended;
		},
	};
}
