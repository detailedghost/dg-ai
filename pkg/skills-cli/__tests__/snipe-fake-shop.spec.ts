import { beforeEach, describe, expect, test } from "bun:test";
import { HOST, handle, recipeFor, serveShop } from "../../../scripts/snipe-fake-shop";
import { parseRecipe } from "../src/snipe/recipe";
import { type ShopState, newShopState } from "./snipe-shop";

let state: ShopState;

beforeEach(() => {
	state = newShopState();
});

const get = (path: string) => handle(new Request(`http://${HOST}:4173${path}`), state);
const post = (path: string) =>
	handle(new Request(`http://${HOST}:4173${path}`, { method: "POST", body: new URLSearchParams(), redirect: "manual" }), state);

describe("scripts/snipe-fake-shop.ts", () => {
	test("serves on the loopback address only", () => {
		expect(HOST).toBe("127.0.0.1");
	});

	test("serves the item page", async () => {
		const response = await get("/item");

		expect(response.status).toBe(200);
		expect(await response.text()).toContain('id="add-to-cart"');
	});

	test("a buy post counts one order and redirects to the confirmation", async () => {
		const response = await post("/buy");

		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/confirmation");
		expect(state.orders).toBe(1);
		expect(await (await get("/__state")).json()).toEqual({ orders: 1, cart: 0, signedIn: true });
	});

	test("an item before its release time has no add-to-cart button", async () => {
		state.releaseAt = Date.now() + 60_000;

		expect(await (await get("/item")).text()).not.toContain("add-to-cart");
	});

	test("the list page shows the item link only from the release time", async () => {
		state.releaseAt = Date.now() + 60_000;
		expect(await (await get("/new")).text()).not.toContain('href="/item"');

		state.releaseAt = 0;
		expect(await (await get("/new")).text()).toContain('href="/item"');
	});

	test("an item before disabledUntil shows a disabled add-to-cart button", async () => {
		state.disabledUntil = Date.now() + 60_000;
		const html = await (await get("/item")).text();

		expect(html).toContain("add-to-cart");
		expect(html).toContain("disabled");
	});

	test("a delay holds back a page load, not the state", async () => {
		const server = serveShop(0, state, 120);
		try {
			const time = async (path: string) => {
				const from = performance.now();
				await (await fetch(`http://${HOST}:${server.port}${path}`)).text();
				return performance.now() - from;
			};
			expect(await time("/item")).toBeGreaterThanOrEqual(110);
			expect(await time("/__state")).toBeLessThan(110);
		} finally {
			server.stop(true);
		}
	});

	test("a drawer item has no checkout control before Add to cart", async () => {
		state.drawer = true;
		const html = await (await get("/item")).text();
		expect(html).toContain('<template id="drawer">');
		expect(html).toContain("data-drawer");
	});

	test("the recipe it prints passes the recipe check for the origin of the port", () => {
		expect(parseRecipe(recipeFor(4999)).origins).toEqual(["http://127.0.0.1:4999"]);
	});

	test("the recipe it prints checks payment, shipping and quantity on the review page", async () => {
		const recipe = parseRecipe(recipeFor(4173));
		const html = await (await get("/review")).text();

		expect(recipe.review.ready?.map((entry) => entry.name)).toEqual(["payment", "shipping"]);
		expect(html).toContain('id="payment-method"');
		expect(html).toContain('id="ship-to"');
		expect(html).toContain('class="qty-one"');
	});

	test("--no-payment and --qty change the review page", async () => {
		state.payment = false;
		state.qty = 2;
		const html = await (await get("/review")).text();

		expect(html).not.toContain("payment-method");
		expect(html).not.toContain("qty-one");
	});
});
