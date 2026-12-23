import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DgCliError } from "@dg/common";
import type { DesktopNotice } from "@dg/common/node";
import { fakeRun } from "../../../scripts/snipe-fake-run";
import { HOST, payOrigin, recipeFor, serveShop } from "../../../scripts/snipe-fake-shop";
import { runSnipe } from "../src/snipe";
import { resetBuyGuard } from "../src/snipe/buy";
import { type Recipe, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { type Proof, readState, saveProof, saveRecipe, updateState } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, PAY_ORIGIN, PAY_REVIEW, type TempHome, checkFlow, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState, OTHER_ORIGIN, ownCheckout, payFetch } from "./snipe-shop";

const LIST = `${FAKE_ORIGIN}/new`;
const PAY_PAGE = `${PAY_ORIGIN}/checkout/example`;
const LOST = "pw --ext failed in the browser: Frame with ID 0 was removed.";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let notices: DesktopNotice[];
let late: number;

const recipe = (change: Partial<Recipe> = {}): Recipe => ({ ...validRecipe(), origins: [FAKE_ORIGIN, PAY_ORIGIN], direct: "shopify-cart-link", review: PAY_REVIEW, ...change });

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState({ productLinks: true, checkoutTo: PAY_PAGE, pay: "ok", ...state }), { clock });
}

async function use(value: Recipe, proven = true): Promise<void> {
	saveRecipe(home.paths, value);
	await updateState(home.paths, (state) => {
		state.proofs = {};
		state.shopPayProofs = {};
		state.checkouts = { [`${FAKE_ORIGIN}|shopify-cart-link`]: { type: "shop-pay", methods: ["shop-pay"], direct: "shopify-cart-link", provenAt: "2027-01-15T11:00:00Z", run: "r" } };
		if (proven) state.proofs["fake-shop"] = { hash: recipeHash(value), provenAt: "2027-01-15T11:00:00Z", run: "r" };
	});
}

beforeEach(async () => {
	resetBuyGuard();
	home = tempHome();
	clock = fakeClock();
	notices = [];
	late = 0;
	arm();
	await use(recipe());
});

