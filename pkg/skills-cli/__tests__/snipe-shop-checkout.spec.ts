import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runSnipe } from "../src/snipe";
import { resetBuyGuard } from "../src/snipe/buy";
import { type Recipe, recipeHash } from "../src/snipe/recipe";
import { readState, saveRecipe, updateState } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, OWN_CHECKOUT, PAY_ORIGIN, PAY_REVIEW, type TempHome, checkFlow, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState, ownCheckout } from "./snipe-shop";

const LIST = `${FAKE_ORIGIN}/new`;
const OWN_PAGE = "/checkouts/cn/example";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let notices: string[];

const recipe = (change: Partial<Recipe> = {}): Recipe => ({ ...validRecipe(), origins: [FAKE_ORIGIN, PAY_ORIGIN], direct: "shopify-cart-link", checkout: OWN_CHECKOUT, review: PAY_REVIEW, ...change });

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState({ productLinks: true, checkoutTo: OWN_PAGE, own: ownCheckout(), ...state }), { clock });
}

async function prove(value: Recipe): Promise<void> {
	await updateState(home.paths, (state) => {
		state.proofs["fake-shop"] = { hash: recipeHash(value), provenAt: "2027-01-15T11:00:00Z", run: "r" };
		state.checkouts = { [`${FAKE_ORIGIN}|shopify-cart-link`]: { type: "shop-page", methods: ["card"], direct: "shopify-cart-link", provenAt: "2027-01-15T11:00:00Z", run: "r" } };
	});
}

beforeEach(async () => {
	resetBuyGuard();
	home = tempHome();
	clock = fakeClock();
	notices = [];
	arm();
	saveRecipe(home.paths, recipe());
	await prove(recipe());
});

