import { describe, expect, it } from "bun:test";
import { createDgBrowserUse, DG_ENDED_MS, DG_SEEN_MS } from "@/lib/background/dg-browser-use";

function setup(slow: () => Promise<void> = async () => undefined) {
	const data: Record<string, unknown> = {};
	let clock = 1_000_000;
	const storage = {
		session: {
			get: async (key: string | null) => {
				const found = key === null ? { ...data } : { [key]: data[key] };
				await slow();
				return found;
			},
			set: async (items: Record<string, unknown>) => (await slow(), void Object.assign(data, items)),
			remove: async (key: string) => (await slow(), void delete data[key]),
		},
	};
	const create = () => createDgBrowserUse({ storage: storage as never, now: () => clock });
	return { use: create(), create, advance: (ms: number) => void (clock += ms), now: () => clock };
}

describe("the sessions that hold access in dg's browser", () => {
	it("refuses alive, a record and a new question for a fixed time after each kind of removal", async () => {
		for (const end of [(use: ReturnType<typeof setup>["use"]) => use.remove("a"), (use: ReturnType<typeof setup>["use"]) => use.clear(), (use: ReturnType<typeof setup>["use"]) => use.removeAlways()]) {
			const { use, advance, now, create } = setup();
			expect(await use.record("a", "claude", true, now())).toBe(true);
			expect(await use.alive("a")).toBe(true);
			await end(use);
			advance(DG_ENDED_MS - 1);
			expect(await use.alive("a")).toBe(false);
			expect(await create().refuses("a")).toBe(true);
			expect(await use.record("a", "claude", false, now())).toBe(false);
			expect(await use.has("a")).toBe(false);
			advance(1);
			expect(await use.refuses("a")).toBe(false);
			expect(await use.record("a", "claude", false, now())).toBe(true);
		}
	});

	it("never records an answer to a question that opened before the removal, however late it comes", async () => {
		const { use, advance, now } = setup();
		const askedAt = now();
		advance(1_000);
		await use.clear();
		advance(DG_ENDED_MS * 3);
		expect(await use.record("a", "claude", false, askedAt)).toBe(false);
		expect(await use.list()).toEqual([]);
	});

	it("Turn off wins over a login that Always gave and that is recorded after it", async () => {
		const { use, advance, now } = setup();
		const askedAt = now();
		advance(1_000);
		await use.removeAlways();
		expect(await use.record("a", "claude", true, askedAt)).toBe(false);
		expect(await use.has("a")).toBe(false);
		expect(await use.record("b", "claude", false, askedAt)).toBe(true);
		advance(1);
		expect(await use.record("c", "claude", true, now())).toBe(true);
	});

	it.each([
		["the automatic answer first", [true, false]],
		["the manual answer first", [false, true]],
	])("Turn off ends a session that got an automatic and a manual answer at the same time, %s", async (_name, answers) => {
		const { use, now, advance } = setup(() => Bun.sleep(1));
		expect(await Promise.all(answers.map((always) => use.record("a", "claude", always, now())))).toEqual([true, true]);
		advance(1);
		await use.removeAlways();
		expect(await use.has("a")).toBe(false);
	});

	it.each(["remove", "clear", "removeAlways"] as const)("%s wins over a record that is still being written", async (end) => {
		const { use, now } = setup(() => Bun.sleep(1));
		const record = use.record("a", "claude", true, now());
		await Promise.all([record, use[end]("a")]);
		expect(await use.has("a")).toBe(false);
		expect(await use.alive("a")).toBe(false);
	});

	it("a removal refuses at once, before the record that is still being written", async () => {
		let release = (): void => undefined;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let writes = 0;
		const { use, now } = setup(() => ((writes += 1) === 2 ? gate : Promise.resolve()));
		const record = use.record("a", "claude", false, now());
		while (writes < 2) await Bun.sleep(1);
		const removal = use.remove("a");
		await Bun.sleep(5);
		expect(await use.refuses("a")).toBe(true);
		release();
		await Promise.all([record, removal]);
		expect(await use.has("a")).toBe(false);
	});

	it("a removal of one session leaves the other session alone", async () => {
		const { use, now } = setup();
		await use.record("a", "claude", false, now());
		await use.record("b", "codex", false, now());
		await use.remove("a");
		expect(await use.alive("b")).toBe(true);
		expect(await use.list()).toEqual([{ sessionId: "b", agent: "codex" }]);
	});

	it("leaves a session out of the list once its browser stops asking, and shows it while it asks", async () => {
		const { use, advance, now } = setup();
		await use.record("a", "claude", false, now());
		for (let at = 0; at < DG_SEEN_MS * 2; at += 5_000) {
			advance(5_000);
			expect(await use.alive("a")).toBe(true);
		}
		expect(await use.list()).toHaveLength(1);
		advance(DG_SEEN_MS);
		expect(await use.list()).toEqual([]);
	});
});
