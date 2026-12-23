import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DgCliError } from "@dg/common";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { runSnipe } from "../src/snipe";
import { resetBuyGuard, sendBuyClick } from "../src/snipe/buy";
import { DRIVER_VERBS } from "../src/snipe/driver";
import { type Recipe, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { type OrderRecord, orderKey, readState, saveRecipe, updateState, withRunLock } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, type TempHome, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = `${FAKE_ORIGIN}/item`;
const ALERT_TO = "+example-handle";
const START = Date.parse("2027-01-15T12:00:00Z");
const TEN_MINUTES = 600_000;
const KEY = orderKey("fake-shop", new URL(ITEM));
const BOUGHT_TEXT = "snipe fake-shop: bought, total 123.45";
const UNKNOWN_TEXT = "snipe fake-shop: the buy click was sent and no confirmation was seen. Check your orders in the shop. Do not run again before you check.";
const NOT_PROVEN = "The fake-shop recipe is not proven for this time. Run dg snipe run fake-shop --item <url> --ext --stop-at-review on an item in stock at this shop first. A test drive counts for 7 days.";
const ORDER_RECORD = (state: string) =>
	`An order record exists for this item (${state}, 2027-01-15). Check your orders in the shop. Pass --allow-repeat only when you want one more.`;

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let out: string[];
let phoneCalls: Array<{ command: string[]; input: string }>;
let notices: DesktopNotice[];
let noticeResult: NoticeResult;
let env: Record<string, string>;
let rises: number[];

beforeEach(() => {
	home = tempHome();
	env = home.env;
	clock = fakeClock();
	out = [];
	phoneCalls = [];
	notices = [];
	noticeResult = "sent";
	rises = [];
	resetBuyGuard();
	arm();
	saveRecipe(home.paths, validRecipe());
	setAlertTo(ALERT_TO);
});

afterEach(() => {
	try {
		const outside = fake.verbs().filter((verb) => !(DRIVER_VERBS as readonly string[]).includes(verb));
		expect(outside).toEqual([]);
		expect(fake.verbs()).not.toContain("close");
		for (const rise of rises) expect(rise).toBeLessThanOrEqual(1);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState(state), { clock });
}

function setAlertTo(value: string): void {
	mkdirSync(dirname(home.paths.configTomlPath), { recursive: true });
	writeFileSync(home.paths.configTomlPath, `[plugins.snipe.settings]\nalert_to = "${value}"\n`);
}

async function prove(recipe: Recipe = validRecipe(), provenAt = "2027-01-14T12:00:00.000Z"): Promise<void> {
	await updateState(home.paths, (state) => {
		state.proofs[recipe.shop] = { hash: recipeHash(recipe), provenAt, run: "earlier-run" };
	});
}

type Frame = { request: { verb: string; target?: string } };
type Hooks = { before?: (frame: Frame) => void; after?: (frame: Frame) => void };

function hooked(hooks: Hooks): Partial<FakeExt["deps"]> {
	return {
		connect: async (sessionId) => {
			const inner = await fake.deps.connect(sessionId);
			return {
				...inner,
				request: async (frame, accept, timeoutMs) => {
					hooks.before?.(frame as unknown as Frame);
					const reply = await inner.request(frame, accept, timeoutMs);
					hooks.after?.(frame as unknown as Frame);
					return reply;
				},
			};
		},
	};
}

function deps(ext: Partial<FakeExt["deps"]> = {}, extra: { random?: () => number } = {}) {
	return {
		env,
		paths: home.paths,
		write: (text: string) => void out.push(text),
		log: () => {},
		now: clock.now,
		sleep: clock.sleep,
		...extra,
		assertExtension: () => {},
		ext: { ...fake.deps, ...ext },
		phone: async (command: string[], input: string) => {
			phoneCalls.push({ command, input });
			return 0;
		},
		notice: async (notice: DesktopNotice) => {
			notices.push(notice);
			return noticeResult;
		},
	};
}

const flags = (extra: Record<string, unknown> = {}) => ({ ext: true, item: ITEM, maxTotal: "500", ...extra });

async function run(extra: Record<string, unknown> = {}, ext: Partial<FakeExt["deps"]> = {}, more: { random?: () => number } = {}) {
	out = [];
	const before = fake.buyPosts();
	const code = await runSnipe("run", ["fake-shop"], flags(extra), deps(ext, more));
	rises.push(fake.buyPosts() - before);
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

async function refused(task: () => Promise<unknown>): Promise<string> {
	try {
		await task();
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		expect((error as DgCliError).exitCode).toBe(1);
		return (error as Error).message;
	}
	throw new Error("the command did not fail");
}

const requests = () => fake.requests().map((entry) => ({ verb: entry.verb, target: (entry.request as { target?: string }).target }));
const buyClicks = () => requests().filter((entry) => entry.verb === "click" && entry.target === "#buy");
const orders = (): OrderRecord[] => readState(home.paths).orders;

describe("a buy run under the limit", () => {
	beforeEach(async () => {
		await prove();
	});

	test("a total of 123.45 with --max-total 123.45 ends bought with one buy post and exit 0", async () => {
		const { code, result } = await run({ maxTotal: "123.45" });

		expect(code).toBe(0);
		expect(result).toMatchObject({ mode: "buy", status: "bought", reason: null, total: "123.45", maxTotal: "123.45", alert: "sent", notice: "sent" });
		expect(fake.buyPosts()).toBe(1);
		expect(buyClicks()).toHaveLength(1);
		expect(orders()).toEqual([{ key: KEY, run: result.run, state: "bought", at: expect.any(String) }]);
	});

	test("sends the bought alert text once on the phone and once on the desktop", async () => {
		await run();

		expect(phoneCalls.map((call) => call.input)).toEqual([BOUGHT_TEXT]);
		expect(notices).toEqual([{ title: "dg snipe", body: BOUGHT_TEXT }]);
	});

	test("a total of 123.45 with --max-total 123.44 ends at-review with over-max-total and no buy click", async () => {
		const { code, result } = await run({ maxTotal: "123.44" });

		expect(code).toBe(0);
		expect(result).toMatchObject({ status: "at-review", reason: "over-max-total", total: "123.45" });
		expect(buyClicks()).toHaveLength(0);
		expect(fake.buyPosts()).toBe(0);
		expect(orders()).toEqual([]);
	});

	test("a run with no --max-total ends at-review with no-max-total and no buy click", async () => {
		const { result } = await run({ maxTotal: undefined });

		expect(result).toMatchObject({ mode: "buy", status: "at-review", reason: "no-max-total" });
		expect(buyClicks()).toHaveLength(0);
	});

	test("an unreadable total ends at-review with total-unreadable and no buy click", async () => {
		arm({ total: "Total" });
		const { result } = await run();

		expect(result).toMatchObject({ status: "at-review", reason: "total-unreadable" });
		expect(buyClicks()).toHaveLength(0);
	});

	test("a buy target with two matches stops with stuck and no buy click", async () => {
		const recipe = validRecipe();
		recipe.review.buy = "#buy, #order-total";
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "stuck" });
		expect(fake.buyPosts()).toBe(0);
	});

	test("a buy run does not change the proof", async () => {
		await run();

		expect(readState(home.paths).proofs["fake-shop"]?.run).toBe("earlier-run");
	});

	test("--stop-at-review with --max-total 999 ends at-review with stop-at-review and no buy click", async () => {
		const { result } = await run({ stopAtReview: true, maxTotal: "999" });

		expect(result).toMatchObject({ mode: "stop-at-review", status: "at-review", reason: "stop-at-review", maxTotal: "999" });
		expect(buyClicks()).toHaveLength(0);
		expect(fake.buyPosts()).toBe(0);
	});

	test("--dry-run with --max-total 999 is a dry run and sends no act request", async () => {
		const { result } = await run({ dryRun: true, maxTotal: "999" });

		expect(result).toMatchObject({ mode: "dry-run", status: "dry-run-passed" });
		expect(fake.verbs().filter((verb) => ["click", "fill", "check", "unmask"].includes(verb))).toEqual([]);
	});

	test("a DG_SNIPE_MAX_TOTAL variable changes nothing", async () => {
		env = { ...home.env, DG_SNIPE_MAX_TOTAL: "999" };
		const { result } = await run({ maxTotal: undefined });

		expect(result).toMatchObject({ status: "at-review", reason: "no-max-total" });
		expect(buyClicks()).toHaveLength(0);
	});

	test("a recipe key maxTotal fails the recipe check", () => {
		expect(() => parseRecipe({ ...validRecipe(), maxTotal: "999" })).toThrow("recipe.maxTotal is not a recipe key");
	});
});

describe("refusals before any request", () => {
	test("--find with a product address needs an item target", async () => {
		await prove();
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ item: `${FAKE_ORIGIN}/products/item-a`, find: "Item A" }), deps()));
		expect(message).toContain("needs review.item");
		const named = { ...validRecipe(), review: { ...validRecipe().review, item: { target: ".line" } } };
		saveRecipe(home.paths, named);
		await prove(named);
		expect(await refused(() => runSnipe("run", ["fake-shop"], flags({ item: `${FAKE_ORIGIN}/products/item-a`, find: ".." }), deps()))).toContain("a name with letters or digits");
		expect(fake.requests()).toEqual([]);
	});

	test("a recipe with no proof exits 1 with the not proven message and zero requests", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe(NOT_PROVEN);
		expect(fake.requests()).toHaveLength(0);
	});

	test.each<[string, string | undefined, Record<string, unknown>]>([
		["is 7 days old", "2027-01-08T12:00:00Z", {}],
		["is 7 days old at the start time", "2027-01-08T14:00:00Z", { at: "2027-01-15T14:00:00Z" }],
		["is from the future", "2027-01-15T12:30:00Z", {}],
		["has no date", undefined, {}],
		["has a bad date", "no date", {}],
	])("a click recipe is refused when its proof %s", async (_, provenAt, extra) => {
		await prove(validRecipe(), "2027-01-15T11:00:00Z");
		await updateState(home.paths, (state) => {
			(state.proofs["fake-shop"] as { provenAt: string | undefined }).provenAt = provenAt;
		});
		expect(await refused(() => runSnipe("run", ["fake-shop"], flags(extra), deps()))).toBe(NOT_PROVEN);
		expect(fake.requests()).toHaveLength(0);
		await runSnipe("recipe-show", ["fake-shop"], {}, deps());
		if (!extra.at) expect(JSON.parse(out.at(-1) as string)).toMatchObject({ recipe: { shop: "fake-shop" }, proven: false, proof: null });
	});

	test("a click recipe buys with a proof that is almost 7 days old", async () => {
		await prove(validRecipe(), "2027-01-08T12:01:00Z");
		expect((await run()).result.status).toBe("bought");
	});

	test("a recipe that changed after its proof exits 1 with the not proven message", async () => {
		await prove();
		const changed = validRecipe();
		changed.review.buy = "#buy-now";
		saveRecipe(home.paths, changed);
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe(NOT_PROVEN);
		expect(fake.requests()).toHaveLength(0);
	});

	test("a run with no --max-total needs no proof", async () => {
		const { result } = await run({ maxTotal: undefined });

		expect(result).toMatchObject({ status: "at-review", reason: "no-max-total" });
	});

	test("a second buy run for the same item after bought exits 1 with the order record message and zero requests", async () => {
		await prove();
		await run();
		const before = fake.requests().length;
		resetBuyGuard();
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe(ORDER_RECORD("bought"));
		expect(fake.requests()).toHaveLength(before);
	});

	test("a second buy run after unknown exits 1 with the order record message and zero requests", async () => {
		await prove();
		arm({ noConfirmation: true });
		await run();
		const before = fake.requests().length;
		resetBuyGuard();
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe(ORDER_RECORD("unknown"));
		expect(fake.requests()).toHaveLength(before);
	});

	test("a state file with a buy-sent entry and no later state refuses the next buy run", async () => {
		await prove();
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "crashed-run", state: "buy-sent", at: "2027-01-15T11:00:00.000Z" });
		});
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe(ORDER_RECORD("buy-sent"));
		expect(fake.requests()).toHaveLength(0);
	});

	test("the order record and the proof are checked inside the run lock, so a held lock exits 2 first", async () => {
		await prove();
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "earlier", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		const holder = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { resolveDgPaths } from "@dg/common/node/dg-paths"; import { withRunLock } from ${JSON.stringify(join(import.meta.dir, "../src/snipe/store.ts"))}; await withRunLock(resolveDgPaths({ env: process.env }), async () => { console.log("held"); await new Promise((resolve) => setTimeout(resolve, 15000)); });`,
			],
			{ env: { ...process.env, ...home.env }, stdout: "pipe", stderr: "ignore", cwd: join(import.meta.dir, "..") },
		);
		try {
			const reader = holder.stdout.getReader();
			await reader.read();
			const message = await runSnipe("run", ["fake-shop"], flags(), deps()).then(
				() => "",
				(error: unknown) => {
					expect(error).toBeInstanceOf(DgCliError);
					expect((error as DgCliError).exitCode).toBe(2);
					return (error as Error).message;
				},
			);
			expect(message).toBe("Another dg snipe run is active.");
		} finally {
			holder.kill();
		}
		expect(fake.requests()).toHaveLength(0);
	}, 20_000);

	test("an entry of another item does not refuse the run", async () => {
		await prove();
		await updateState(home.paths, (state) => {
			state.orders.push({ key: orderKey("fake-shop", new URL(`${FAKE_ORIGIN}/other-item`)), run: "r", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		const { result } = await run();

		expect(result.status).toBe("bought");
	});

	test("--allow-repeat skips the order check and the second run makes its own single buy click", async () => {
		await prove();
		await run();
		resetBuyGuard();
		const { result } = await run({ allowRepeat: true });

		expect(result.status).toBe("bought");
		expect(fake.buyPosts()).toBe(2);
		expect(buyClicks()).toHaveLength(2);
		expect(orders().map((entry) => entry.state)).toEqual(["bought", "bought"]);
	});

	test("--allow-repeat does not skip the proof check", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ allowRepeat: true }), deps()));

		expect(message).toBe(NOT_PROVEN);
	});
});

describe("the order record and the single click", () => {
	beforeEach(async () => {
		await prove();
	});

	test("the state file holds the buy-sent entry when the fake gets the buy click", async () => {
		let seen: OrderRecord[] = [];
		await run(
			{},
			hooked({
				before: (frame) => {
					if (frame.request.verb === "click" && frame.request.target === "#buy") seen = readState(home.paths).orders;
				},
			}),
		);

		expect(seen).toEqual([{ key: KEY, run: expect.any(String), state: "buy-sent", at: expect.any(String) }]);
	});

	test("after the buy click request the fake records only count, current and tabs requests", async () => {
		await run();

		const list = requests();
		const index = list.findIndex((entry) => entry.verb === "click" && entry.target === "#buy");
		expect(index).toBeGreaterThan(0);
		const after = list.slice(index + 1).map((entry) => entry.verb);
		expect(after.length).toBeGreaterThan(0);
		for (const verb of after) expect(["count", "current", "tabs"]).toContain(verb);
	});

	test("a buy click whose page changed before the answer still waits for the confirmation", async () => {
		const { result } = await run(
			{},
			hooked({
				before: (frame) => {
					if (frame.request.verb === "click" && frame.request.target === "#buy") {
						fake.leave(`${FAKE_ORIGIN}/confirmation`);
						fake.failNext("click", "pw --ext failed in the browser: Frame with ID 0 was removed.");
					}
				},
			}),
		);

		expect(result).toMatchObject({ status: "bought" });
		expect(buyClicks()).toHaveLength(1);
	});

	test("a payment page that shows between two confirmation reads gets no read", async () => {
		let moved = false;
		const { result } = await run(
			{},
			hooked({
				after: (frame) => {
					if (moved || buyClicks().length === 0 || frame.request.verb !== "current") return;
					moved = true;
					fake.leave("https://www.paypal.com/checkoutnow");
					fake.leaveAfter(2_000, "/checkoutnow", `${FAKE_ORIGIN}/confirmation`);
				},
			}),
		);

		expect(moved).toBe(true);
		expect(result).toMatchObject({ status: "bought" });
		expect(fake.askedOn()).toEqual([]);
	});

	test("the address read just before the buy click is the last request before it", async () => {
		await run();

		const list = requests();
		expect(list[list.findIndex((entry) => entry.verb === "click" && entry.target === "#buy") - 1]?.verb).toBe("current");
	});

	test.each([[2_000, "bought", null], [60_000, "unknown", "no-confirmation"]] as const)("a buy click that goes to a payment page for %d ms sends no read there and ends %s", async (ms, status, reason) => {
		const { result } = await run(
			{},
			hooked({
				after: (frame) => {
					if (frame.request.verb !== "click" || frame.request.target !== "#buy") return;
					fake.leave("https://www.paypal.com/checkoutnow");
					fake.leaveAfter(ms, "/checkoutnow", `${FAKE_ORIGIN}/confirmation`);
				},
			}),
		);

		expect(result).toMatchObject({ status, reason });
		expect(fake.askedOn()).toEqual([]);
		expect(buyClicks()).toHaveLength(1);
	});

	test("a lost reply to the buy click ends unknown with exit 4, one buy click and an unknown entry", async () => {
		const { code, result } = await run(
			{},
			hooked({
				before: (frame) => {
					if (frame.request.verb === "click" && frame.request.target === "#buy") fake.swallowNext("click");
				},
			}),
		);

		expect(code).toBe(4);
		expect(result).toMatchObject({ status: "unknown", reason: "buy-reply-lost" });
		expect(buyClicks()).toHaveLength(1);
		expect(orders().map((entry) => entry.state)).toEqual(["unknown"]);
		expect(phoneCalls.map((call) => call.input)).toEqual([UNKNOWN_TEXT]);
		expect(notices.map((notice) => notice.body)).toEqual([UNKNOWN_TEXT]);
	});

	test("a confirmation that never shows ends unknown with no-confirmation after 30 s", async () => {
		arm({ noConfirmation: true });
		let clickedAt = 0;
		const { code, result } = await run(
			{},
			hooked({
				after: (frame) => {
					if (frame.request.verb === "click" && frame.request.target === "#buy") clickedAt = clock.elapsed();
				},
			}),
		);

		expect(code).toBe(4);
		expect(result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
		expect(clock.elapsed() - clickedAt).toBeGreaterThanOrEqual(30_000);
		expect(clock.elapsed() - clickedAt).toBeLessThan(31_000);
		expect(fake.buyPosts()).toBe(1);
		expect(orders().map((entry) => entry.state)).toEqual(["unknown"]);
		expect(phoneCalls.map((call) => call.input)).toEqual([UNKNOWN_TEXT]);
	});

	test("a stop right after the buy click ends unknown and no second buy click is sent", async () => {
		const { code, result } = await run(
			{},
			hooked({
				after: (frame) => {
					if (frame.request.verb === "click" && frame.request.target === "#buy") fake.stop();
				},
			}),
		);

		expect(code).toBe(4);
		expect(result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
		expect(buyClicks()).toHaveLength(1);
	});

	test("a total that changes while the order record is saved ends total-changed with no buy click", async () => {
		await prove();
		let reads = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "count" || frame.request.target !== "#order-total") return;
				reads += 1;
				if (reads === 3) {
					fake.state.total = "$133.45";
					fake.leave(`${FAKE_ORIGIN}/review`);
				}
			},
		}));

		expect(result).toMatchObject({ status: "at-review", reason: "total-changed" });
		expect(buyClicks()).toHaveLength(0);
		expect(orders()[0]).toMatchObject({ state: "not-sent" });
	});

	test.each([
		["a second total", "/review-two", "at-review", "total-changed"],
		["another origin", "https://other.example.test/review", "stopped", "off-site"],
		["a bot check", "/captcha", "stopped", "challenge"],
	])("%s that shows while the order record is saved sends no buy click", async (_, target, status, reason) => {
		await prove();
		let reviewed = false;
		const { result } = await run({}, hooked({
			after: (frame) => {
				if (reviewed || frame.request.verb !== "count" || frame.request.target !== "#buy" || !fake.url().endsWith("/review")) return;
				reviewed = true;
				fake.leave(target.startsWith("/") ? `${FAKE_ORIGIN}${target}` : target);
			},
		}));

		expect(result).toMatchObject({ status, reason });
		expect(buyClicks()).toHaveLength(0);
		expect(orders().map((order) => order.state)).toEqual(reason === "off-site" ? [] : ["not-sent"]);
	});

	test("a second run through an address that redirects to the bought item stops with already-ordered", async () => {
		await prove();
		expect((await run()).result.status).toBe("bought");
		const { result } = await run({ item: `${FAKE_ORIGIN}/old-item` });

		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(fake.state.orders).toBe(1);
	});

	test("an order is recorded for the given address and for the address it opens", async () => {
		await prove();
		expect((await run({ item: `${FAKE_ORIGIN}/old-item` })).result.status).toBe("bought");

		expect(orders().map((order) => [order.key.split("|")[1], order.state])).toEqual([["/item", "bought"], ["/old-item", "bought"]].map(([path, state]) => [expect.stringContaining(path as string), state]));
		expect(await refused(() => runSnipe("run", ["fake-shop"], flags({ item: `${FAKE_ORIGIN}/old-item` }), deps()))).toContain("An order record exists for this item");
	});

	test("a page that changes after the checks and shows the same total gets no buy click", async () => {
		await prove();
		let reads = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "count" || frame.request.target !== "#order-total") return;
				reads += 1;
				if (reads === 3) fake.failNext("count", "pw --ext failed in the browser: Frame with ID 0 was removed.");
			},
		}));

		expect(result).toMatchObject({ status: "at-review", reason: "page-changed" });
		expect(buyClicks()).toHaveLength(0);
		expect(orders()[0]).toMatchObject({ state: "not-sent" });
	});

	test("a page click with a lost answer stops the run, also when the page moved on", async () => {
		await prove();
		let lost = false;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (lost || frame.request.verb !== "click" || frame.request.target !== "#checkout") return;
				lost = true;
				fake.leave(`${FAKE_ORIGIN}/checkout`);
				fake.failNext("click", "pw --ext failed in the browser: Frame with ID 0 was removed.");
			},
		}));

		expect(result).toMatchObject({ status: "stopped", reason: "browser-error", step: "Checkout" });
		expect(requests().filter((entry) => entry.verb === "click" && entry.target === "#checkout")).toHaveLength(1);
	});

	test("a confirmation read that is repeated on another origin is not a purchase", async () => {
		const recipe = validRecipe();
		recipe.review.confirmation = "#confirmation, #other-field";
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		fake.state.noConfirmation = true;
		let moved = false;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (moved || buyClicks().length === 0 || frame.request.verb !== "count" || frame.request.target !== "#confirmation, #other-field") return;
				moved = true;
				fake.failNext("count", "pw --ext failed in the browser: Frame with ID 0 was removed.");
				fake.leave("https://other.example.test/done");
			},
		}));

		expect(moved).toBe(true);
		expect(result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
	});

	test("a stopIf prompt that shows when the page changes stops the retry of a click", async () => {
		await prove();
		let changed = false;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (changed || frame.request.verb !== "click" || frame.request.target !== "#continue") return;
				changed = true;
				fake.state.promptOn = "checkout";
				fake.leave(`${FAKE_ORIGIN}/checkout`);
				fake.failNext("click", "The page changed; nothing was done. Retry.");
			},
		}));

		expect(result).toMatchObject({ status: "stopped", reason: "blocked" });
		expect(requests().filter((entry) => entry.verb === "click" && entry.target === "#continue")).toHaveLength(1);
	});

	test("an earlier page change does not prove a later click with a lost answer", async () => {
		await prove();
		let tries = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "click" || frame.request.target !== "#checkout") return;
				tries += 1;
				if (tries === 1) {
					fake.leave(`${FAKE_ORIGIN}/cart?step=2`);
					fake.failNext("click", "The page changed; nothing was done. Retry.");
				} else fake.failNext("click", "pw --ext failed in the browser: Frame with ID 0 was removed.");
			},
		}));

		expect(tries).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "browser-error", step: "Checkout" });
	});

	test("a page that moves to another origin during the bot check gets no click", async () => {
		await prove();
		let moved = false;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (moved || frame.request.verb !== "count" || !String(frame.request.target).includes("captcha") || fake.state.cart === 0) return;
				moved = true;
				fake.failNext("count", "The page changed; nothing was done. Retry.");
				fake.leave("https://other.example.test/cart");
			},
		}));

		expect(moved).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
		expect(requests().filter((entry) => entry.verb === "click" && entry.target === "#checkout")).toHaveLength(0);
	});

	test("a page that moves on after its guard does not prove a click with a lost answer", async () => {
		await prove();
		let tries = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.target === "#checkout" && frame.request.verb === "click") {
					tries += 1;
					fake.failNext("click", "pw --ext failed in the browser: Frame with ID 0 was removed.");
				} else if (tries === 0 && frame.request.verb === "count" && String(frame.request.target).startsWith(":is(#checkout)")) fake.leave(`${FAKE_ORIGIN}/cart?step=2`);
			},
		}));

		expect(tries).toBe(1);
		expect(result).toMatchObject({ status: "stopped", reason: "browser-error", step: "Checkout" });
	});

	test.each(["/review?step=2", "/review#/review/2"])("a review page that moves to %s before the buy click gets no buy click", async (path) => {
		await prove();
		let reads = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "count" || frame.request.target !== "#order-total") return;
				reads += 1;
				if (reads === 3) fake.leave(`${FAKE_ORIGIN}${path}`);
			},
		}));

		expect(result).toMatchObject({ status: "at-review", reason: "page-changed" });
		expect(buyClicks()).toHaveLength(0);
		expect(orders()[0]).toMatchObject({ state: "not-sent" });
	});

	test("an add to cart click that is stopped by a move to another product is not sent there", async () => {
		await prove();
		let tries = 0;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "click" || frame.request.target !== "#add-to-cart") return;
				tries += 1;
				fake.leave(`${FAKE_ORIGIN}/new`);
				fake.failNext("click", "The page changed; nothing was done. Retry.");
			},
		}));

		expect(tries).toBe(1);
		expect(result).toMatchObject({ status: "stopped", reason: "page-changed", step: "Add to cart" });
		expect(fake.state.cart).toBe(0);
	});

	test("a ready target that is missing while the review page changes is checked again", async () => {
		const recipe = validRecipe();
		recipe.review.ready = [{ name: "total row", target: "#order-total, #no-such-row" }];
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		const target = "#order-total, #no-such-row";
		let step = 0;
		let setBack = false;
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb !== "count" || frame.request.target !== target) return;
				step += 1;
				if (step === 1) {
					fake.leave(`${FAKE_ORIGIN}/cart`);
					fake.failNext("count", "The page changed; nothing was done. Retry.");
				} else if (step === 2) setBack = true;
			},
			after: () => {
				if (setBack) fake.leave(`${FAKE_ORIGIN}/review`);
				setBack = false;
			},
		}));

		expect(step).toBeGreaterThan(2);
		expect(result.status).toBe("bought");
	});

	test.each([
		["/item?id=2", "page-changed", 0],
		["/item?id=1#/product/2", "page-changed", 0],
		["/item?id=1&variant=9", null, 1],
		["/item?id=1&variant=8#reviews", null, 1],
	] as const)("an item page that moves to %s gives the reason %p", async (path, reason, cart) => {
		await prove();
		let tries = 0;
		const { result } = await run({ item: `${ITEM}?id=1` }, hooked({
			before: (frame) => {
				if (frame.request.verb !== "click" || frame.request.target !== "#add-to-cart" || ++tries > 1) return;
				fake.leave(`${FAKE_ORIGIN}${path}`);
				fake.failNext("click", "The page changed; nothing was done. Retry.");
			},
		}));

		expect(result.reason).toBe(reason);
		expect(fake.state.cart).toBe(cart);
	});

	test("an item step that leads to another item stops before the next item step", async () => {
		await prove();
		let moved = false;
		const { result } = await run({ item: `${ITEM}?id=1` }, hooked({
			after: (frame) => {
				if (moved || frame.request.verb !== "fill") return;
				moved = true;
				fake.leave(`${FAKE_ORIGIN}/item?id=2`);
			},
		}));

		expect(moved).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "page-changed" });
		expect(fake.state.cart).toBe(0);
	});

	test("a later page named as the first page or as signIn is not held to the item page", async () => {
		const recipe = validRecipe();
		for (const page of recipe.pages.slice(1)) page.name = recipe.pages[0]?.name as string;
		(recipe.pages[1] as { name: string }).name = "signIn";
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		const { result } = await run();

		expect(result.status).toBe("bought");
	});

	test("a Stop click during the check of a page click sends no later request", async () => {
		await prove();
		const { result } = await run({}, hooked({
			before: (frame) => {
				if (frame.request.verb === "count" && frame.request.target?.startsWith(":is(")) fake.stop();
			},
		}));

		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(requests().at(-1)?.target).toStartWith(":is(");
	});

	test("a confirmation element on another origin is not a purchase", async () => {
		await prove();
		const clicked = hooked({
			after: (frame) => {
				if (frame.request.verb === "click" && frame.request.target === "#buy") fake.leave("https://other.example.test/done");
			},
		});
		const recipe = validRecipe();
		recipe.review.confirmation = "#other-field";
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		const { result } = await run({}, clicked);

		expect(result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
	});

	test("a buy run never sends a page click that hits the buy control through another selector", async () => {
		const recipe = validRecipe();
		recipe.pages.push({ name: "last", steps: [{ name: "Finish", verb: "click", target: "button#buy" }] });
		saveRecipe(home.paths, recipe);
		await prove(recipe);
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "buy-target" });
		expect(fake.state.orders).toBe(0);
	});

	test("a captcha after the buy click ends unknown with challenge-after-buy, one alert and one buy click", async () => {
		arm({ captchaOn: "buy" });
		const { code, result } = await run();

		expect(code).toBe(4);
		expect(result).toMatchObject({ status: "unknown", reason: "challenge-after-buy" });
		expect(buyClicks()).toHaveLength(1);
		expect(phoneCalls).toHaveLength(1);
		expect(notices).toHaveLength(1);
	});

	test("a disabled buy button stops with buy-not-ready, marks the entry not-sent and does not refuse a later run", async () => {
		arm({ buyDisabled: true });
		const { code, result } = await run();

		expect(code).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "buy-not-ready" });
		expect(buyClicks()).toHaveLength(1);
		expect(orders().map((entry) => entry.state)).toEqual(["not-sent"]);

		resetBuyGuard();
		fake.state.buyDisabled = false;
		const again = await run();
		expect(again.result.status).toBe("bought");
	});

	test("a state file that cannot be written stops with state-error and no buy click", async () => {
		const file = join(home.paths.stateDir, "snipe", "state.json");
		let broken = false;
		const { result } = await run(
			{},
			hooked({
				before: (frame) => {
					if (broken || frame.request.verb !== "count" || frame.request.target !== "#confirmation") return;
					broken = true;
					rmSync(file, { force: true });
					mkdirSync(file);
				},
			}),
		);

		expect(broken).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "state-error" });
		expect(buyClicks()).toHaveLength(0);
		expect(fake.buyPosts()).toBe(0);
	});

	test("a state with 200 entries keeps 200 after the run adds one", async () => {
		await updateState(home.paths, (state) => {
			for (let index = 0; index < 200; index++) state.orders.push({ key: `other|${index}`, run: `r${index}`, state: "bought", at: "2027-01-01T00:00:00.000Z" });
		});
		await run();

		const kept = orders();
		expect(kept).toHaveLength(200);
		expect(kept[0]?.key).toBe("other|1");
		expect(kept.at(-1)).toMatchObject({ key: KEY, state: "bought" });
	});

	test("the buy function throws on a second call in one process", async () => {
		const driver = { send: async () => ({ class: "ok" as const, text: "" }) };
		await sendBuyClick(driver, "#buy");

		await expect(sendBuyClick(driver, "#buy")).rejects.toThrow();
	});
});

describe("checks on the way to the buy click", () => {
	beforeEach(async () => {
		await prove();
	});

	test("a confirmation target that is already on the page stops with already-ordered and no buy click", async () => {
		arm({ confirmationOnReview: true });
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(buyClicks()).toHaveLength(0);
		expect(orders()).toEqual([]);
	});

	test("a captcha on the review page stops with challenge and no buy click", async () => {
		arm({ captchaOn: "review" });
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(buyClicks()).toHaveLength(0);
	});

	test("a stopIf match on the review page stops with blocked and no buy click", async () => {
		arm({ promptOn: "review" });
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "blocked" });
		expect(buyClicks()).toHaveLength(0);
	});

	test.each([
		["a /checkpoint path", "/checkpoint"],
		["a [data-sitekey] element", "/sitekey"],
		["a .cf-turnstile element", "/turnstile"],
	])("%s on the cart page stops with challenge and no later act request", async (_name, challengePath) => {
		arm({ captchaOn: "cart", challengePath });
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		const acts = requests().filter((entry) => ["click", "fill", "check"].includes(entry.verb));
		expect(acts.at(-1)?.target).toBe("#add-to-cart");
		expect(fake.buyPosts()).toBe(0);
	});
});

describe("a buy run with --find", () => {
	const LIST = `${FAKE_ORIGIN}/new`;

	beforeEach(async () => {
		await prove();
	});

	test("an order record of the found product stops the run with already-ordered before any cart action", async () => {
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "earlier", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(requests().filter((entry) => entry.verb === "click" && entry.target === "#add-to-cart")).toHaveLength(0);
		expect(fake.state.cart).toBe(0);
		expect(fake.buyPosts()).toBe(0);
	});

	test("the order record of a bought item is keyed on the product page, not the list page", async () => {
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result.status).toBe("bought");
		expect(orders().map((entry) => entry.key)).toEqual([KEY]);
	});

	test("a slow shop that still reports the list page after the click is waited for, and the record is keyed on the product", async () => {
		fake.lagNext(3);
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result.status).toBe("bought");
		expect(orders().map((entry) => entry.key)).toEqual([KEY]);
	});

	test("a redirect during the checks of the found page keys the record on the final page", async () => {
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "earlier", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		let step = 0;
		let clicked = false;
		const { result } = await run({ item: LIST, find: "Item A" }, hooked({
			before: (frame) => {
				const { verb, target } = frame.request;
				if (step === 0 && verb === "click") clicked = true;
				else if (clicked && step === 0 && verb === "current") {
					step = 1;
					fake.leave(`${FAKE_ORIGIN}/cart?go=1`);
				} else if (step === 1 && verb === "count" && String(target).includes("captcha")) {
					step = 2;
					fake.leave(ITEM);
					fake.failNext("count", "The page changed; nothing was done. Retry.");
				}
			},
		}));

		expect(step).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(fake.state.cart).toBe(0);
	});

	test("a standing order is still found when the shop is slow to leave the list page", async () => {
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "earlier", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		fake.lagNext(3);
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(fake.state.cart).toBe(0);
	});

	test("a list page that the shop redirects to a slash form is compared by its real URL", async () => {
		arm({ listSlash: true });
		fake.lagNext(3);
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result.status).toBe("bought");
		expect(orders().map((entry) => entry.key)).toEqual([KEY]);
	});

	test("a challenge that shows while the shop is slow to leave the list page stops with challenge at once", async () => {
		arm({ captchaOn: "item" });
		fake.lagNext(100_000);
		const startedAt = clock.elapsed();
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(clock.elapsed() - startedAt).toBeLessThan(5000);
	});

	test("a shop that never leaves the list page stops with stuck after 15 s and sends no cart action", async () => {
		fake.lagNext(100_000);
		const startedAt = clock.elapsed();
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "stuck" });
		expect(clock.elapsed() - startedAt).toBeGreaterThanOrEqual(15_000);
		expect(requests().filter((entry) => entry.verb === "click" && entry.target === "#add-to-cart")).toHaveLength(0);
		expect(fake.buyPosts()).toBe(0);
	});

	test("--allow-repeat skips the standing order of the found product", async () => {
		await updateState(home.paths, (state) => {
			state.orders.push({ key: KEY, run: "earlier", state: "bought", at: "2027-01-15T11:00:00.000Z" });
		});
		const { result } = await run({ item: LIST, find: "Item A", allowRepeat: true });

		expect(result.status).toBe("bought");
	});
});

describe("a timed buy run", () => {
	test("with a release at the time ends bought with one buy post and its own armed alert", async () => {
		await prove();
		arm({ releaseAt: START + TEN_MINUTES + 500 });
		const at = new Date(START + TEN_MINUTES).toISOString().replace(".000Z", "Z");
		const { code, result } = await run({ at }, {}, { random: () => 0.5 });

		expect(code).toBe(0);
		expect(result).toMatchObject({ status: "bought", at: new Date(START + TEN_MINUTES).toISOString() });
		expect(fake.buyPosts()).toBe(1);
		expect(phoneCalls.map((call) => call.input).at(-1)).toBe(BOUGHT_TEXT);
		expect(phoneCalls).toHaveLength(2);
	});
});