afterEach(() => {
	try {
		checkFlow(fake);
		expect(fake.buyPosts()).toBe(0);
		expect(fake.requests().some((entry) => entry.verb === "click" && String(entry.request.target).includes("pay"))).toBe(false);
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
		{ ext: true, item: LIST, find: "Item A", stopAtReview: true, ...extra },
		{
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: () => {},
			now: clock.now,
			sleep: clock.sleep,
			random: () => 0.5,
			assertExtension: () => {},
			ext: { ...fake.deps },
			notice: async (notice) => {
				notices.push(notice.body);
				return "sent";
			},
		},
	);
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

const BUY = { stopAtReview: undefined, maxTotal: "500" };
const linkAt = () => fake.requests().find((entry) => entry.verb === "open" && String(entry.request.url).includes("/cart/"))?.at as number;

describe("a checkout that stays on the page of the shop", () => {
	test("ends a buy run soon after the link, with the order and no click", async () => {
		const { result, code } = await run(BUY);
		expect(code).toBe(0);
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page", page: "payment" });
		expect(result.checkout).toEqual({ type: "shop-page", item: "Item A Extra-Large", quantity: 1, total: "131.20", totalFinal: true, methods: ["card", "paypal"], notKnown: ["shop-pay", "google-pay", "apple-pay"], fault: null });
		expect(clock.elapsed() - linkAt()).toBeLessThan(5_000);
		expect(notices.at(-1)).toContain("then pay by hand");
		expect(readState(home.paths).orders).toEqual([]);
	});

	test("does not wait for a pending total in a buy run", async () => {
		arm({ own: ownCheckout({ settledAt: Number.POSITIVE_INFINITY }) });
		const { result } = await run(BUY);
		expect(result.checkout).toMatchObject({ total: "123.45", totalFinal: false, fault: "total-not-final" });
		expect(clock.elapsed() - linkAt()).toBeLessThan(3_000);
	});

	test("a test drive waits for the late total and the late methods", async () => {
		arm({ selfUpdating: true, own: ownCheckout({ settledAt: clock.now().getTime() + 5_000, methodsAt: clock.now().getTime() + 6_000 }) });
		const { result } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { total: "131.20", totalFinal: true, methods: ["card", "paypal"], fault: "no-max-total" } });
	});

	test.each([
		[{ quantity: 3 }, "quantity-not-one"],
		[{ item: "Item A Small" }, "item-not-confirmed"],
		[{ total: "$999.00" }, "over-max-total"],
	])("%j shows as the fault %s", async (change, fault) => {
		arm({ own: ownCheckout(change) });
		expect((await run(BUY)).result.checkout.fault).toBe(fault);
	});

	test("without checkout targets the run still ends at once and says that nothing is known", async () => {
		const plain = recipe({ checkout: undefined });
		saveRecipe(home.paths, plain);
		await prove(plain);
		expect((await run(BUY)).result.checkout).toMatchObject({ item: null, quantity: null, total: null, totalFinal: false, fault: "no-checkout-targets" });
		expect(clock.elapsed() - linkAt()).toBeLessThan(3_000);
	});

	test("the plain link and the click flow end the same way", async () => {
		saveRecipe(home.paths, recipe({ direct: "shopify-cart-link-any-payment" }));
		expect((await run()).result).toMatchObject({ reason: "payment-page", checkout: { type: "shop-page" } });
		clock = fakeClock();
		arm({ variants: [{ id: 1, available: true }, { id: 2, available: true }] });
		saveRecipe(home.paths, recipe());
		const { result } = await run(BUY);
		expect(result).toMatchObject({ reason: "payment-page", checkout: { type: "shop-page", fault: null } });
	});

	test("a buy recipe with no direct key gets no pay click there either", async () => {
		const clicks = recipe({ origins: [FAKE_ORIGIN], direct: undefined, review: { ...validRecipe().review, total: OWN_CHECKOUT.total, buy: "#checkout-pay-button" } });
		saveRecipe(home.paths, clicks);
		await prove(clicks);
		expect((await run(BUY)).result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { type: "shop-page" } });
	});

	test("a click fallback does not change the proof of the checkout link", async () => {
		arm({ variants: [{ id: 1, available: true }, { id: 2, available: true }] });
		const before = readState(home.paths).checkouts;
		expect((await run()).result).toMatchObject({ reason: "payment-page", checkout: { type: "shop-page" } });
		expect(readState(home.paths).checkouts).toEqual(before);
	});

	test("an order that changes while the methods load is read again", async () => {
		arm({ selfUpdating: true });
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (fake.state.own && fake.requests().some((entry) => String(entry.request.target).includes("google-pay"))) fake.state.own.quantity = 2;
			return connect(...args);
		};
		expect((await run()).result.checkout).toMatchObject({ quantity: 2, fault: "quantity-not-one" });
	});

	describe("with no direct key", () => {
		const clicks = recipe({ origins: [FAKE_ORIGIN], direct: undefined, review: { ...validRecipe().review, total: OWN_CHECKOUT.total, buy: "#checkout-pay-button" } });
		const show = async (): Promise<Record<string, any>> => {
			const out: string[] = [];
			await runSnipe("recipe-show", ["fake-shop"], {}, { env: home.env, paths: home.paths, now: clock.now, write: (text) => void out.push(text) });
			return JSON.parse(out.join(""));
		};

		test.each([{}, { stopAtReview: undefined }])("a test drive %j that ends there is no proof for a buy", async (extra) => {
			saveRecipe(home.paths, clicks);
			await updateState(home.paths, (state) => void delete state.proofs["fake-shop"]);
			expect((await run(extra)).result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { type: "shop-page", total: "131.20", methods: ["card", "paypal"] } });
			expect(readState(home.paths).proofs).toEqual({});
			expect(await show()).toMatchObject({ proven: false, proof: null });
		});

		test("a test drive finds it also when the review targets are not on that page", async () => {
			const moved = { ...clicks, review: validRecipe().review };
			saveRecipe(home.paths, moved);
			await prove(moved);
			expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { type: "shop-page", total: "131.20" } });
			await expect(run(BUY)).rejects.toThrow("ended on the checkout page of the shop");
		});

		test("a buy is then refused with the way to go on, also with an older proof, until a newer one", async () => {
			saveRecipe(home.paths, clicks);
			await prove(clicks);
			await run();
			expect(readState(home.paths).checkouts?.[`${FAKE_ORIGIN}|clicks`]).toMatchObject({ type: "shop-page", methods: ["card", "paypal"] });
			expect(await show()).toMatchObject({ proven: false, checkout: [{ origin: FAKE_ORIGIN, type: "shop-page" }] });
			const before = fake.requests().length;
			await expect(run(BUY)).rejects.toThrow(
				`The last test drive on ${FAKE_ORIGIN} ended on the checkout page of the shop, and dg does not pay there. Run dg snipe run fake-shop --item <url> --ext without --max-total and pay by hand.`,
			);
			expect(fake.requests()).toHaveLength(before);
			await clock.sleep(1_000);
			await updateState(home.paths, (state) => {
				(state.proofs["fake-shop"] as { provenAt: string }).provenAt = clock.now().toISOString();
			});
			expect(await show()).toMatchObject({ proven: true });
			expect((await run(BUY)).result).toMatchObject({ reason: "payment-page" });
		});
	});

	test.each(["shopify-cart-link", undefined] as const)("a bot check that comes late on that page stops the click flow, with direct %p", async (direct) => {
		arm({ selfUpdating: true, variants: [{ id: 1, available: true }, { id: 2, available: true }] });
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (fake.requests().some((entry) => entry.verb === "count" && String(entry.request.target).startsWith("#checkout-pay-button"))) fake.state.promptOn = "own-captcha";
			return connect(...args);
		};
		saveRecipe(home.paths, recipe({ direct, origins: direct ? [FAKE_ORIGIN, PAY_ORIGIN] : [FAKE_ORIGIN] }));
		expect((await run()).result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	describe("a confirmation that shows on that page", () => {
		const ONE = { variants: [{ id: 1, available: true }] };
		const TWO = { variants: [{ id: 1, available: true }, { id: 2, available: true }] };
		const confirmed = { confirmation: "#confirmation" };
		const kinds: Array<[string, Recipe, Partial<ShopState>, Record<string, unknown>]> = [
			["a click buy", recipe({ origins: [FAKE_ORIGIN], direct: undefined, review: { ...validRecipe().review, ...confirmed } }), {}, BUY],
			["a click test drive", recipe({ origins: [FAKE_ORIGIN], direct: undefined, review: { ...validRecipe().review, ...confirmed } }), {}, {}],
			["the Shop Pay link in a buy", recipe({ review: { ...PAY_REVIEW, ...confirmed } }), ONE, BUY],
			["the Shop Pay link that fell back to the clicks", recipe({ review: { ...PAY_REVIEW, ...confirmed } }), TWO, BUY],
			["the plain link", recipe({ origins: [FAKE_ORIGIN], direct: "shopify-cart-link-any-payment", review: { ...validRecipe().review, ...confirmed } }), ONE, {}],
		];
		const start = async (value: Recipe, state: Partial<ShopState>) => {
			arm(state);
			saveRecipe(home.paths, value);
			await prove(value);
		};

		test.each(kinds)("stops %s as already-ordered and asks for no payment", async (_, value, state, extra) => {
			for (const promptOn of ["own-ordered", "own-done"]) {
				clock = fakeClock();
				notices = [];
				await start(value, { ...state, promptOn });
				expect((await run(extra)).result).toMatchObject({ status: "stopped", reason: "already-ordered" });
				expect(notices.join(" ")).not.toContain("pay by hand");
			}
		});

		test.each(kinds)("that comes while the order is read stops %s too", async (_, value, state, extra) => {
			await start(value, { ...state, selfUpdating: true });
			const connect = fake.deps.connect;
			fake.deps.connect = async (...args) => {
				if (fake.requests().some((entry) => String(entry.request.target).includes("google-pay"))) fake.state.promptOn = "own-ordered";
				return connect(...args);
			};
			expect((await run(extra)).result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		});
	});

	test("a confirmation on the review page of the shop after a fallback is not handed over for payment", async () => {
		const value = recipe({ review: { ...PAY_REVIEW, total: validRecipe().review.total, confirmation: "#confirmation" } });
		arm({ checkoutTo: "/review", confirmationOnReview: true, variants: [{ id: 1, available: true }, { id: 2, available: true }] });
		saveRecipe(home.paths, value);
		await prove(value);
		expect((await run(BUY)).result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test("a click recipe also knows that page by its review total", async () => {
		arm({ promptOn: "own-bare" });
		const clicks = recipe({ origins: [FAKE_ORIGIN], direct: undefined, review: validRecipe().review });
		saveRecipe(home.paths, clicks);
		await prove(clicks);
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { type: "shop-page", total: null } });
		await expect(run(BUY)).rejects.toThrow("ended on the checkout page of the shop");
	});

	test("a security prompt there stops the run", async () => {
		saveRecipe(home.paths, recipe({ stopIf: [{ name: "Prompt", target: "#checkout-pay-button" }] }));
		expect((await run()).result).toMatchObject({ status: "stopped", reason: "blocked", step: "Prompt" });
	});
});

test("a shop page that only passes on to Shop Pay is not taken as the checkout", async () => {
	arm({ own: undefined, pay: "ok", checkoutTo: "/slow-checkout" });
	fake.leaveAfter(2_000, "/slow-checkout", `${PAY_ORIGIN}/checkout/example`);
	expect((await run()).result).toMatchObject({ reason: "stop-at-review", total: "123.45" });
});

test("a shop page with a form that goes on to Shop Pay during the read is left for Shop Pay", async () => {
	arm({ pay: "ok" });
	fake.leaveAfter(1_000, OWN_PAGE, `${PAY_ORIGIN}/checkout/example`);
	expect((await run()).result).toMatchObject({ reason: "stop-at-review", total: "123.45" });
});

test("a move to Shop Pay during the last look for a confirmation is left for Shop Pay", async () => {
	arm({ pay: "ok" });
	const connect = fake.deps.connect;
	let moved = false;
	fake.deps.connect = async (...args) => {
		const inner = await connect(...args);
		return {
			...inner,
			request: async (frame, accept, timeoutMs) => {
				const { verb, target } = (frame as unknown as { request: { verb: string; target?: string } }).request;
				if (!moved && verb === "count" && target === PAY_REVIEW.confirmation && fake.requests().some((entry) => String(entry.request.target).includes("google-pay"))) {
					moved = true;
					fake.leave(`${PAY_ORIGIN}/checkout/example`);
				}
				return inner.request(frame, accept, timeoutMs);
			},
		};
	};
	expect((await run()).result).toMatchObject({ reason: "stop-at-review", checkout: { type: "shop-pay" } });
	expect(moved).toBe(true);
});
