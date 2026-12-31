import { describe, expect, it } from "bun:test";
import { createDgBrowserUse, DG_ENDED_MS, DG_SEEN_MS } from "@/lib/background/dg-browser-use";

function setup() {
	const data: Record<string, unknown> = {};
	let clock = 1_000_000;
	const storage = {
		session: {
			get: async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] }),
			set: async (items: Record<string, unknown>) => void Object.assign(data, items),
			remove: async (key: string) => void delete data[key],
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
