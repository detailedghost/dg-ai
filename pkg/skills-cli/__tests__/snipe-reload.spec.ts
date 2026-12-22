import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runSnipe } from "../src/snipe";
import type { Recipe } from "../src/snipe/recipe";
import { saveRecipe } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, PHI_TEXT, STOPPED_TEXT, type TempHome, checkFlow, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = `${FAKE_ORIGIN}/item`;
const LIST = `${FAKE_ORIGIN}/new`;
const START = Date.parse("2027-01-15T12:00:00Z");
const AT = 600_000;
const timed = { at: "2027-01-15T12:10:00Z" };

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let log: string[];

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState({ drawer: true, ...state }), { clock });
}

beforeEach(() => {
	home = tempHome();
	clock = fakeClock();
	log = [];
	arm();
	saveRecipe(home.paths, validRecipe());
});

afterEach(() => {
	try {
		checkFlow(fake);
		expect(fake.buyPosts()).toBe(0);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

async function run(extra: Record<string, unknown> = {}) {
	const out: string[] = [];
	const code = await runSnipe(
		"run",
		["fake-shop"],
		{ ext: true, item: ITEM, stopAtReview: true, ...extra },
		{
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: (line) => void log.push(line),
			now: clock.now,
			sleep: clock.sleep,
			random: () => 0.5,
			assertExtension: () => {},
			ext: { ...fake.deps },
			notice: async () => "sent",
		},
	);
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

const reloads = () => fake.requests().filter((entry) => entry.verb === "reload").map((entry) => entry.at - AT);

describe("a timed run whose reload takes some time", () => {
	test.each([300, 700, 1_000, 1_500, 4_000])("clicks only on the new page after %d ms, for --item", async (ms) => {
		fake.slowLoads(ms);
		const { result } = await run(timed);
		expect(fake.oldPageClicks()).toEqual([]);
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(fake.state.cart).toBe(1);
		expect(reloads()).toEqual([0]);
	});

	test.each([300, 1_500, 4_000])("clicks only on the new page after %d ms, for --find", async (ms) => {
		fake.slowLoads(ms);
		const { result } = await run({ ...timed, item: LIST, find: "Item A" });
		expect(fake.oldPageClicks()).toEqual([]);
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(fake.state.cart).toBe(1);
	});
});

test("an untimed run on a tab that shows the item already waits for the page of its own open", async () => {
	expect((await run({ stopAtReview: undefined, dryRun: true })).code).toBe(0);
	fake.slowLoads(1_500);
	const { result } = await run();
	expect(fake.oldPageClicks()).toEqual([]);
	expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	expect(fake.state.cart).toBe(1);
});

describe("the wait for the new page", () => {
	const far = { releaseAt: START + AT + 900_000 };

	test("the first mark comes before the time, so the reload goes out at the time", async () => {
		await run(timed);
		const all = fake.requests();
		const index = all.findIndex((entry) => entry.verb === "reload");
		expect(all[index]?.at).toBe(AT);
		const mark = all.slice(0, index).findLast((entry) => entry.verb === "snapshot");
		expect(mark?.at).toBeLessThan(AT - 4_000);
	});

	const when = (at: number, action: () => void) => {
		const connect = fake.deps.connect;
		let done = false;
		fake.deps.connect = async (...args) => {
			if (!done && clock.elapsed() >= at) {
				done = true;
				action();
			}
			return connect(...args);
		};
	};

	test("a snapshot with no answer before the time does not move the reload, and the run goes on", async () => {
		when(AT - 5_000, () => fake.swallowNext("snapshot"));
		const { result } = await run(timed);
		expect(reloads()).toEqual([0]);
		expect(result.status).toBe("at-review");
		expect(log).toContain("snipe: the page cannot be marked, so the run cannot tell when its next load is done");
	});

	test("a page that draws its controls new before the time is marked again", async () => {
		fake.slowLoads(1_000);
		when(AT - 1_100, () => fake.redraw());
		const { result } = await run(timed);
		expect(fake.oldPageClicks()).toEqual([]);
		expect(reloads()).toEqual([0]);
		expect(result.status).toBe("at-review");
	});

	test.each([1_000, 2_000, 3_000, 5_000])("a run that starts %d ms before the time still clicks only on the new page", async (ms) => {
		fake.slowLoads(700);
		const { result } = await run({ at: new Date(START + ms).toISOString().replace(".000Z", "Z") });
		expect(fake.oldPageClicks()).toEqual([]);
		expect(result.status).toBe("at-review");
	});

	test("a page that never comes ends the wait after 15 s, with one log line for each reload and no reload in the wait", async () => {
		arm(far);
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() >= AT) fake.slowLoads(60_000);
			return connect(...args);
		};
		await run({ ...timed, item: LIST, find: "Item A" });
		const times = reloads();
		expect(times.length).toBeGreaterThan(2);
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(15_000);
		expect(log).toContain("snipe: the new page did not show within 15 s");
	});

	const noRefAnswer = (when: (sinceReload: number) => boolean) => {
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			const client = await connect(...args);
			return {
				...client,
				request: (frame, ...rest) => {
					const { request } = frame as { request?: { verb: string; target?: string } };
					const last = reloads().at(-1);
					if (request?.verb === "count" && /^e\d+$/.test(request.target ?? "") && last !== undefined && when(clock.elapsed() - AT - last)) fake.swallowNext("count");
					return client.request(frame, ...rest);
				},
			};
		};
	};

	test("a slow check of the marks before a reload does not make the gap to the next reload shorter", async () => {
		arm(far);
		noRefAnswer((sinceReload) => sinceReload > 3_000);
		await run({ ...timed, item: LIST, find: "Item A" });
		const times = reloads();
		expect(times.length).toBeGreaterThan(5);
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(4_900);
	});

	test("a slow check of the marks at the end of the watch window sends no reload after the window", async () => {
		arm(far);
		noRefAnswer((sinceReload) => sinceReload > 3_000 && clock.elapsed() > AT + 114_900);
		const { result } = await run({ ...timed, item: LIST, find: "Item A" });
		expect(result.reason).toBe("not-released");
		expect(reloads().at(-1)).toBeGreaterThan(100_000);
		expect(reloads().at(-1)).toBeLessThan(120_000);
	});

	test("a mark check with no answer does not make the wait longer than 15 s", async () => {
		arm(far);
		noRefAnswer((sinceReload) => sinceReload > 14_000);
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() >= AT) fake.slowLoads(60_000);
			return connect(...args);
		};
		await run({ ...timed, item: LIST, find: "Item A" });
		const first = reloads()[0] as number;
		const next = fake.requests().find((entry) => entry.at > AT + first && !/^e\d+$/.test(String(entry.request.target)));
		expect((next?.at ?? 0) - AT - first).toBeGreaterThan(14_000);
		expect((next?.at ?? 0) - AT - first).toBeLessThanOrEqual(15_100);
	});

	test("a slow page keeps the pace and the maximum of the reloads", async () => {
		arm(far);
		fake.slowLoads(800);
		const { result } = await run({ ...timed, item: LIST, find: "Item A" });
		expect(result.reason).toBe("not-released");
		const times = reloads();
		expect(times.length).toBeLessThanOrEqual(25);
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(4_900);
	});

	test.each(["The snapshot was refused.", PHI_TEXT])("a page that cannot be marked runs as before and logs it: %s", async (text) => {
		fake.failNext("snapshot", text);
		const { result } = await run(timed);
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(log).toContain("snipe: the page cannot be marked, so the run cannot tell when its next load is done");
	});

	test("a Stop click during the wait ends the run with no click", async () => {
		fake.slowLoads(4_000);
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() > AT + 1_000) fake.stop();
			return connect(...args);
		};
		const { result } = await run(timed);
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(fake.state.cart).toBe(0);
	});

	test("a bot check on the new page stops the run", async () => {
		fake.slowLoads(700);
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() >= AT) fake.state.captchaOn = "item";
			return connect(...args);
		};
		const { result } = await run(timed);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(fake.state.cart).toBe(0);
	});
});

test.each([0, 700])("a direct recipe with two available variants goes back to the clicks in a timed run, page load %d ms", async (ms) => {
	saveRecipe(home.paths, { ...validRecipe(), direct: "shopify-cart-link" } satisfies Recipe);
	arm({ productLinks: true, releaseAt: START + AT + 500, variants: [{ id: 1, available: true }, { id: 2, available: true }] });
	fake.slowLoads(ms);
	const { result } = await run({ ...timed, item: LIST, find: "Item A" });
	expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	expect(result.steps.find((step: { page: string }) => step.page === "direct")?.result).toBe("not-reached");
	expect(fake.state.cart).toBe(1);
	expect(fake.oldPageClicks()).toEqual([]);
});
