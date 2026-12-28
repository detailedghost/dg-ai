import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createDriver } from "../src/snipe/driver";
import { type FakeExt, checkFlow, fakeClock, fakeExt } from "./snipe-fixtures";
import { newShopState } from "./snipe-shop";

const clock = fakeClock();
let fake: FakeExt;

beforeEach(() => {
	fake = fakeExt(newShopState(), { clock });
});

afterEach(() => {
	try {
		checkFlow(fake);
	} finally {
		fake.dispose();
	}
});

const driver = () => createDriver({ ext: fake.deps, sleep: clock.sleep });
const open = (path: string) => driver().send("open", [`http://127.0.0.1:4173${path}`]);

describe("the fake extension", () => {
	test("one click on a form button makes one shop request", async () => {
		await open("/item");
		const before = fake.state.cart;
		await driver().send("click", ["#add-to-cart"]);

		expect(fake.state.cart).toBe(before + 1);
		expect(fake.url()).toBe("http://127.0.0.1:4173/cart");
	});

	test("the whole flow ends in exactly one order after one buy click", async () => {
		const d = driver();
		await open("/item");
		await d.send("click", ["#add-to-cart"]);
		await d.send("click", ["#checkout"]);
		await d.send("check", ["#terms"]);
		await d.send("click", ["#continue"]);
		const total = await d.send("count", ["#order-total"]);
		await d.send("click", ["#buy"]);

		expect(total.text).toContain('1. <p id="order-total"> p "$123.45"');
		expect(fake.buyPosts()).toBe(1);
		expect(fake.state.orders).toBe(1);
		expect(fake.url()).toBe("http://127.0.0.1:4173/confirmation");
	});

	test("a click on a missing or ambiguous target changes nothing and answers with the extension texts", async () => {
		await open("/sign-in");

		expect((await driver().send("click", ["#nope"])).text).toBe("No element matches #nope.");
		expect((await driver().send("click", ["input"])).text).toBe("input matches 2 elements; use a ref from snapshot or a narrower selector.");
	});

	test("check says when the box was already checked", async () => {
		await open("/checkout");

		expect((await driver().send("check", ["#terms"])).text).toBe('### Result\nchecked checkbox "Terms"');
		expect((await driver().send("check", ["#terms"])).text).toBe('### Result\ncheckbox "Terms" was already checked');
	});

	test("a secret field takes a fill only during an unmask", async () => {
		await open("/sign-in");
		const refused = await driver().send("fill", ["#sign-in-field", "x"]);
		await driver().send("unmask", []);
		const filled = await driver().send("fill", ["#sign-in-field", "x"]);

		expect(refused.class).toBe("browser-error");
		expect(refused.text).toContain("only during an unmask grant");
		expect(filled.class).toBe("ok");
	});

	test("a sold-out item has no add-to-cart button and a reload brings the release in", async () => {
		fake.state.releaseAt = clock.now().getTime() + 60_000;
		const d = driver();
		await open("/item");
		const before = await d.send("count", ["#add-to-cart"]);
		await clock.sleep(61_000);
		await d.send("reload", []);
		const after = await d.send("count", ["#add-to-cart"]);

		expect(before.text).toContain("matches 0 elements");
		expect(after.text).toContain("matches 1 element");
	});

	test("the verbs the fake does not answer are refused by the driver before they reach it", async () => {
		await expect(driver().send("eval" as never, [])).rejects.toThrow();
		expect(fake.requests()).toHaveLength(0);
	});
});
