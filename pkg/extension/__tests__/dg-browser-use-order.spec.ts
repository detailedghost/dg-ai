import { describe, expect, it } from "bun:test";
import { createDgBrowserUse, DG_ENDED_MS } from "@/lib/background/dg-browser-use";
import { steps } from "../../common/__tests__/utils/interleave";

function setup(at: ReturnType<typeof steps>) {
	const data: Record<string, unknown> = {};
	let clock = 1_000_000;
	const call = async <T>(name: string, effect: () => T): Promise<T> => {
		await at.pause(name);
		const result = effect();
		await at.pause(`${name} reply`);
		return result;
	};
	const storage = {
		session: {
			get: (key: string | null) => call("get", () => (key === null ? { ...data } : { [key]: data[key] })),
			set: (items: Record<string, unknown>) => call(`set ${Object.keys(items).join()}`, () => void Object.assign(data, items)),
			remove: (key: string) => call(`remove ${key}`, () => void delete data[key]),
		},
	};
	return { use: createDgBrowserUse({ storage: storage as never, now: () => clock }), now: () => clock, advance: (ms: number) => void (clock += ms) };
}

describe("the order of record changes", () => {
	it("Turn off ends a session whose late automatic answer is refused while a manual answer waits", async () => {
		const at = steps();
		const { use, now, advance } = setup(at);
		await at.all(use.record("a", "claude", true, now()));
		const askedAt = now();
		advance(1);
		const automatic = use.record("a", "claude", true, askedAt);
		const manual = use.record("a", "claude", false, askedAt);
		const off = use.removeAlways();
		await at.all(automatic, manual, off);
		const alive = use.alive("a");
		await at.all(alive);
		expect(await alive).toBe(false);
	});

	it("a new question after the end does not let an older waiting answer in", async () => {
		const at = steps();
		const { use, now, advance } = setup(at);
		const old = now();
		await at.all(use.record("a", "claude", true, old));
		advance(1);
		await at.all(use.removeAlways());
		advance(DG_ENDED_MS);
		await at.all(use.record("a", "claude", false, now()));
		const late = use.record("a", "claude", false, old);
		const alive = use.alive("a");
		await at.all(late, alive);
		expect([await late, await alive]).toEqual([false, true]);
	});

	it.each(["removeAlways", "clear"] as const)("a Turn off does not end a manual answer that came after %s ended the automatic one", async (first) => {
		const at = steps();
		const { use, now, advance } = setup(at);
		await at.all(use.record("a", "claude", true, now()));
		advance(1);
		await at.all(use[first]());
		advance(DG_ENDED_MS);
		const askedAt = now();
		advance(1);
		await at.all(use.removeAlways());
		const manual = use.record("a", "claude", false, askedAt);
		await at.all(manual);
		const alive = use.alive("a");
		await at.all(alive);
		expect([await manual, await alive]).toEqual([true, true]);
	});

	it("400 orders of answers, Stop, Revoke all and Turn off leave no ended access", async () => {
		for (let seed = 1; seed <= 400; seed += 1) {
			const at = steps(seed);
			const { use, now, advance } = setup(at);
			const answers: { session: string; always: boolean; askedAt: number; recorded?: boolean }[] = [];
			const ends: { session?: string; always?: boolean; at: number }[] = [];
			const work: Promise<unknown>[] = [];
			const answer = (always: boolean): void => {
				const asked = { session: at.pick(["a", "a", "a", "b"]), always, askedAt: now() - at.pick([0, 1, 2, 5]) };
				answers.push(asked);
				work.push(use.record(asked.session, "claude", always, asked.askedAt).then((recorded) => Object.assign(asked, { recorded })));
			};
			const end = (removal: { session?: string; always?: boolean }, task: () => Promise<void>): void => {
				ends.push({ ...removal, at: now() });
				work.push(task());
			};
			const operations: (() => void)[] = [
				() => answer(true),
				() => answer(true),
				() => answer(false),
				() => answer(false),
				() => {
					const session = at.pick(["a", "b"]);
					end({ session }, () => use.remove(session));
				},
				() => end({}, () => use.clear()),
				() => end({ always: true }, () => use.removeAlways()),
				() => end({ always: true }, () => use.removeAlways()),
				() => at.pick([true, false, false]) && advance(DG_ENDED_MS),
			];
			await at.all(use.record("a", "claude", true, now()));
			answers.push({ session: "a", always: true, askedAt: now(), recorded: true });
			for (let step = 0; step < 8; step += 1) {
				advance(at.pick([0, 1]));
				at.pick(operations)();
				for (let released = at.pick([0, 1, 4]); released > 0 && at.waiting() > 0; released -= 1) at.release();
				await at.settle();
			}
			await at.all(...work);
			const failed: string[] = [];
			for (const session of ["a", "b"]) {
				const alive = use.alive(session);
				await at.all(alive);
				const mine = answers.filter((asked) => asked.session === session);
				const lastEnd = (automatic: typeof mine): number =>
					ends.reduce((before, one) => {
						const hits = one.always ? automatic.some((asked) => asked.askedAt > before && asked.askedAt <= one.at) : one.session === undefined || one.session === session;
						return hits ? one.at : before;
					}, 0);
				const endedAt = lastEnd(mine.filter((asked) => asked.always && asked.recorded));
				const refusedUntil = lastEnd(mine.filter((asked) => asked.always)) + DG_ENDED_MS;
				if ((await alive) && !mine.some((asked) => asked.askedAt > endedAt)) failed.push(`seed ${seed}: ${session} is alive after it ended`);
				if (mine.some((asked) => !asked.always && asked.askedAt >= refusedUntil) && !(await alive)) failed.push(`seed ${seed}: a manual answer after the end of ${session} is lost`);
				const untouched = ends.every((one) => (one.session !== undefined && one.session !== session) || (one.always && !mine.some((asked) => asked.always)));
				if (untouched && mine.length > 0 && !(await alive)) failed.push(`seed ${seed}: ${session} lost an access that nobody ended`);
			}
			expect(failed).toEqual([]);
		}
	});
});
