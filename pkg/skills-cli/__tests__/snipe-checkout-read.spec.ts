import { beforeEach, describe, expect, test } from "bun:test";
import { type CheckoutPage, type OrderWait, type OrderWant, SETTLE_MS, checkShopOrder, readMethods } from "../src/snipe/checkout";
import { type CheckoutTargets, parseRecipe } from "../src/snipe/recipe";
import { type FakeClock, OWN_CHECKOUT, fakeClock, validRecipe } from "./snipe-fixtures";

type View = { total?: string[]; item?: string[]; quantity?: string[]; pending?: number; other?: Record<string, number> };

let clock: FakeClock;
let view: (elapsed: number) => View;
let reads: string[];

const FULL: View = { total: ["$131.20"], item: ["Item A Extra-Large"], quantity: ["1"], pending: 0 };
const page: CheckoutPage = {
	now: () => clock.now(),
	sleep: (ms, signal) => clock.sleep(ms, signal),
	async count(target) {
		await clock.sleep(20);
		reads.push(target);
		const now = view(clock.elapsed());
		const labels = { "#own-total": now.total, ".own-line": now.item, ".own-qty": now.quantity }[target];
		if (labels) return { matches: labels.length, label: labels[0] };
		return { matches: target === ".own-pending" ? (now.pending ?? 0) : (Object.entries(now.other ?? {}).find(([part]) => target.includes(part))?.[1] ?? 0), label: undefined };
	},
};
const check = (want: Partial<OrderWant> = {}, wait: Partial<OrderWait> = {}, targets: CheckoutTargets = OWN_CHECKOUT) =>
	checkShopOrder(page, targets, { words: ["Item A", "extra large"], maxMinor: 50_000, ...want }, { ms: 8_000, ...wait });

beforeEach(() => {
	clock = fakeClock();
	reads = [];
	view = () => FULL;
});

describe("the one check of an order", () => {
	test("passes for the item, quantity 1 and a final total under the limit", async () => {
		expect(await check()).toEqual({ order: { item: "Item A Extra-Large", quantity: 1, total: "131.20", totalFinal: true }, minor: 13_120, fault: null });
		expect(clock.elapsed()).toBeGreaterThanOrEqual(SETTLE_MS);
	});

	test.each<[string, View, string]>([
		["another item", { item: ["Item A Small"] }, "item-not-confirmed"],
		["two lines", { item: ["Item A Extra-Large", "Item B"] }, "item-not-confirmed"],
		["quantity 3", { quantity: ["3"] }, "quantity-not-one"],
		["no quantity", { quantity: [] }, "quantity-not-one"],
		["a quantity with two numbers", { quantity: ["1 of 2"] }, "quantity-not-one"],
		["no total", { total: [] }, "total-unreadable"],
		["two totals", { total: ["$1.00", "$2.00"] }, "total-unreadable"],
		["a pending part", { pending: 1 }, "total-not-final"],
		["a total over the limit", { total: ["$500.01"] }, "over-max-total"],
	])("refuses %s", async (_, change, fault) => {
		view = () => ({ ...FULL, ...change });
		expect((await check()).fault).toBe(fault);
	});

	test("refuses with no name to check and with no limit", async () => {
		expect((await check({ words: [] })).fault).toBe("item-not-confirmed");
		expect((await check({ maxMinor: undefined })).fault).toBe("no-max-total");
	});

	test("waits for the tax and the shipping, and takes the later total", async () => {
		view = (elapsed) => (elapsed < 2_000 ? { ...FULL, total: ["$123.45"], pending: 1 } : FULL);
		expect(await check()).toMatchObject({ minor: 13_120, fault: null });
		expect(clock.elapsed()).toBeGreaterThanOrEqual(2_000 + SETTLE_MS);
	});

	test("the 1.5 s start when the pending part goes away, also with an equal amount", async () => {
		view = (elapsed) => ({ ...FULL, pending: elapsed < 3_000 ? 1 : 0 });
		expect((await check()).fault).toBeNull();
		expect(clock.elapsed()).toBeGreaterThanOrEqual(3_000 + SETTLE_MS);
	});

	test("a total that keeps changing is never final", async () => {
		view = (elapsed) => ({ ...FULL, total: [`$${100 + Math.floor(elapsed / 1_000)}.00`] });
		expect(await check()).toMatchObject({ order: { totalFinal: false }, fault: "total-not-final" });
	});

	test("a total that changes while the item is read is not final", async () => {
		view = () => ({ ...FULL, total: [reads.includes(".own-line") ? "$140.00" : "$131.20"] });
		expect(await check()).toMatchObject({ order: { total: "140.00", totalFinal: false }, fault: "total-not-final" });
	});

	test("without pending targets a total is never final", async () => {
		const { pending: _, ...targets } = OWN_CHECKOUT;
		expect((await check({}, {}, targets)).fault).toBe("total-not-final");
	});

	test("a total that is known as final needs one equal read only", async () => {
		expect((await check({}, { known: 13_120 })).fault).toBeNull();
		expect(clock.elapsed()).toBeLessThan(500);
		view = () => ({ ...FULL, total: ["$140.00"] });
		expect((await check({}, { ms: 0, known: 13_120 })).fault).toBe("total-not-final");
	});

	test.each<[string, View]>([
		["a pending part", { pending: 1 }],
		["another amount", { total: ["$140.00"] }],
	])("a known total needs the full 1.5 s again after %s", async (_, change) => {
		view = (elapsed) => ({ ...FULL, ...(elapsed < 200 ? change : {}) });
		expect((await check({}, { known: 13_120 })).fault).toBeNull();
		expect(clock.elapsed()).toBeGreaterThanOrEqual(200 + SETTLE_MS);
	});

	test("endOnPending does not wait for a pending part", async () => {
		view = () => ({ ...FULL, pending: 1 });
		expect((await check({}, { endOnPending: true })).fault).toBe("total-not-final");
		expect(clock.elapsed()).toBeLessThan(500);
	});
});

describe("the payment methods", () => {
	test("a late method is found, and a missing one is only not known", async () => {
		view = (elapsed) => ({ other: { "card-fields": 6, ...(elapsed > 3_000 ? { paypal: 2 } : {}) } });
		expect(await readMethods(page, 5_000)).toEqual({ methods: ["card", "paypal"], notKnown: ["shop-pay", "google-pay", "apple-pay"] });
	});

	test("with no wait each method is read once", async () => {
		expect((await readMethods(page, 0)).methods).toEqual([]);
		expect(reads).toHaveLength(5);
	});
});

describe("the checkout key of a recipe", () => {
	const parse = (checkout: unknown) => parseRecipe({ ...validRecipe(), checkout });

	test("is kept as it is, and a recipe without it does not get one", () => {
		expect(parse(OWN_CHECKOUT).checkout).toEqual(OWN_CHECKOUT);
		expect("checkout" in parseRecipe(validRecipe())).toBe(false);
	});

	test.each([
		[{ ...OWN_CHECKOUT, pending: [] }, "recipe.checkout.pending needs 1 to 4 entries"],
		[{ ...OWN_CHECKOUT, pending: undefined }, "recipe.checkout.pending must be a list"],
		[{ ...OWN_CHECKOUT, quantity: undefined }, "recipe.checkout.quantity must be"],
		[{ ...OWN_CHECKOUT, item: undefined }, "recipe.checkout.item must be an object"],
		[{ ...OWN_CHECKOUT, buy: "#pay" }, "recipe.checkout.buy is not a recipe key"],
	])("refuses %j", (checkout, message) => {
		expect(() => parse(checkout)).toThrow(message);
	});
});
