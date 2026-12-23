import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { formatNetwork, redactSecrets, redactText } from "@dg/common";
import type { DesktopNotice } from "@dg/common/node";
import { runSnipe } from "../src/snipe";
import { parseCart, parseProduct, parseStorefront, productHandle, storefrontBody } from "../src/snipe/direct";
import { type Recipe, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { MAX_RELOADS } from "../src/snipe/run";
import { saveRecipe } from "../src/snipe/store";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, STOPPED_TEXT, type TempHome, checkFlow, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const LIST = `${FAKE_ORIGIN}/new`;
const PRODUCT = `${FAKE_ORIGIN}/products/item-a`;
const START = Date.parse("2027-01-15T12:00:00Z");
const AT = 600_000;
const LINK = `${FAKE_ORIGIN}/cart/1004522:1?payment=shop_pay`;
const NOT_ALLOWED = "The user clicked Deny in the browser; pw --ext network --values shows values on 127.0.0.1:4173 only after the user clicks Allow in the dg approval window.";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let log: string[];
let notices: DesktopNotice[];

const recipe = (change: (value: Recipe) => void = () => {}): Recipe => {
	const value = validRecipe();
	value.direct = "shopify-cart-link";
	value.pages = [
		{ name: "item", steps: [{ name: "Add to cart", verb: "click", target: "#add-to-cart" }] },
		...value.pages.slice(1),
	];
	change(value);
	return value;
};

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState({ productLinks: true, ...state }), { clock });
}

beforeEach(() => {
	home = tempHome();
	clock = fakeClock();
	log = [];
	notices = [];
	arm();
	saveRecipe(home.paths, recipe());
});

