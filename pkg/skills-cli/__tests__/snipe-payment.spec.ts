import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { DesktopNotice } from "@dg/common/node";
import { runSnipe } from "../src/snipe";
import { resetBuyGuard } from "../src/snipe/buy";
import { isPaymentOrigin, selectedAddress } from "../src/snipe/payment";
import { type Recipe, recipeHash } from "../src/snipe/recipe";
import { readState, saveRecipe, updateState } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, type TempHome, checkFlow, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = `${FAKE_ORIGIN}/item`;
const LIST = `${FAKE_ORIGIN}/new`;
const SHOP_PAY = "https://shop.app/checkout/example";
const PAYPAL = "https://www.paypal.com/checkoutnow?token=example";
const LOST = "pw --ext failed in the browser: Frame with ID 0 was removed.";
const NOTICE = "snipe fake-shop: at-review (payment-page) The checkout is open in your browser. Check the item, the quantity and the total, then pay by hand. Do not run again.";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let notices: DesktopNotice[];

const recipe = (direct?: Recipe["direct"]): Recipe => ({ ...validRecipe(), ...(direct ? { direct } : {}) });

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState({ productLinks: true, ...state }), { clock });
}

beforeEach(() => {
	resetBuyGuard();
	home = tempHome();
	clock = fakeClock();
	notices = [];
	arm();
	saveRecipe(home.paths, recipe());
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

async function run(extra: Record<string, unknown> = {}, ext: Partial<FakeExt["deps"]> = {}) {
	const out: string[] = [];
	const code = await runSnipe(
		"run",
		["fake-shop"],
		{ ext: true, item: ITEM, stopAtReview: true, ...extra },
		{
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: () => {},
			now: clock.now,
			sleep: clock.sleep,
			random: () => 0.5,
			assertExtension: () => {},
			ext: { ...fake.deps, ...ext },
			notice: async (notice) => {
				notices.push(notice);
				return "sent";
			},
		},
	);
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

const step = (result: Record<string, any>, page: string) => result.steps.find((entry: { page: string }) => entry.page === page)?.result;
const clicks = (target: string) => fake.requests().filter((entry) => entry.verb === "click" && entry.request.target === target).length;

function expectPayment({ code, result }: { code: number; result: Record<string, any> }): void {
	expect(result).toMatchObject({ status: "at-review", reason: "payment-page", page: "payment", step: null, total: null });
	expect(code).toBe(0);
	expect(fake.askedOn()).toEqual([]);
	expect(notices.map((notice) => notice.body)).toEqual([NOTICE]);
	expect(readState(home.paths)).toMatchObject({ proofs: {}, orders: [] });
}

const onContinue = (action: () => void): Partial<FakeExt["deps"]> => ({
	connect: async (...args) => {
		const client = await fake.deps.connect(...args);
		return {
			...client,
			request: (frame, ...rest) => {
				const { request } = frame as { request: { verb: string; target?: string } };
				if (request.verb === "click" && request.target === "#continue") action();
				return client.request(frame, ...rest);
			},
		};
	},
});

describe.each([
	["Shop Pay", SHOP_PAY],
	["PayPal", PAYPAL],
])("a checkout that goes to %s", (_, address) => {
	test("ends as payment-page after the last click, with no read on that page", async () => {
		arm({ checkoutTo: address });
		const done = await run();
		expectPayment(done);
		expect(done.result.steps.filter((entry: { page: string }) => entry.page === "checkout").map((entry: { result: string }) => entry.result)).toEqual(["done", "done"]);
	});

	test.each(["shopify-cart-link", "shopify-cart-link-any-payment"] as const)("ends as payment-page from the direct link %s", async (direct) => {
		saveRecipe(home.paths, recipe(direct));
		arm({ checkoutTo: address });
		const done = await run({ item: LIST, find: "Item A" });
		expectPayment(done);
		expect(step(done.result, "direct")).toBe("done");
	});

	test.each([400, 2_000, 9_000])("a redirect that comes %d ms after the click ends as payment-page", async (ms) => {
		arm({ checkoutTo: "/slow-checkout" });
		fake.leaveAfter(ms, "/slow-checkout", address);
		const { result, code } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
		expect(code).toBe(0);
		expect(fake.askedOn()).toEqual([]);
	});

	test("a lost reply to the last click is not sent again and ends as payment-page", async () => {
		const done = await run(
			{},
			onContinue(() => {
				fake.leave(address);
				fake.failNext("click", LOST);
			}),
		);
		expectPayment(done);
		expect(clicks("#continue")).toBe(1);
	});

	test("--max-total does not buy there and keeps no order record", async () => {
		await updateState(home.paths, (state) => {
			state.proofs["fake-shop"] = { hash: recipeHash(recipe()), provenAt: "2027-01-15T11:00:00Z", run: "r" };
		});
		arm({ checkoutTo: address });
		const { result } = await run({ stopAtReview: undefined, maxTotal: "500" });
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
		expect(readState(home.paths).orders).toEqual([]);
		expect(clicks("#buy")).toBe(0);
	});

	test("before the last checkout click it stays off-site", async () => {
		const { result } = await run({}, {
			connect: async (...args) => {
				if (clicks("#checkout") === 1) fake.leave(address);
				return fake.deps.connect(...args);
			},
		});
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
	});
});

test("a checkout page of the shop that never moves on stops as stuck", async () => {
	arm({ checkoutTo: "/slow-checkout" });
	const { result } = await run();
	expect(result).toMatchObject({ status: "stopped", reason: "stuck" });
});

test.each(["https://shop.app.example.test/c", "http://shop.app/c", "https://pay.shop.app/c", "https://paypal.com/c", "https://www.paypal.com.example.test/c", "https://www.paypal.com:8443/c"])("%s is off-site after the last click", async (address) => {
	arm({ checkoutTo: address });
	const { result, code } = await run();
	expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
	expect(code).toBe(3);
	expect(fake.askedOn()).toEqual([]);
});

test("a lost reply to the last click goes on to the review when the checkout opens", async () => {
	const { result } = await run(
		{},
		onContinue(() => {
			fake.leave("/review");
			fake.failNext("click", LOST);
		}),
	);
	expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	expect(clicks("#continue")).toBe(1);
});

test("a lost reply to the last click with no new page stops as before after 15 s", async () => {
	const { result } = await run({}, onContinue(() => fake.failNext("click", LOST)));
	expect(result).toMatchObject({ status: "stopped", reason: "browser-error", step: "Continue" });
	expect(clicks("#continue")).toBe(1);
	expect(clock.elapsed()).toBeGreaterThan(15_000);
});

test("the plain link has no payment value and ends on the checkout page of the shop", async () => {
	saveRecipe(home.paths, recipe("shopify-cart-link-any-payment"));
	arm({ checkoutTo: "/checkouts/cn/example" });
	const done = await run({ item: LIST, find: "Item A" });
	expectPayment(done);
	expect(fake.requests().filter((entry) => entry.verb === "open").map((entry) => entry.request.url)).toContain(`${FAKE_ORIGIN}/cart/1004522:1`);
});

test("a slow total count over the deadline still ends the Shop Pay link on the shop checkout as payment-page", async () => {
	saveRecipe(home.paths, recipe("shopify-cart-link"));
	arm({ checkoutTo: "/checkouts/cn/example" });
	const slow: Partial<FakeExt["deps"]> = {
		connect: async (...args) => {
			const client = await fake.deps.connect(...args);
			return {
				...client,
				request: async (frame, ...rest) => {
					const { request } = frame as { request: { verb: string; target?: string } };
					if (request.verb === "count" && request.target === "#order-total") await clock.sleep(4_000);
					return client.request(frame, ...rest);
				},
			};
		},
	};
	const { result, code } = await run({ item: LIST, find: "Item A" }, slow);
	expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
	expect(code).toBe(0);
});

test("a stopIf element on the checkout page of the shop stops the plain link as blocked", async () => {
	saveRecipe(home.paths, recipe("shopify-cart-link-any-payment"));
	arm({ checkoutTo: "/checkouts/cn/example", promptOn: "checkouts" });
	expect((await run({ item: LIST, find: "Item A" })).result).toMatchObject({ status: "stopped", reason: "blocked" });
});

test("an address that stays unknown after the last click stops the run with no read of the page", async () => {
	arm({ checkoutTo: SHOP_PAY });
	const { result } = await run({}, onContinue(() => {
		for (let index = 0; index < 200; index++) fake.failNext("tabs", "The browser gave no tab list.");
	}));
	expect(result).toMatchObject({ status: "stopped", reason: "browser-error" });
	expect(fake.askedOn()).toEqual([]);
});

describe("the tab address", () => {
	test("comes only from the selected tab", () => {
		expect(selectedAddress(`### Tabs\n- 2: ${SHOP_PAY}\n- [selected] 1: A — B — ${PAYPAL}`)).toBe(PAYPAL);
		expect(selectedAddress(`### Tabs\n- [selected] 1: ${SHOP_PAY}`)).toBe(SHOP_PAY);
		expect(selectedAddress(`### Tabs\n- [selected] 1: ${SHOP_PAY} — https://shop.example.test/`)).toBe("https://shop.example.test/");
	});

	test("is unknown for a browser page, no selected tab or another reply", () => {
		for (const text of ["### Tabs\n- [selected] 1: (browser page)", `### Tabs\n- 1: ${SHOP_PAY}`, `### Page\n- [selected] 1: ${SHOP_PAY}`, ""]) expect(selectedAddress(text)).toBeUndefined();
	});

	test("only the exact payment origins count", () => {
		expect(["https://shop.app", "https://www.paypal.com"].every(isPaymentOrigin)).toBe(true);
		expect(["http://shop.app", "https://www.shop.app", "https://paypal.com", ""].some(isPaymentOrigin)).toBe(false);
	});
});