afterEach(() => {
	try {
		checkFlow(fake);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

async function run(extra: Record<string, unknown> = {}, before?: (verb: string, target?: string) => void) {
	const out: string[] = [];
	const code = await runSnipe(
		"run",
		["fake-shop"],
		{ ext: true, item: LIST, find: "Item A", maxTotal: "500", ...extra },
		{
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: () => {},
			now: clock.now,
			sleep: clock.sleep,
			random: () => 0.5,
			assertExtension: () => {},
			ext: {
				...fake.deps,
				connect: async (...args) => {
					const client = await fake.deps.connect(...args);
					return {
						...client,
						request: (frame, ...rest) => {
							const { request } = frame as { request: { verb: string; target?: string } };
							before?.(request.verb, request.target);
							return client.request(frame, ...rest);
						},
					};
				},
			},
			notice: async (notice) => {
				notices.push(notice);
				return "sent";
			},
		},
	);
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

const payClicks = () => fake.requests().filter((entry) => entry.verb === "click" && entry.request.target === "#pay-now").length;

function expectNoClick(): void {
	expect(payClicks()).toBe(0);
	expect(fake.buyPosts()).toBe(0);
	expect(fake.url()).toBe(PAY_PAGE);
}

test("buys once on Shop Pay and ends as bought on the confirmation page of the shop", async () => {
	const { result, code } = await run();
	expect(result).toMatchObject({ status: "bought", reason: null, total: "123.45" });
	expect(code).toBe(0);
	expect(fake.buyPosts()).toBe(1);
	expect(readState(home.paths).orders.every((order) => order.state === "bought")).toBe(true);
	expect(notices.at(-1)?.body).toBe("snipe fake-shop: bought, total 123.45");
});

test("a timed run buys once", async () => {
	arm({ releaseAt: Date.parse("2027-01-15T12:10:04Z") });
	const { result } = await run({ at: "2027-01-15T12:10:00Z" });
	expect(result).toMatchObject({ status: "bought" });
	expect(fake.buyPosts()).toBe(1);
});

test("--stop-at-review proves the recipe there and does not click", async () => {
	await use(recipe(), false);
	const { result } = await run({ stopAtReview: true, maxTotal: undefined });
	expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review", total: "123.45" });
	expect(readState(home.paths).proofs["fake-shop"]?.hash).toBe(recipeHash(recipe()));
	expectNoClick();
});

test.each([
	["over-limit", "over-max-total", "999.00", null],
	["quantity", "quantity-not-one", null, "quantity"],
	["wrong-item", "item-not-confirmed", null, "item"],
	["twin", "item-not-confirmed", null, "item"],
	["two-items", "item-not-confirmed", null, "item"],
	["code", "checkout-not-ready", null, "sign-in or code"],
	["sold-out", "payment-page", null, null],
] as const)("the %s page ends at-review as %s with no click", async (pay, reason, total, step) => {
	arm({ pay });
	const { result, code } = await run();
	expect(result).toMatchObject({ status: "at-review", reason, total, step });
	expect(code).toBe(0);
	expectNoClick();
	expect(readState(home.paths).orders).toEqual([]);
});

test.each(["Item A EXTRALARGE", "item a extra-large", "Item A - Extra Large, 1 of 9", "Item A Extra\u2011Large"])("the item line %s has the required word", async (payItem) => {
	arm({ payItem });
	expect((await run()).result).toMatchObject({ status: "bought" });
});

test.each(["Item A XL", "Item A Extra", "Item A"])("the item line %s lacks the required word", async (payItem) => {
	arm({ payItem });
	expect((await run()).result).toMatchObject({ status: "at-review", reason: "item-not-confirmed" });
	expectNoClick();
});

test("a page that draws its Pay button late is still paid once", async () => {
	arm({ pay: "late" });
	const { result } = await run({}, () => {
		if (fake.url() === PAY_PAGE && fake.state.pay === "late" && ++late > 30) {
			fake.state.pay = "ok";
			fake.leave(PAY_PAGE);
		}
	});
	expect(result).toMatchObject({ status: "bought" });
	expect(fake.buyPosts()).toBe(1);
});

test.each([
	["security-code", { status: "stopped", reason: "blocked", step: "Security code prompt" }],
	["otp-field", { status: "at-review", reason: "checkout-not-ready", step: "sign-in or code" }],
])("a %s that shows with the late Pay button gets no click", async (blocker, end) => {
	arm({ pay: "late" });
	const { result } = await run({}, () => {
		if (fake.url() === PAY_PAGE && fake.state.pay === "late" && ++late > 30) {
			fake.state.pay = "ok";
			fake.state.payBlocker = blocker;
			fake.leave(PAY_PAGE);
		}
	});
	expect(result).toMatchObject(end);
	expectNoClick();
});

test.each([
	["security-code", { status: "stopped", reason: "blocked" }],
	["otp-field", { status: "at-review", reason: "checkout-not-ready" }],
])("a %s that shows just before the click gets no click", async (blocker, end) => {
	let buys = 0;
	const { result } = await run({}, (verb, target) => {
		if (verb === "count" && target === "#pay-now" && ++buys === 2) {
			fake.state.payBlocker = blocker;
			fake.leave(PAY_PAGE);
		}
	});
	expect(buys).toBe(2);
	expect(result).toMatchObject(end);
	expectNoClick();
	expect(readState(home.paths).orders.every((order) => order.state === "not-sent")).toBe(true);
});

test.each([
	["wrong-item", "item-not-confirmed"],
	["quantity", "quantity-not-one"],
] as const)("an order that turns to %s just before the click is not paid", async (pay, reason) => {
	let buys = 0;
	const { result } = await run({}, (verb, target) => {
		if (verb === "count" && target === "#pay-now" && ++buys === 2) {
			fake.state.pay = pay;
			fake.leave(PAY_PAGE);
		}
	});
	expect(result).toMatchObject({ status: "at-review", reason });
	expectNoClick();
	expect(readState(home.paths).orders.every((order) => order.state === "not-sent")).toBe(true);
});

test.each([
	["the wanted variant is gone", { linkVariant: 99, variants: [{ id: 99, available: false }, { id: 1004522, available: true }] }],
	["two variants are open", { variants: [{ id: 99, available: true }, { id: 1004522, available: true }] }],
])("the click flow leaves the payment to the human when %s", async (_, state) => {
	arm(state);
	expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expectNoClick();
});

test("a fallback that reaches a Shop Pay sign-in page ends as payment-page at once", async () => {
	arm({ pay: "sold-out", variants: [{ id: 99, available: true }, { id: 1004522, available: true }] });
	expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expect(fake.requests().at(-1)?.verb).toBe("tabs");
	expectNoClick();
});

test("a page that switches from the variant of the found link is not paid", async () => {
	arm({ linkVariant: 1004522, variants: [{ id: 1004522, available: true }, { id: 99, available: true }] });
	let reads = 0;
	const { result } = await run({}, (verb) => {
		if (verb === "current" && fake.url().includes("variant=1004522") && ++reads === 3) fake.leave("/products/item-a?variant=99");
	});
	expect(reads).toBe(3);
	expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expect(fake.buyPosts()).toBe(0);
});

test("a timed run whose first open goes to another product is not paid", async () => {
	const pages = structuredClone(validRecipe().pages);
	pages[0]?.steps.unshift({ name: "Other", verb: "open", url: `${FAKE_ORIGIN}/products/item-a` });
	await use(recipe({ pages }));
	const { result } = await run({ item: `${FAKE_ORIGIN}/item`, find: undefined, at: "2027-01-15T12:10:00Z" });
	expect(result.status).not.toBe("bought");
	expect(fake.buyPosts()).toBe(0);
});

test("a Pay button that never shows gets no click", async () => {
	arm({ pay: "late" });
	expect((await run()).result).toMatchObject({ status: "stopped", reason: "stuck" });
	expectNoClick();
});

test("a required word needs 3 letters or digits", () => {
	expect(() => parseRecipe(recipe({ review: { ...PAY_REVIEW, item: { target: ".pay-line", words: ["f-t"] } } }))).toThrow("recipe.review.item.words[0] needs 3 letters or digits or more");
});

test("a wrong item gives no proof", async () => {
	arm({ pay: "wrong-item" });
	await use(recipe(), false);
	await run({ stopAtReview: true, maxTotal: undefined });
	expect(readState(home.paths)).toMatchObject({ proofs: {}, shopPayProofs: {} });
});

test("a slow confirmation still ends as bought", async () => {
	arm({ pay: "slow" });
	fake.leaveAfter(6_000, "/working", `${FAKE_ORIGIN}/confirmation`);
	expect((await run()).result).toMatchObject({ status: "bought" });
	expect(fake.buyPosts()).toBe(1);
});

test("a declined payment ends as unknown and blocks the next run", async () => {
	arm({ pay: "declined" });
	const { result, code } = await run();
	expect(result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
	expect(code).toBe(4);
	expect(payClicks()).toBe(1);
	resetBuyGuard();
	fake.state.cart = 0;
	expect((await run()).result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	expect(payClicks()).toBe(1);
});

test("a tab that goes to an unknown site after the click is not read and ends as unknown", async () => {
	arm({ pay: "slow" });
	fake.leaveAfter(100, "/working", "https://bank.example.test/check");
	expect((await run()).result).toMatchObject({ status: "unknown", reason: "no-confirmation" });
	expect(fake.askedOn().filter((origin) => origin === "https://bank.example.test").length).toBeLessThanOrEqual(1);
});

test("a total that changes before the click is not paid", async () => {
	let totals = 0;
	const { result } = await run({}, (verb, target) => {
		if (verb === "count" && target === "#pay-total" && ++totals === 4) {
			fake.state.pay = "over-limit";
			fake.leave(PAY_PAGE);
		}
	});
	expect(result).toMatchObject({ status: "at-review", reason: "total-changed" });
	expectNoClick();
});

test("a bot check on Shop Pay stops the run", async () => {
	arm({ checkoutTo: `${PAY_ORIGIN}/challenge/x` });
	expect((await run()).result).toMatchObject({ status: "stopped", reason: "challenge" });
	expect(payClicks()).toBe(0);
});

test("the shop checkout with no Shop Pay page is left to the human", async () => {
	arm({ checkoutTo: "/checkouts/cn/example" });
	expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expect(fake.buyPosts()).toBe(0);
});

test("a review page on the shop itself is never paid", async () => {
	arm({ checkoutTo: "/review" });
	await use(recipe({ review: { ...PAY_REVIEW, total: { target: "#order-total", currency: "$", decimal: "." }, buy: "#buy" } }));
	const { result } = await run();
	expect(result.status).not.toBe("bought");
	expect(fake.buyPosts()).toBe(0);
});

test("PayPal stays with the human", async () => {
	arm({ checkoutTo: "https://www.paypal.com/checkoutnow" });
	expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expect(fake.askedOn()).not.toContain("https://www.paypal.com");
});

test("a lost reply to the checkout link goes on to the review", async () => {
	let links = 0;
	const { result } = await run({}, (verb) => {
		if (verb === "open" && fake.url().includes("/products/") && links++ === 0) {
			fake.leave(PAY_PAGE);
			fake.failNext("open", LOST);
		}
	});
	expect(links).toBe(1);
	expect(result).toMatchObject({ status: "bought" });
	expect(fake.buyPosts()).toBe(1);
});

test.each([
	["cart-not-empty", { cart: 1 }],
	["cart-not-known", { cartFile: "none" }],
] as const)("a buy stops as %s before the checkout link", async (reason, state) => {
	arm(state);
	expect((await run()).result).toMatchObject({ status: "stopped", reason });
	expect(fake.requests().some((entry) => String(entry.request.url).includes("/cart/"))).toBe(false);
	expect(fake.buyPosts()).toBe(0);
});

describe("the warm-up visit", () => {
	test("opens Shop Pay before the item", async () => {
		await run();
		const opens = fake.requests().filter((entry) => entry.verb === "open").map((entry) => entry.request.url);
		expect(opens.slice(0, 3)).toEqual([LIST, `${PAY_ORIGIN}/`, LIST]);
	});

	test.each(["/login", "https://elsewhere.example.test/start"])("goes on when the start page goes to %s", async (payHome) => {
		arm({ payHome });
		const { result } = await run();
		expect(result).toMatchObject({ status: "bought" });
		expect(fake.askedOn()).not.toContain("https://elsewhere.example.test");
	});

	test("opens the item once after the start page went to another site", async () => {
		arm({ payHome: "https://elsewhere.example.test/start" });
		await run({ stopAtReview: true, maxTotal: undefined });
		const opens = fake.requests().filter((entry) => entry.verb === "open").map((entry) => entry.request.url);
		expect(opens.slice(0, 4)).toEqual([LIST, `${PAY_ORIGIN}/`, LIST, `${FAKE_ORIGIN}/cart/1004522:1?payment=shop_pay`]);
	});

	test("reads nothing on the other site while the item page still loads", async () => {
		arm({ payHome: "https://elsewhere.example.test/start" });
		fake.slowLoads(800);
		const { result } = await run({ stopAtReview: true, maxTotal: undefined });
		expect(fake.askedOn()).not.toContain("https://elsewhere.example.test");
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});

	test("stops when the tab never comes back from the other site", async () => {
		arm({ payHome: "https://elsewhere.example.test/start" });
		let opens = 0;
		const { result } = await run({}, (verb) => {
			if (verb === "open" && ++opens === 3) fake.slowLoads(60_000);
		});
		expect(fake.askedOn()).not.toContain("https://elsewhere.example.test");
		expect(result).toMatchObject({ status: "stopped", reason: "stuck" });
	});
});

describe("refusals before the browser", () => {
	const refusal = async (options: Record<string, unknown> = {}): Promise<string> => {
		try {
			await run(options);
		} catch (error) {
			expect(error).toBeInstanceOf(DgCliError);
			expect(fake.requests()).toEqual([]);
			return (error as Error).message;
		}
		throw new Error("the command did not fail");
	};

	test.each(["ready", "quantity", "item"] as const)("a recipe without review.%s", async (key) => {
		const { [key]: _, ...review } = PAY_REVIEW;
		await use(recipe({ review: review as Recipe["review"] }));
		expect(await refusal()).toContain("needs review.ready, review.quantity and review.item");
	});

	test("a buy with no name to check", async () => {
		await use(recipe({ review: { ...PAY_REVIEW, item: { target: ".pay-line" } } }));
		expect(await refusal({ item: `${FAKE_ORIGIN}/products/item-a`, find: undefined })).toContain("needs --find or review.item.words");
		expect(await refusal({ find: ".." })).toContain("needs --find or review.item.words");
	});

	test("a recipe that is not proven", async () => {
		await use(recipe(), false);
		expect(await refusal()).toContain("is not proven");
	});

	test("a direct recipe with no Shop Pay origin", async () => {
		await use(recipe({ origins: [FAKE_ORIGIN] }));
		expect(await refusal()).toContain("A recipe with direct never buys");
	});

	test("the plain link, also with the Shop Pay origin", async () => {
		await use(recipe({ direct: "shopify-cart-link-any-payment" }));
		expect(await refusal()).toContain("A recipe with direct never buys");
	});
});

describe("the checkout proof of this shop", () => {
	const KEY = `${FAKE_ORIGIN}|shopify-cart-link`;
	const drive = async (state: Partial<ShopState> = {}) => {
		arm(state);
		await updateState(home.paths, (value) => void delete value.checkouts);
		const { result } = await run({ stopAtReview: true, maxTotal: undefined });
		fake.state.cart = 0;
		return result;
	};

	test("a test drive that reaches Shop Pay saves it, also when the item is another one", async () => {
		expect(await drive({ pay: "wrong-item" })).toMatchObject({ reason: "item-not-confirmed", checkout: { type: "shop-pay" } });
		expect(readState(home.paths).checkouts?.[KEY]).toMatchObject({ type: "shop-pay", methods: ["shop-pay"], direct: "shopify-cart-link" });
		fake.state.pay = "ok";
		expect((await run()).result).toMatchObject({ status: "bought" });
	});

	test("a test drive on a shop with its own checkout saves the methods, and a buy run then ends there", async () => {
		await use(recipe(), false);
		await drive({ checkoutTo: "/checkouts/cn/example", own: ownCheckout() });
		expect(readState(home.paths).checkouts?.[KEY]).toMatchObject({ type: "shop-page", methods: ["card", "paypal"] });
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: { type: "shop-page" } });
		expect(fake.buyPosts()).toBe(0);
	});

	test.each([true, false])("a shop that kept its own page and now goes to Shop Pay is left to the human, with review proof %p", async (proven) => {
		await use(recipe(), proven);
		await drive({ checkoutTo: "/checkouts/cn/example", own: ownCheckout() });
		fake.state.checkoutTo = PAY_PAGE;
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
		expectNoClick();
	});

	test("it does not count for another shop that the item address goes to", async () => {
		const both = recipe({ origins: [FAKE_ORIGIN, OTHER_ORIGIN, PAY_ORIGIN] });
		await use(both);
		arm({ movedToOther: true });
		const { result } = await run({ item: `${FAKE_ORIGIN}/products/item-a` });
		expect(result.status).not.toBe("bought");
		expect(fake.requests().some((entry) => String(entry.request.url).includes("/cart/"))).toBe(false);
		expectNoClick();
	});

	test("a buy run saves none", async () => {
		await updateState(home.paths, (state) => {
			(state.checkouts?.[KEY] as { run: string }).run = "earlier";
		});
		await run();
		expect(readState(home.paths).checkouts?.[KEY]?.run).toBe("earlier");
	});

	test.each([
		["is 7 days old", KEY, "2027-01-08T12:00:00Z"],
		["is from the future", KEY, "2027-01-15T12:30:00Z"],
		["is from another shop", "https://shop.example.test|shopify-cart-link", "2027-01-15T11:00:00Z"],
		["is from another link kind", `${FAKE_ORIGIN}|clicks`, "2027-01-15T11:00:00Z"],
	])("a buy is refused before the browser when the proof %s", async (_, key, provenAt) => {
		await updateState(home.paths, (state) => {
			state.checkouts = { [key]: { type: "shop-pay", methods: [], direct: "shopify-cart-link", provenAt, run: "r" } };
		});
		await expect(run()).rejects.toThrow("is not proven for this time");
		expect(fake.requests()).toEqual([]);
	});

	test("it must be fresh at the time of a timed run", async () => {
		await updateState(home.paths, (state) => {
			(state.checkouts?.[KEY] as { provenAt: string }).provenAt = "2027-01-08T14:00:00Z";
		});
		await expect(run({ at: "2027-01-15T15:00:00Z" })).rejects.toThrow("is not proven for this time");
	});

	test("a test drive of almost 7 days ago is enough for both proofs", async () => {
		await updateState(home.paths, (state) => {
			for (const kept of [state.checkouts?.[KEY], state.proofs["fake-shop"]]) (kept as { provenAt: string }).provenAt = "2027-01-08T12:01:00Z";
		});
		expect((await run()).result).toMatchObject({ status: "bought" });
	});

	test("an own review proof of 7 days ago is too old", async () => {
		await updateState(home.paths, (state) => {
			(state.proofs["fake-shop"] as { provenAt: string }).provenAt = "2027-01-08T12:00:00Z";
		});
		await expect(run()).rejects.toThrow("recipe is not proven for this time");
	});
});

describe("the Shop Pay proof of another shop", () => {
	const words = (list: string[]): Recipe["review"] => ({ ...PAY_REVIEW, item: { target: ".pay-line", words: list } });
	const other = (change: Partial<Recipe> = {}): Recipe => recipe({ shop: "other-shop", signedIn: "#user", review: words(["lid"]), ...change });
	const proof = (value: Recipe, provenAt = "2027-01-15T11:00:00Z"): Proof => ({ hash: recipeHash(value), provenAt, run: "other-run" });
	const show = async (): Promise<Record<string, any>> => {
		const out: string[] = [];
		await runSnipe("recipe-show", ["fake-shop"], {}, { env: home.env, paths: home.paths, now: clock.now, write: (text) => void out.push(text) });
		return JSON.parse(out.join(""));
	};
	const buyRefused = async (extra: Record<string, unknown> = {}): Promise<void> => {
		await expect(run(extra)).rejects.toThrow("is not proven");
		expect(fake.requests()).toEqual([]);
		expect(await show()).toMatchObject({ proven: false, proof: null, provenAt: null });
	};

	test("comes from a real stop-at-review run and lets this shop buy", async () => {
		await use(recipe({ signedIn: "#account-menu", stopIf: undefined, review: words(["item"]) }), false);
		expect((await run({ stopAtReview: true, maxTotal: undefined })).result).toMatchObject({ reason: "stop-at-review" });
		expect(await show()).toMatchObject({ proven: true, proof: "recipe" });
		saveRecipe(home.paths, recipe());
		fake.state.cart = 0;
		expect(await show()).toMatchObject({ proven: true, proof: "shop-pay" });
		expect((await run()).result).toMatchObject({ status: "bought" });
	});

	test("counts for an equal review and other item words", async () => {
		await use(recipe(), false);
		await saveProof(home.paths, other(), proof(other()));
		expect(await show()).toMatchObject({ proven: true, proof: "shop-pay", provenAt: "2027-01-15T11:00:00Z" });
		expect((await run()).result).toMatchObject({ status: "bought" });
	});

	const changes: Array<[string, Recipe["review"]]> = [
		["total target", { ...PAY_REVIEW, total: { ...PAY_REVIEW.total, target: "#pay-total, #x" } }],
		["total currency", { ...PAY_REVIEW, total: { ...PAY_REVIEW.total, currency: "€" } }],
		["ready", { ...PAY_REVIEW, ready: PAY_REVIEW.ready?.slice(1) as NonNullable<Recipe["review"]["ready"]> }],
		["quantity", { ...PAY_REVIEW, quantity: ".pay-qty" }],
		["item target", { ...PAY_REVIEW, item: { target: "p.pay-line", words: ["extra large"] } }],
		["buy", { ...PAY_REVIEW, buy: "button#pay-now" }],
		["confirmation", { ...PAY_REVIEW, confirmation: "#order-number" }],
	];
	test.each(changes)("does not count when the %s differs", async (_, review) => {
		await use(recipe(), false);
		await saveProof(home.paths, other({ review }), proof(other({ review })));
		await buyRefused();
	});

	test.each(["2027-01-14T12:00:00Z", "2027-01-15T13:00:00Z", "no date"])("does not count when it is from %s", async (provenAt) => {
		await use(recipe(), false);
		await saveProof(home.paths, other(), proof(other(), provenAt));
		await buyRefused();
	});

	test("a recipe with two shops shows the checkout of each one and is proven only with both", async () => {
		const both = recipe({ origins: [FAKE_ORIGIN, OTHER_ORIGIN, PAY_ORIGIN] });
		await use(both);
		expect(await show()).toMatchObject({ proven: false, checkout: [{ origin: FAKE_ORIGIN, type: "shop-pay" }] });
		await updateState(home.paths, (state) => {
			state.checkouts = { ...state.checkouts, [`${OTHER_ORIGIN}|shopify-cart-link`]: { type: "shop-pay", methods: ["shop-pay"], direct: "shopify-cart-link", provenAt: "2027-01-15T11:00:00Z", run: "r" } };
		});
		expect(await show()).toMatchObject({ proven: true, checkout: [{ origin: FAKE_ORIGIN }, { origin: OTHER_ORIGIN }] });
	});

	test("is not enough without a test drive on this shop", async () => {
		await use(recipe(), false);
		await saveProof(home.paths, other(), proof(other()));
		await updateState(home.paths, (state) => void delete state.checkouts);
		await expect(run()).rejects.toThrow(`The checkout of ${FAKE_ORIGIN} is not proven for this time.`);
		expect(fake.requests()).toEqual([]);
		expect(await show()).toMatchObject({ proven: false, proof: "shop-pay", checkout: [] });
	});

	test("must still be fresh at the start time of a timed run", async () => {
		await use(recipe(), false);
		await saveProof(home.paths, other(), proof(other(), "2027-01-14T14:00:00Z"));
		expect(await show()).toMatchObject({ proven: true, checkout: [{ origin: FAKE_ORIGIN, type: "shop-pay" }] });
		await expect(run({ at: "2027-01-15T15:00:00Z" })).rejects.toThrow("is not proven");
	});

	test("does not count for a timed run when it is from the future", async () => {
		await use(recipe(), false);
		await saveProof(home.paths, other(), proof(other(), "2027-01-15T13:00:00Z"));
		await buyRefused({ at: "2027-01-15T14:00:00Z" });
	});

	test("does not count for a recipe with no Shop Pay review, and such a recipe saves none", async () => {
		const plain = (shop: string): Recipe => {
			const { direct: _, ...rest } = recipe({ shop });
			return rest;
		};
		await use(plain("fake-shop"), false);
		await saveProof(home.paths, other(), proof(other()));
		await buyRefused();
		await updateState(home.paths, (state) => void delete state.shopPayProofs);
		await saveProof(home.paths, plain("other-shop"), proof(plain("other-shop")));
		expect(readState(home.paths).shopPayProofs).toBeUndefined();
	});

	test.each([
		["a payment-page end", { pay: "sold-out" }, "payment-page"],
		["a review on the shop itself", { checkoutTo: "/review" }, "stuck"],
	] as const)("%s saves none", async (_, state, reason) => {
		arm(state);
		await use(recipe({ review: { ...PAY_REVIEW, total: { target: "#order-total", currency: "$", decimal: "." } } }), false);
		expect((await run({ stopAtReview: true, maxTotal: undefined })).result.reason).toBe(reason);
		expect(readState(home.paths)).toMatchObject({ proofs: {}, shopPayProofs: {} });
	});

	test("a state file from before this proof still reads", async () => {
		await updateState(home.paths, (state) => void delete state.shopPayProofs);
		expect(await show()).toMatchObject({ proven: true, proof: "recipe" });
		expect((await run()).result).toMatchObject({ status: "bought" });
	});
});

describe("the fake shop with a payment page", () => {
	test("gives a valid recipe with two origins", () => {
		const value = recipeFor(4173, true, true);
		expect(parseRecipe(value)).toEqual(value);
		expect(value.origins).toEqual([`http://${HOST}:4173`, payOrigin(4173)]);
	});

	test("serves the payment page on its own port", async () => {
		const server = serveShop(0, newShopState({ pay: "quantity" }), 0, payFetch);
		try {
			expect(await (await fetch(`http://${HOST}:${server.port}/checkout/example`)).text()).toContain('data-count="3"');
		} finally {
			server.stop(true);
		}
	});

	test("the fake run takes only a loopback item", async () => {
		await expect(fakeRun(["--item", "https://shop.example.test/new"])).rejects.toThrow("--item needs an address");
	});
});