afterEach(() => {
	try {
		checkFlow(fake);
		expect(fake.buyPosts()).toBe(0);
		expect(opened().length).toBeLessThanOrEqual(1);
		expect(opened().length === 0 || clicked("#add-to-cart") === 0).toBe(true);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

const opened = () => fake.requests().filter((entry) => entry.verb === "open" && String(entry.request.url).includes("/cart/"));
const clicked = (target: string) => fake.requests().filter((entry) => entry.verb === "click" && entry.request.target === target).length;
const reads = () => fake.requests().filter((entry) => entry.verb === "fetch" && entry.request.method !== "HEAD" && entry.request.url !== "/cart.js");

async function run(extra: Record<string, unknown> = {}, random: () => number = () => 0.5) {
	const out: string[] = [];
	const code = await runSnipe(
		"run",
		["fake-shop"],
		{ ext: true, item: LIST, find: "Item A", stopAtReview: true, ...extra },
		{
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: (line) => void log.push(line),
			now: clock.now,
			sleep: clock.sleep,
			random,
			assertExtension: () => {},
			ext: { ...fake.deps },
			notice: async (notice) => {
				notices.push(notice);
				return "sent";
			},
		},
	);
	const result = JSON.parse(out.join("")) as Record<string, any>;
	return { code, result, link: result.steps.find((step: { page: string }) => step.page === "direct")?.result };
}

const timed = { at: "2027-01-15T12:10:00Z" };

describe("the direct recipe key", () => {
	test("takes only shopify-cart-link and changes no other hash", () => {
		expect(parseRecipe(recipe()).direct).toBe("shopify-cart-link");
		expect(() => parseRecipe({ ...validRecipe(), direct: "other" })).toThrow("recipe.direct must be shopify-cart-link or shopify-cart-link-any-payment");
		expect("direct" in parseRecipe(validRecipe())).toBe(false);
		expect(recipeHash(parseRecipe(validRecipe()))).toBe(recipeHash(validRecipe()));
	});

	test("a recipe without it sends no fetch and has no direct step", async () => {
		saveRecipe(home.paths, recipe((value) => delete value.direct));
		const { result, link } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(link).toBeUndefined();
		expect(fake.verbs()).not.toContain("fetch");
	});
});

describe("the checkout link", () => {
	test("--find goes from the link to the checkout with no cart click", async () => {
		const { code, result, link } = await run();
		expect(code).toBe(0);
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review", total: "123.45" });
		expect(link).toBe("done");
		expect(opened().map((entry) => entry.request.url)).toEqual([LINK]);
		expect(clicked("#add-to-cart") + clicked("#checkout")).toBe(0);
		expect(fake.state.cart).toBe(1);
	});

	test("a product address as --item works too, timed and untimed", async () => {
		expect((await run({ item: PRODUCT, find: undefined })).link).toBe("done");
		clock = fakeClock();
		arm();
		const { result, link } = await run({ item: PRODUCT, find: undefined, ...timed });
		expect(link).toBe("done");
		expect(Date.parse(result.firedAt) - START).toBe(AT);
	});

	test("asks for the values approval before the time, with a HEAD request", async () => {
		arm({ releaseAt: START + AT });
		await run(timed);
		const first = fake.requests().find((entry) => entry.verb === "fetch");
		expect(first?.request).toMatchObject({ method: "HEAD", values: true });
		expect(first?.at).toBeLessThan(AT - 120_000);
	});

	test("another origin after the link ends off-site, and the notice says that the checkout is open", async () => {
		arm({ offSiteOn: "cart-link" });
		const { code, result, link } = await run();
		expect(code).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site", page: "direct", step: "checkout link" });
		expect(link).toBe("done");
		expect(JSON.stringify(notices)).toContain("The checkout link was opened. Finish by hand in your browser. Do not run again.");
	});

	test.each(["challenge", "stuck"])("a %s after the link stops the run and never opens the link again", async (reason) => {
		arm(reason === "challenge" ? { captchaOn: "cart-link" } : {});
		if (reason === "stuck") saveRecipe(home.paths, recipe((value) => (value.review.total.target = "#not-there")));
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(opened()).toHaveLength(1);
		expect(clicked("#add-to-cart")).toBe(0);
	});

	test("a lost reply to the open of the link stops the run with no second open", async () => {
		fake.failNext("open", "pw --ext failed in the browser: the page returned an unexpected result", 1);
		const { result, link } = await run();
		expect(opened()).toHaveLength(1);
		expect(result.status).toBe("stopped");
		expect(link).toBe("failed");
		expect(JSON.stringify(notices)).toContain("The checkout link may be open. Check your browser before you run again.");
	});

	test("a redirect to another variant than the one asked for goes back to the clicks", async () => {
		arm({ variantRedirect: "/products/item-a?variant=1004522" });
		const { link } = await run({ item: `${PRODUCT}?variant=1`, find: undefined });
		expect(link).toBe("not-reached");
		expect(opened()).toHaveLength(0);
	});

	test("a Stop before the link opens does not say that the checkout is open", async () => {
		fake.failNext("open", STOPPED_TEXT, 1);
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(JSON.stringify(notices)).not.toContain("checkout link");
	});

	test("the variant in the item address opens only when it is the available one", async () => {
		expect((await run({ item: `${PRODUCT}?variant=1004522`, find: undefined })).link).toBe("done");
		arm({ variants: [{ id: 1, available: false }, { id: 2, available: true }] });
		const { link } = await run({ item: `${PRODUCT}?variant=1`, find: undefined });
		expect(link).toBe("not-reached");
		expect(opened()).toHaveLength(0);
	});
});

describe("the first reloads", () => {
	const reloads = () => fake.requests().filter((entry) => entry.verb === "reload").map((entry) => entry.at - AT);

	test("an item that shows 0.5 s after the time gets the link sooner than at the normal pace", async () => {
		arm({ releaseAt: START + AT + 500 });
		await run(timed);
		const link = (opened()[0]?.at ?? 0) - AT - 500;
		clock = fakeClock();
		arm({ releaseAt: START + AT + 500 });
		saveRecipe(home.paths, recipe((value) => delete value.direct));
		await run(timed);
		const find = (fake.requests().find((entry) => entry.verb === "click")?.at ?? 0) - AT - 500;
		console.log("ms after the release", { linkWithEarlyReloads: link, findClickAtTheNormalPace: find });
		expect(link).toBeLessThan(2_500);
		expect(find).toBeGreaterThan(4_000);
	});

	test("come at about 0, 1.5, 3 and 5 s, then at the normal pace, 25 at most", async () => {
		arm({ releaseAt: START + AT + 900_000 });
		await run(timed);
		const times = reloads();
		for (const [index, want] of [0, 1_500, 3_000, 5_000].entries()) expect(Math.abs((times[index] as number) - want)).toBeLessThan(500);
		for (const [index, time] of times.slice(4).entries()) expect(time - (times[index + 3] as number)).toBeGreaterThanOrEqual(4_000);
		expect(times.length).toBeLessThanOrEqual(25);
	});

	test("keep the normal pace with no direct key", async () => {
		arm({ releaseAt: START + AT + 900_000 });
		saveRecipe(home.paths, recipe((value) => delete value.direct));
		await run(timed);
		const times = reloads();
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(4_900);
	});

	test("stop at the first page with too many requests", async () => {
		arm({ listLimitAt: START + AT + 1_000, releaseAt: START + AT + 900_000 });
		const { result } = await run(timed);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(reloads()).toHaveLength(2);
	});
});

describe("the wait for stock", () => {
	test("polls the product no faster than the reload pace until a variant is available", async () => {
		arm({ releaseAt: START + AT, variantsAt: START + AT + 12_000 });
		const { link } = await run(timed);
		expect(link).toBe("done");
		const times = reads().map((entry) => entry.at);
		expect(times.length).toBeGreaterThan(2);
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(4000);
	});

	test("ends not-released with no cart action when no variant comes in the window", async () => {
		arm({ releaseAt: START + AT, variantsAt: START + AT + 900_000 });
		const { result } = await run(timed);
		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(opened()).toHaveLength(0);
		expect(fake.state.cart).toBe(0);
	});
});

describe("the cart before a run", () => {
	test("an old item stops the run before the time and stays in the cart", async () => {
		arm({ cart: 2 });
		const { result, code } = await run(timed);
		expect(result).toMatchObject({ status: "stopped", reason: "cart-not-empty", step: "cart" });
		expect(code).toBe(3);
		expect(Date.parse(result.endedAt)).toBeLessThan(START + AT);
		expect(fake.state.cart).toBe(2);
		expect(fake.verbs()).not.toContain("click");
		expect(opened()).toHaveLength(0);
	});

	test("an item that comes during the wait stops the run before the time", async () => {
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() > AT - 125_000 && clock.elapsed() < AT) fake.state.cart = 1;
			return connect(...args);
		};
		expect((await run(timed)).result).toMatchObject({ status: "stopped", reason: "cart-not-empty" });
		expect(opened()).toHaveLength(0);
	});

	test("a cart that cannot be read is only a note in a test drive", async () => {
		arm({ cartFile: "none" });
		expect((await run()).result).toMatchObject({ status: "at-review" });
		expect(log).toContain("snipe: the cart cannot be read. Check that it is empty.");
	});

	test("a 429 stops the run", async () => {
		arm({ cartFile: "limited" });
		expect((await run()).result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	test("the count comes from the cart, not from a note or an item", () => {
		const reply = (body: string) => ["### Fetch", "- 12:00:00 fetch GET https://shop.example.test/cart.js → 200", "  response body: application/json, 9 bytes", `    ${body}`].join("\n");
		expect(parseCart(reply(JSON.stringify({ note: '"item_count":0', item_count: 3, items: [] })))).toEqual({ kind: "count", items: 3 });
		expect(parseCart(reply('{"items":[{"item_count":0}]}'))).toEqual({ kind: "not-known" });
		expect(parseCart(reply('{"attributes":{"item_count":0},"item_count":2,"items":[]}'))).toEqual({ kind: "count", items: 2 });
		expect(parseCart(reply('{"items":[{"item_count":0}],"item_count":4}'))).toEqual({ kind: "count", items: 4 });
		expect(parseCart(reply('{"item_count":1…'))).toEqual({ kind: "not-known" });
		expect(parseCart(reply("<html>"))).toEqual({ kind: "not-known" });
	});
});

test.each([0, 1])("a tab that goes away at read %d of the preparation is opened again", async (skip) => {
	fake.failNext("fetch", "This agent has no tab yet. Run pw --ext new <url> first.", skip);
	const { link } = await run(timed);
	expect(link).toBe("done");
	expect(log.some((line) => line.includes("not used"))).toBe(false);
});

describe("a known product address", () => {
	const reloads = () => fake.requests().filter((entry) => entry.verb === "reload");

	test("with --find the run stays on the product and uses no list", async () => {
		arm({ releaseAt: START + AT, variantsAt: START + AT + 900 });
		const { result, link } = await run({ item: PRODUCT, ...timed });
		expect(link).toBe("done");
		expect(result.steps.some((step: { page: string }) => step.page === "find")).toBe(false);
		expect(fake.verbs()).not.toContain("click");
		expect(reads().map((entry) => entry.at).filter((at) => at >= AT).length).toBe(2);
		expect(opened()[0]?.at).toBeLessThan(AT + 3_000);
	});

	test("a product page that does not exist before the time is waited for", async () => {
		arm({ releaseAt: START + AT + 2_500, hiddenUntilRelease: true });
		const { link } = await run({ item: PRODUCT, ...timed });
		expect(link).toBe("done");
		expect(opened()[0]?.at).toBeLessThan(AT + 5_000);
	});

	test("one that never comes ends not-released with a bounded number of reads", async () => {
		arm({ releaseAt: START + AT + 900_000, hiddenUntilRelease: true });
		expect((await run({ item: PRODUCT, ...timed }, () => 0)).result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(reads().length).toBeLessThanOrEqual(35);
		expect(reloads().length).toBe(MAX_RELOADS);
	});

	test("a shop with no product file goes to the clicks when the button shows", async () => {
		arm({ releaseAt: START + AT + 2_000, productStatus: 404 });
		const { result, link } = await run({ item: PRODUCT, ...timed });
		expect(link).toBe("not-reached");
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(clicked("#add-to-cart")).toBe(1);
	});
});

describe("the limits of the direct path", () => {
	test("--max-total is refused before any request", async () => {
		await expect(run({ stopAtReview: undefined, maxTotal: "500" })).rejects.toThrow("A recipe with direct never buys.");
		expect(fake.requests()).toHaveLength(0);
	});

	test("a page that changes to another variant during the product read goes back to the clicks", async () => {
		let done = false;
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (!done && reads().length > 0) {
				done = true;
				fake.leave("/products/item-a?variant=5");
			}
			return connect(...args);
		};
		const { link } = await run({ item: PRODUCT, find: undefined });
		expect(link).toBe("not-reached");
		expect(opened()).toHaveLength(0);
	});
});

describe("the way back to the clicks", () => {
	test.each<[string, Partial<ShopState>]>([
		["two available variants", { variants: [{ id: 1, available: true }, { id: 2, available: true }] }],
		["a missing product file", { productStatus: 404 }],
		["a list that was cut and an API with errors", { productNote: "x".repeat(9000), api: "errors" }],
		["a list that was cut and a wrong id form", { productNote: "x".repeat(9000), api: "wrong-id" }],
		["a list that was cut and no product in the API", { productNote: "x".repeat(9000), api: "missing" }],
		["a list that was cut and more than 20 variants", { productNote: "x".repeat(9000), api: "more" }],
		["a named variant that is sold out", { linkVariant: 1, variants: [{ id: 1, available: false }, { id: 2, available: true }] }],
		["an item address with no product name", { productLinks: false }],
	])("%s", async (_, state) => {
		arm(state);
		const { result, link } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(link).toBe("not-reached");
		expect(opened()).toHaveLength(0);
		expect(clicked("#add-to-cart")).toBe(1);
		expect(log.some((line) => line.startsWith("snipe: the checkout link is not used: "))).toBe(true);
	});

	test("a refused values approval is asked once and the clicks run", async () => {
		arm({ releaseAt: START + AT });
		fake.failNext("fetch", NOT_ALLOWED);
		const { result } = await run(timed);
		expect(result.status).toBe("at-review");
		expect(fake.verbs().filter((verb) => verb === "fetch")).toHaveLength(1);
	});
});

describe("a product file that is cut", () => {
	const long = { productNote: "x".repeat(130_000) };
	const api = () => fake.requests().filter((entry) => entry.verb === "fetch" && entry.request.method === "POST");

	test("the shop API gives the variant with one fixed query", async () => {
		arm(long);
		const { link } = await run();
		expect(link).toBe("done");
		expect(opened().map((entry) => entry.request.url)).toEqual([LINK]);
		expect(api()).toHaveLength(1);
		const [request] = api().map((entry) => entry.request);
		expect(request).toMatchObject({ url: "/api/2026-10/graphql.json", contentType: "application/json", values: true });
		expect(request?.auth).toBeUndefined();
		expect(JSON.parse(request?.body as string)).toEqual({ query: expect.stringContaining("product(handle: $handle)"), variables: { handle: "item-a" } });
		expect(log).toContain("snipe: the variant comes from the shop API");
		expect(log.join(" ")).not.toContain("1004522");
	});

	test("the wait for stock reads only the API, at the same pace", async () => {
		arm({ ...long, releaseAt: START + AT, variantsAt: START + AT + 12_000 });
		expect((await run(timed)).link).toBe("done");
		expect(fake.state.fileReads).toBe(1);
		const times = api().map((entry) => entry.at);
		expect(times.length).toBeGreaterThan(2);
		for (const [index, time] of times.slice(1).entries()) expect(time - (times[index] as number)).toBeGreaterThanOrEqual(4000);
	});

	test("the preparation on a product page finds the source, so the time needs one API read only", async () => {
		arm(long);
		expect((await run({ item: PRODUCT, find: undefined, ...timed })).link).toBe("done");
		const late = fake.requests().filter((entry) => entry.verb === "fetch" && entry.at >= AT);
		expect(late.map((entry) => entry.request.method)).toEqual(["POST"]);
		expect(fake.state.fileReads).toBe(1);
	});

	test("a product that the preparation could not read is read again at the time", async () => {
		arm({ ...long, api: "missing" });
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (clock.elapsed() >= AT) fake.state.api = "ok";
			return connect(...args);
		};
		expect((await run({ item: PRODUCT, find: undefined, ...timed })).link).toBe("done");
	});

	test("an untimed run on a product page reads the product once", async () => {
		expect((await run({ item: PRODUCT, find: undefined })).link).toBe("done");
		expect(fake.state.fileReads).toBe(1);
	});

	test("the preparation on a list page reads no product", async () => {
		arm({ ...long, releaseAt: START + AT });
		await run(timed);
		expect(reads().filter((entry) => entry.at < AT)).toEqual([]);
	});

	test.each(["limited", "refused", "throttled"] as const)("an API that answers %s stops the run", async (answer) => {
		arm({ ...long, api: answer });
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(fake.state.cart).toBe(0);
	});

	test("a named variant in a list of more than 20 is used", async () => {
		arm({ ...long, api: "more", linkVariant: 1004522 });
		expect((await run()).link).toBe("done");
	});
});

test("a file with status 430 stops the run", async () => {
	arm({ productStatus: 430 });
	expect((await run()).result).toMatchObject({ status: "stopped", reason: "challenge" });
});

test("a named variant that is available is used when others are available too", async () => {
	arm({ linkVariant: 2, variants: [{ id: 1, available: true }, { id: 2, available: true }, { id: 3, available: true }] });
	expect((await run()).link).toBe("done");
	expect(opened().map((entry) => entry.request.url)).toEqual([`${FAKE_ORIGIN}/cart/2:1?payment=shop_pay`]);
});

describe("the stops", () => {
	test("a 429 on the approval request stops the run before the time", async () => {
		arm({ headStatus: 429 });
		const { result } = await run({ item: PRODUCT, find: undefined, ...timed });
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(clock.elapsed()).toBeLessThan(AT);
	});

	test("a page that changes during the product read is checked again before the link", async () => {
		fake.failNext("fetch", "The page changed; nothing was read. Retry.", 2);
		await run();
		const all = fake.requests();
		const read = all.findLastIndex((entry) => entry.verb === "fetch");
		const link = all.findIndex((entry) => String(entry.request.url).includes("/cart/"));
		expect(all.slice(read, link).filter((entry) => entry.verb === "count").map((entry) => entry.request.target)).toContain("#security-code");
	});

	test.each([
		["item", "blocked", 0, {}],
		["item-captcha", "challenge", 0, {}],
		["item", "blocked", AT, timed],
		["item-captcha", "challenge", AT, timed],
	])("%s that comes on the same page during the product read stops the run as %s before the link, with a start at %d ms", async (promptOn, reason, start, extra) => {
		const lastReads = () => reads().filter((entry) => entry.at >= start);
		arm({ selfUpdating: true });
		const connect = fake.deps.connect;
		fake.deps.connect = async (...args) => {
			if (lastReads().length > 0) fake.state.promptOn = promptOn;
			return connect(...args);
		};
		const { result, link } = await run({ item: PRODUCT, ...extra });
		expect(lastReads()).toHaveLength(1);
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(link).toBe("not-reached");
		expect(opened()).toHaveLength(0);
		expect(fake.state.cart).toBe(0);
	});

	test("a 429 stops the run with no cart action", async () => {
		arm({ productStatus: 429 });
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(clicked("#add-to-cart")).toBe(0);
	});

	test("a Stop click during the product read ends the run", async () => {
		fake.failNext("fetch", STOPPED_TEXT, 1);
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(clicked("#add-to-cart")).toBe(0);
	});

	test("a stopIf element on the product page stops before the link", async () => {
		arm({ promptOn: "item" });
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "blocked" });
		expect(opened()).toHaveLength(0);
	});
});

describe("parseStorefront", () => {
	const text = (body: unknown) =>
		[
			"### Fetch",
			...formatNetwork(
				[{ at: 1, via: "fetch", method: "POST", url: "http://127.0.0.1:4173/api/2026-10/graphql.json", status: 200, requestHeaders: [], responseHeaders: [], request: { type: "application/json", size: 9, text: storefrontBody("item-a") }, response: { type: "application/json", size: 9, text: JSON.stringify(body) } } as never],
				{ values: true, value: (value) => redactText(redactSecrets(value)) },
			).slice(1, -1),
		].join("\n");
	const list = (ids: unknown[], more = false) => ({ data: { product: { variants: { nodes: ids.map((id) => ({ id, availableForSale: true })), pageInfo: { hasNextPage: more } } } } });

	test("reads the ids through the real format and masks", () => {
		expect(parseStorefront(text(list(["gid://shopify/ProductVariant/12345678901234"])), [])).toEqual({ kind: "variant", id: 12_345_678_901_234 });
	});

	test.each(["gid://shopify/Product/1", "gid://shopify/ProductVariant/1?x=2", "1", "gid://shopify/ProductVariant/", "gid://other/ProductVariant/1", "gid://shopify/ProductVariant/99999999999999999999"])("refuses the id %s", (id) => {
		expect(parseStorefront(text(list([id])), []).kind).toBe("unreadable");
	});

	test.each([[["gid://shopify/ProductVariant/1"]], [1], [null], [{ id: "gid://shopify/ProductVariant/1" }]])("refuses the id %j, which is not a string", (id) => {
		expect(parseStorefront(text(list([id])), []).kind).toBe("unreadable");
	});

	test("refuses two named variants that differ", () => {
		expect(parseStorefront(text(list(["gid://shopify/ProductVariant/1", "gid://shopify/ProductVariant/2"])), ["https://shop.example.test/products/a?variant=1", "https://shop.example.test/products/a?variant=2"]).kind).toBe("unusable");
	});
});

describe("parseProduct", () => {
	const reply = (body: string, extra: Record<string, unknown> = {}) =>
		[
			"### Page",
			"- Page URL: http://127.0.0.1:4173/products/item-a",
			"### Fetch",
			...formatNetwork(
				[{ at: 1, via: "fetch", method: "GET", url: "http://127.0.0.1:4173/products/item-a.js", status: 200, requestHeaders: [], responseHeaders: [], response: { type: "application/json", size: body.length, text: body }, ...extra } as never],
				{ values: true, value: (text) => text },
			).slice(1, -1),
		].join("\n");
	const variants = '"variants":[{"id":12345678901234,"title":"a ] \\" b","available":true,"options":["x"]},{"id":2,"available":false}]';

	test("reads the real reply format, whole or cut after the variant list", () => {
		expect(parseProduct(reply(`{"id":7,${variants}}`))).toEqual({ kind: "variant", id: 12_345_678_901_234 });
		expect(parseProduct(reply(`{"id":7,"description":"<p>\\"variants\\":[1]</p>",${variants},"images":["htt`))).toEqual({ kind: "variant", id: 12_345_678_901_234 });
	});

	test("refuses a cut list, a bad list and a redirect", () => {
		expect(parseProduct(reply(`{"id":7,${variants.slice(0, -5)}`)).kind).toBe("unreadable");
		expect(parseProduct(reply('{"variants":[{"id":"9","available":true}]}')).kind).toBe("unreadable");
		expect(parseProduct(reply('{"variants":[]}')).kind).toBe("unreadable");
		expect(parseProduct(reply(`<html><script>{${variants}}</script>`)).kind).toBe("unreadable");
		expect(parseProduct(reply(`{"id":7,"related":[{"id":8,${variants}}],"images":["htt`)).kind).toBe("unreadable");
		expect(parseProduct(reply("", { status: 0 })).kind).toBe("unusable");
		expect(parseProduct("nothing").kind).toBe("unusable");
	});

	test("reads the product name only from a product address", () => {
		expect(productHandle("https://shop.example.test/collections/all/products/item-a?variant=1")).toBe("item-a");
		expect(productHandle("https://shop.example.test/products/")).toBeUndefined();
		expect(productHandle("https://shop.example.test/products/a%E0%A4")).toBeUndefined();
		expect(productHandle("https://shop.example.test/pages/item-a")).toBeUndefined();
	});
});

test("the direct path sends fewer requests than the clicks", async () => {
	const sent = async (direct: boolean, offSiteOn: string) => {
		clock = fakeClock();
		arm({ releaseAt: START + AT, offSiteOn });
		saveRecipe(home.paths, recipe((value) => void (direct || delete value.direct)));
		await run(timed);
		const all = fake.requests();
		const from = all.findIndex((entry) => entry.verb === "click" && String(entry.request.target).includes("getByRole"));
		const to = all.findIndex((entry) => (direct ? entry.verb === "open" && String(entry.request.url).includes("/cart/") : entry.request.target === "#checkout" && entry.verb === "click"));
		return { requests: to - from + 1, ms: (all[to]?.at ?? 0) - (all[from]?.at ?? 0) };
	};
	const clicks = await sent(false, "checkout");
	const link = await sent(true, "cart-link");
	console.log("from the find click to the checkout request", { clicks, link });
	expect(link.requests).toBeLessThan(clicks.requests);
});
