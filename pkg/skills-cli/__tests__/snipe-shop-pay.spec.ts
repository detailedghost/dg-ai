import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DgCliError, PW_EXT_MAX_TARGET_BYTES, PW_EXT_RELAY } from "@dg/common";
import { runSnipe } from "../src/snipe";
import { LINK_CHECKS, type LinkFacts, ORDER_CHECKS, type OrderFacts, faultOf } from "../src/snipe/checks";
import { DIRECT_VERBS, createDriver } from "../src/snipe/driver";
import { type AnyRecipe, type DirectRecipe, fitsText, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { readState, saveOrder, saveRecipe, updateState } from "../src/snipe/store";
import { BLOCKED_TEXT, DENIED_TEXT, DIRECT_ITEM, FAKE_ORIGIN, type FakeClock, type FakeExt, PAY_ORIGIN, PAY_PAGE, type TempHome, checkDirect, directRecipe, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const AT = "2027-01-15T12:10:00Z";
const DROP = Date.parse(AT);
const LOST = "pw --ext failed in the browser: Frame with ID 0 was removed.";
const MOVED = "The page changed while the site question was open; nothing ran. Retry.";
const OPEN_CHECKOUT = " dg does not know if the order is placed. The checkout can be open in your browser and can be paid: check your orders, the item and the total first.";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let texts: string[];
let logs: string[];
let jitter: number;

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState(state), { clock });
}

async function use(recipe: AnyRecipe, proven = true): Promise<void> {
	saveRecipe(home.paths, recipe);
	await updateState(home.paths, (state) => {
		state.proofs = proven ? { "fake-shop": { hash: recipeHash(recipe), provenAt: "2027-01-15T11:00:00Z", run: "r" } } : {};
	});
}

beforeEach(async () => {
	home = tempHome();
	clock = fakeClock();
	texts = [];
	logs = [];
	jitter = 0.5;
	arm();
	await use(directRecipe());
});

afterEach(() => {
	try {
		checkDirect(fake);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

type Hook = (verb: string, target: string | undefined) => void;

async function run(extra: Record<string, unknown> = {}, before: Hook = () => {}, after: Hook = () => {}) {
	const out: string[] = [];
	const code = await runSnipe("run", ["fake-shop"], { ext: true, item: DIRECT_ITEM, maxTotal: "500", ...extra }, {
		env: home.env,
		paths: home.paths,
		write: (text) => void out.push(text),
		log: (line) => void logs.push(line),
		now: clock.now,
		sleep: clock.sleep,
		random: () => jitter,
		assertExtension: () => {},
		ext: {
			...fake.deps,
			connect: async (...args) => {
				const client = await fake.deps.connect(...args);
				return {
					...client,
					request: async (frame, ...rest) => {
						const { verb, target, url, tabId } = (frame as unknown as { request: { verb: string; target?: string; url?: string; tabId?: number } }).request;
						fake.show(tabId);
						before(verb, target ?? url);
						const reply = await client.request(frame, ...rest);
						after(verb, target ?? url);
						return reply;
					},
				};
			},
		},
		notice: async ({ body }) => {
			texts.push(body);
			return "sent";
		},
	});
	return { code, result: JSON.parse(out.join("")) as Record<string, any> };
}

const setTotal = (text: string) => fake.redraw("#pay-total", text);
const TEST_DRIVE = { stopAtReview: true, maxTotal: undefined };
const linkOpens = () => fake.requests().filter(({ request }) => String(request.url).includes("/cart/"));
const states = () => readState(home.paths).orders.map(({ state }) => state);

async function refusal(extra: Record<string, unknown>): Promise<string> {
	try {
		await run(extra);
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		expect(fake.requests()).toEqual([]);
		return (error as Error).message;
	}
	throw new Error("the command did not fail");
}

describe("a run to the Shop Pay review", () => {
	test("opens the link of the named variant once and stops for the person", async () => {
		const { code, result } = await run();
		expect(code).toBe(0);
		expect(result).toMatchObject({ status: "at-review", reason: "pay-by-hand", total: "123.45", maxTotal: "500", checkout: { item: "Item A Extra-Large", quantity: 1, variant: "1004522" } });
		expect(linkOpens().map(({ request }) => request.url)).toEqual([`${FAKE_ORIGIN}/cart/1004522:1?payment=shop_pay`]);
		expect(fake.url()).toBe(PAY_PAGE);
		const message = "snipe fake-shop: the order is NOT placed. Total 123.45. Check the item and the total on the page in your browser, then click Pay yourself.";
		expect(result.message).toBe(message);
		expect(texts).toEqual([message]);
		expect(logs.at(-1)).toBe(message);
		expect(states()).toEqual(["handed-off"]);
	});

	test("the record is saved before the link opens", async () => {
		let saved: string[] = [];
		await run({}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && (saved = states())));
		expect(saved).toEqual(["handed-off"]);
	});

	test("the largest recipe keeps half of the requests that the browser relay takes free for other agents", async () => {
		const recipe = directRecipe({ stopIf: [1, 2, 3, 4].map((part) => ({ name: `stop ${part}`, target: `#stop-${part}` })) });
		recipe.review.ready.push(...[1, 2, 3, 4].map((part) => ({ name: `card ${part}`, target: "#pay-card" })));
		await use(recipe);
		let [open, most] = [0, 0];
		const { result } = await run({}, () => void (most = Math.max(most, ++open)), () => void (open -= 1));
		expect(result.reason).toBe("pay-by-hand");
		expect(most).toBeLessThanOrEqual(PW_EXT_RELAY.caps.pending / 2);
	});

	test("each request names the tab of the run when another tab is selected", async () => {
		const { result } = await run({}, (verb) => void (verb === "current" && fake.otherTab()));
		expect(result.reason).toBe("pay-by-hand");
	});

	test("another part of the address after ? than the variant is left out, because the browser can mask it", async () => {
		const { result } = await run({ item: `${DIRECT_ITEM}&_session=example-1&key=example-2` });
		expect(result.reason).toBe("pay-by-hand");
		const pages = fake.requests().map(({ request }) => String(request.url)).filter((url) => url.includes("/products/") && !url.includes(".js?"));
		expect([...new Set(pages)]).toEqual([DIRECT_ITEM]);
	});

	test("--stop-at-review proves the recipe, also with no pay button on the page", async () => {
		await use(directRecipe(), false);
		arm({ pay: { button: false } });
		const { result } = await run(TEST_DRIVE);
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review", total: "123.45" });
		expect(result.message).toBe(`snipe fake-shop: at-review (stop-at-review). Total 123.45.${OPEN_CHECKOUT} dg saved no order record.`);
		expect(readState(home.paths).proofs["fake-shop"]?.hash).toBe(recipeHash(directRecipe()));
		expect(states()).toEqual([]);
	});

	test.each([["123.44", "over-max-total"], ["123.45", "stop-at-review"]])("a test drive with --max-total %s ends as %s, proves the recipe and saves no record", async (maxTotal, reason) => {
		await use(directRecipe(), false);
		const { result } = await run({ stopAtReview: true, maxTotal });
		expect(result).toMatchObject({ mode: "stop-at-review", status: "at-review", reason, total: "123.45", maxTotal });
		expect(readState(home.paths).proofs["fake-shop"]?.hash).toBe(recipeHash(directRecipe()));
		expect(states()).toEqual([]);
	});

	test("a run with no --max-total stops on the review", async () => {
		const { result } = await run({ maxTotal: undefined });
		expect(result).toMatchObject({ status: "at-review", reason: "no-max-total" });
		expect(result.message).toContain(`${OPEN_CHECKOUT} dg saved no order record.`);
		expect(states()).toEqual([]);
	});

	test("a long name of a check does not cut the warning about the open checkout", async () => {
		const name = "n".repeat(400);
		const { ready } = directRecipe().review;
		await use(directRecipe({}, { ready: [...ready, { name, target: "#not-there" }] }));
		const { result } = await run();
		expect(result).toMatchObject({ reason: "checkout-not-ready", step: name });
		expect(result.message).toContain(OPEN_CHECKOUT);
	});

	test("--dry-run opens no link", async () => {
		expect((await run({ dryRun: true })).result).toMatchObject({ status: "dry-run-passed", reason: null, checkout: null, message: "snipe fake-shop: dry-run-passed. The order is NOT placed." });
		expect(linkOpens()).toEqual([]);
		expect(texts).toEqual([]);
	});
});

describe("no path to a pay button", () => {
	test("the driver of a direct run refuses each verb that can act on an element", async () => {
		const driver = createDriver({ ext: fake.deps, sleep: clock.sleep, verbs: DIRECT_VERBS });
		for (const verb of ["click", "fill", "check", "press", "type", "eval", "unmask", "reload", "open"]) await expect(driver.send(verb as "new", ["#pay-now"])).rejects.toThrow(`does not send ${verb}`);
		expect(fake.requests()).toEqual([]);
	});

	test("the code of a direct run has no buy click and gets only that driver", async () => {
		const source = (name: string) => Bun.file(new URL(`../src/snipe/${name}.ts`, import.meta.url)).text();
		for (const name of ["shop-pay", "checks", "direct", "identity"]) expect([name, /"(click|fill|press|type|eval)"|sendBuyClick|from "\.\/buy"/.test(await source(name))]).toEqual([name, false]);
		expect(await source("index")).toContain("runShopPay(recipe, { ...request, variant }, { ...shared, driver: createDriver({ ...driverDeps, verbs: DIRECT_VERBS, shop: item.origin }) })");
	});

	test("the recipe cannot name a pay button", () => {
		expect(() => parseRecipe(directRecipe({}, { buy: "#pay-now" } as never))).toThrow("recipe.review.buy is not a recipe key");
	});
});

describe("the Shop Pay page", () => {
	test.each<[string, ShopState["pay"], string, string | null]>([
		["a total over the limit", { total: "$999.00" }, "over-max-total", null],
		["no readable total", { total: "soon" }, "total-unreadable", null],
		["another quantity", { quantity: 3 }, "quantity-not-one", "quantity"],
		["another item", { lines: ["Item B Extra-Large"] }, "item-not-confirmed", "item"],
		["another size", { lines: ["Item A Small"] }, "item-not-confirmed", "item"],
		["the item with more text", { lines: ["Item A Extra-Large Plus"] }, "item-not-confirmed", "item"],
		["two lines", { lines: ["Item A Extra-Large", "Item A Lid"] }, "item-not-confirmed", "item"],
		["no saved card", { card: false }, "checkout-not-ready", "card"],
		["a code field", { extra: '<input autocomplete="one-time-code">' }, "checkout-not-ready", "sign-in or code"],
		["a code field with more autocomplete words", { extra: '<input autocomplete="section-pay One-Time-Code" name="verification">' }, "checkout-not-ready", "sign-in or code"],
		["two addresses", { extra: '<p id="pay-address">Other address</p>' }, "checkout-not-ready", "address"],
	])("with %s stops with its own reason", async (_, pay, reason, step) => {
		arm({ pay });
		const { result } = await run();
		expect(result).toMatchObject({ status: "at-review", reason, step });
		expect(result.total).toBe(reason === "over-max-total" ? "999.00" : null);
		expect(result.message).toBe(`snipe fake-shop: at-review (${reason}).${reason === "over-max-total" ? " Total 999.00." : ""}${OPEN_CHECKOUT}${step === null ? "" : ` Check: ${step}.`}`);
	});

	test.each<[string, ShopState["pay"], string]>([
		["a stopIf target", { extra: '<div id="security-code"></div>' }, "blocked"],
		["a bot check", { extra: '<div class="g-recaptcha"></div>' }, "challenge"],
	])("with %s stops the run", async (_, pay, reason) => {
		arm({ pay });
		const { code, result } = await run();
		expect(code).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason, checkout: null });
		expect(texts).toEqual([`snipe fake-shop: stopped (${reason}).${OPEN_CHECKOUT}`]);
	});

	test("the text of a line that is not the item does not go into the result", async () => {
		arm({ pay: { lines: ["Example Person, 1 Example Street"] } });
		const { result } = await run();
		expect(result).toMatchObject({ reason: "item-not-confirmed", checkout: { item: null, quantity: 1 } });
		expect(JSON.stringify([result, logs, texts])).not.toContain("Example Street");
	});

	test.each([
		[`${PAY_PAGE}/thank-you`, { status: "stopped", reason: "already-ordered" }],
		[`${PAY_ORIGIN}/orders`, { status: "at-review", reason: "page-changed" }],
	])("a tab that goes to %s during the last read is not called an order that is not placed", async (address, end) => {
		let reads = 0;
		expect((await run({}, () => {}, (verb) => void (verb !== "tabs" && reads++))).result.reason).toBe("pay-by-hand");
		arm();
		let left = reads;
		const { result } = await run({ allowRepeat: true }, () => {}, (verb) => {
			if (verb === "tabs" || --left !== 0) return;
			fake.movePath(address);
			fake.add('<p id="confirmation"></p>');
		});
		expect(left).toBeLessThanOrEqual(0);
		expect(result).toMatchObject(end);
		expect(result.message).not.toContain("NOT placed");
	});

	test.each([DIRECT_ITEM, `${PAY_ORIGIN}/`, `${FAKE_ORIGIN}/cart/1004522:1?payment=shop_pay`])("a PHI site at %s stops the run before any read of its page", async (page) => {
		let flagged = false;
		const read: string[] = [];
		const { result } = await run({}, (verb) => void (flagged && read.push(verb)), (verb, url) => {
			if (verb !== "new" || url !== page) return;
			flagged = true;
			fake.phi();
		});
		expect(result).toMatchObject({ status: "stopped", reason: "phi-site" });
		expect(new Set(read)).toEqual(new Set(["tabs", "selection"]));
	});

	test.each<[string, Record<string, unknown>, () => boolean]>([
		["in the wait", { at: AT }, () => texts.length === 1],
		["between two reads of the product", { at: AT }, () => clock.now().getTime() >= DROP + 2_000],
		["between two reads of the order", {}, () => fake.url() === PAY_PAGE && fake.verbs().filter((verb) => verb === "selection").length > 6],
	])("a site that becomes a PHI site %s is not read again", async (_, extra, due) => {
		if ("at" in extra) arm({ variantsAt: DROP + 200_000 });
		let flagged = false;
		let after: string[] = [];
		const { result } = await run(extra, (verb) => {
			if (!flagged && verb === "selection" && due()) {
				flagged = true;
				fake.phi();
			}
			if (flagged) after.push(verb);
		});
		expect(flagged).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "phi-site" });
		expect(new Set(after)).toEqual(new Set(["selection"]));
	});

	test("a page that shows a confirmation is not called an order that is not placed", async () => {
		arm({ pay: { extra: '<p id="confirmation"></p>' } });
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(texts).toEqual(["snipe fake-shop: stopped (already-ordered). The page shows a confirmation, and dg did not click Pay. Check your orders in the shop."]);
	});

	test("a page that has only a confirmation and moves on is not called an order that is not placed", async () => {
		let draws = 0;
		const { result } = await run({}, (verb, target) => {
			if (fake.url() !== PAY_PAGE || verb !== "count") return;
			draws += 1;
			if (draws === 1) {
				for (const part of ["#pay-card", "#pay-address"]) fake.swap(part, "");
				fake.add('<p id="confirmation"></p>');
			}
			if (target === "#pay-card" && draws > 20) fake.leave(`${PAY_ORIGIN}/`);
		});
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test.each(['<div id="security-code"></div>', '<div class="g-recaptcha"></div>'])("a confirmation counts more than %s on the same page", async (extra) => {
		arm({ pay: { extra: `<p id="confirmation"></p>${extra}` } });
		expect((await run()).result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		arm({ checkoutTo: "/done/thank-you" });
		const { result } = await run({ allowRepeat: true }, () => void (fake.url().endsWith("/done/thank-you") && fake.add(extra)));
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test("reads that a page change interrupts give no order and no proof", async () => {
		await use(directRecipe(), false);
		let failed = false;
		const { result } = await run(TEST_DRIVE, (verb, target) => {
			if (verb !== "count" || target !== "#pay-total" || fake.url() !== PAY_PAGE) return;
			failed = !failed;
			if (failed) fake.failNext("count", MOVED);
		});
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed", total: null });
		expect(readState(home.paths).proofs["fake-shop"]).toBeUndefined();
	});

	test("a total that is equal to the limit is under it", async () => {
		expect((await run({ maxTotal: "123.45" })).result.reason).toBe("pay-by-hand");
	});

	test("a total that grows while the page adds shipping is compared after it stays the same", async () => {
		let reads = 0;
		const { result } = await run({ maxTotal: "130" }, () => {}, (verb, target) => void (verb === "count" && target === "#confirmation" && ++reads === 1 && setTotal("$140.00")));
		expect(result).toMatchObject({ reason: "over-max-total", total: "140.00" });
	});

	test("a page that never stays the same gives no total", async () => {
		await use(directRecipe(), false);
		let reads = 0;
		const { result } = await run(TEST_DRIVE, (verb, target) => void (verb === "count" && target === "#confirmation" && setTotal(`$${++reads}.00`)));
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed", total: null });
		expect(readState(home.paths).proofs["fake-shop"]).toBeUndefined();
	});

	test.each(["#pay-total", '.pay-qty[data-count="1"]', ".pay-line", "#pay-card"])("a text of %s that comes after its element is waited for", async (part) => {
		let [text, reads] = ["", 0];
		const { result } = await run({}, (verb, target) => {
			if (verb !== "count" || target !== part || fake.url() !== PAY_PAGE) return;
			reads += 1;
			if (reads === 1) {
				text = fake.text(part);
				fake.redraw(part, "Calculating…");
			}
			if (reads === 5) fake.redraw(part, text);
		});
		expect(reads).toBeGreaterThan(5);
		expect(result).toMatchObject({ reason: "pay-by-hand", total: "123.45" });
	});

	test("a page that draws its card late is read after it", async () => {
		arm({ pay: { card: false } });
		let reads = 0;
		const { result } = await run({}, (verb, target) => {
			if (verb !== "count" || target !== "#pay-card" || ++reads !== 5) return;
			fake.add('<p id="pay-card">Saved card</p>');
		});
		expect(result.reason).toBe("pay-by-hand");
	});

	test.each([PAY_PAGE.replace("example1", "example2"), `${PAY_ORIGIN}/`, "https://other.example.test/", `${FAKE_ORIGIN}/products/item-a`])("a tab that goes to %s during the check ends as page-changed", async (address) => {
		let left = false;
		const { result } = await run({}, (verb, target) => {
			if (left || verb !== "count" || target !== "#confirmation") return;
			left = true;
			fake.leave(address);
		});
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed", total: null });
	});

	test("a payment that the person makes during the check is not called an order that is not placed", async () => {
		let paid = false;
		const { result } = await run({}, (verb, target) => {
			if (paid || verb !== "count" || target !== "#pay-total") return;
			paid = true;
			fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example1/thank-you`);
		});
		expect(paid).toBe(true);
		expect(result.status).toBe("at-review");
		expect(texts[0]).toContain(OPEN_CHECKOUT);
		expect(texts[0]).not.toContain("NOT placed");
		expect(states()).toEqual(["handed-off"]);
	});

	test.each([
		["another page", 2, () => fake.leave(`${PAY_PAGE}/thank-you`)],
		["another page", 3, () => fake.leave(`${PAY_PAGE}/thank-you`)],
		["the same page", 3, () => fake.add('<p id="confirmation"></p>')],
	] as const)("a confirmation on %s of the checkout after total read %d is seen before the message", async (_, wanted, pay) => {
		let reads = 0;
		const { result } = await run({}, () => {}, (verb, target) => void (verb === "count" && target === "#pay-total" && ++reads === wanted && pay()));
		expect(reads).toBeGreaterThanOrEqual(wanted);
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test.each(['<input type="password">', '<input autocomplete="one-time-code">'])("%s that shows after two equal reads gives no order and no proof", async (field) => {
		await use(directRecipe(), false);
		let confirmations = 0;
		const { result } = await run(TEST_DRIVE, (verb, target) => void (verb === "count" && target === "#confirmation" && fake.url() === PAY_PAGE && ++confirmations === 4 && fake.add(field)));
		expect(confirmations).toBeGreaterThan(4);
		expect(result).toMatchObject({ status: "at-review", reason: "checkout-not-ready", step: "sign-in or code", total: null });
		expect(readState(home.paths).proofs["fake-shop"]).toBeUndefined();
	});

	test("a page change after two equal reads needs two new ones", async () => {
		let [confirmations, totals] = [0, 0];
		const { result } = await run({}, (verb, target) => {
			if (verb !== "count") return;
			if (target === "#pay-total") totals += 1;
			if (target === "#confirmation" && ++confirmations === 4) fake.failNext("count", MOVED);
		});
		expect(result.reason).toBe("pay-by-hand");
		expect(totals).toBe(5);
	});

	test("two reads that show the same order at two addresses are not the same order", async () => {
		let reads = 0;
		await run({}, (verb, target) => {
			if (verb === "count" && target === "#confirmation" && ++reads === 3) fake.movePath(`${PAY_PAGE}/review`);
		});
		expect(reads).toBeGreaterThan(4);
	});

	test("a page of another checkout that only the reads see gives no order and no proof", async () => {
		await use(directRecipe(), false);
		const other = PAY_PAGE.replace("example1", "example2");
		let reading = false;
		const { result } = await run(TEST_DRIVE, (verb, target) => {
			if (verb === "count" && target === "#confirmation") reading = true;
			if (reading) fake.movePath(verb === "tabs" ? PAY_PAGE : other);
		});
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed", total: null });
		expect(readState(home.paths).proofs["fake-shop"]).toBeUndefined();
	});

	test.each([["#pay-card", "count"], ["#pay-total", "count"], ["#confirmation", "count"], [undefined, "current"]])("one read of %p from another checkout ends the run, also when the page comes back", async (wanted, wantedVerb) => {
		await use(directRecipe(), false);
		let away = 0;
		const { result } = await run(TEST_DRIVE, (verb, target) => {
			if (away === 0 && verb === wantedVerb && target === wanted && fake.url() === PAY_PAGE) {
				away = 1;
				fake.movePath(PAY_PAGE.replace("example1", "example2"));
			}
		}, () => {
			if (away !== 1) return;
			away = 2;
			fake.movePath(PAY_PAGE);
		});
		expect(away).toBe(2);
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed", total: null });
		expect(readState(home.paths).proofs["fake-shop"]).toBeUndefined();
	});

	test("one look at the tab that shows another checkout ends the run", async () => {
		let [reading, away] = [false, 0];
		const { result } = await run({}, (verb, target) => {
			if (verb === "count" && target === "#confirmation") reading = true;
			if (reading && away === 0 && verb === "tabs") {
				away = 1;
				fake.movePath(PAY_PAGE.replace("example1", "example2"));
			}
		}, () => {
			if (away !== 1) return;
			away = 2;
			fake.movePath(PAY_PAGE);
		});
		expect(away).toBe(2);
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed" });
	});

	test.each([3, 11, 0])("a quantity target that also matches a quantity of %d stops the run", async (quantity) => {
		await use(directRecipe({}, { quantity: ".pay-qty" }));
		arm({ pay: { quantity } });
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "quantity-not-one", checkout: { quantity: null } });
	});

	test.each<[string, boolean]>([
		["1", true],
		["Quantity: 1", true],
		["Qty. 1", true],
		["QTY 1", true],
		["x1", true],
		["× 1", true],
		["1 ×", true],
		["1 item", true],
		["-1", false],
		["Quantity: -1", false],
		["1½", false],
		["½ 1", false],
		["1 dozen", false],
		["1 pair", false],
		["Pack of 1", false],
		["Size 1", false],
		["Limit 1", false],
		["Remaining: 1", false],
		["1.", false],
		["#1", false],
		["11", false],
		["1 1", false],
	])("the quantity text %p counts as one: %p", async (text, one) => {
		const { result } = await run({}, (verb, target) => void (verb === "count" && target === "#confirmation" && fake.redraw(".pay-qty", text)));
		expect(result).toMatchObject(one ? { reason: "pay-by-hand", checkout: { quantity: 1 } } : { reason: "quantity-not-one", checkout: { quantity: null } });
	});

	test.each<["item" | "quantity" | "total", string, string]>([
		["item", '<p class="own" aria-label="Item A Extra-Large">Item B</p>', "item-not-confirmed"],
		["quantity", '<span class="own" aria-label="Quantity: 1">2</span>', "quantity-not-one"],
		["quantity", '<span class="own" title="1">2</span>', "quantity-not-one"],
		["quantity", '<i id="one">1</i><span class="own" aria-labelledby="one">1</span>', "quantity-not-one"],
		["quantity", '<label>1 <span class="own"></span></label>', "quantity-not-one"],
		["total", '<label for="sum">$123.45</label><p id="sum" class="own">$999.00</p>', "total-unreadable"],
		["total", '<label for=" sum ">$123.45</label><p id=" sum " class="own">$999.00</p>', "total-unreadable"],
		["total", '<label for="a  b">$123.45</label><p id="a  b" class="own">$999.00</p>', "total-unreadable"],
		["total", '<label for="sum">$123.45</label><p type=">" id="sum" class="own">$999.00</p>', "total-unreadable"],
		["item", '<p class="own">Item A Extra-Large<b id="pass-size"> Kids</b></p>', "item-not-confirmed"],
		["quantity", '<span class="own">1<i name="token-count">0</i></span>', "quantity-not-one"],
		["quantity", '<span class="own">1<input type="text" value="0"></span>', "quantity-not-one"],
		["total", '<p class="own">$1<b><i id="pin">99</i></b></p>', "total-unreadable"],
	])("a text of the %s that dg cannot read as a whole stops the run: %s", async (part, extra, reason) => {
		const { item, total } = directRecipe().review;
		await use(directRecipe({}, part === "quantity" ? { quantity: ".own" } : part === "item" ? { item: { ...item, target: ".own" } } : { total: { ...total, target: ".own" } }));
		arm({ pay: { extra } });
		expect((await run()).result).toMatchObject({ status: "at-review", reason });
	});

	test("an id that dg cannot read stops the run only on a page with a label for a field", async () => {
		const hidden = '<p id="a1b2c3d4e5f6a7b8c9" class="sum">$123.45</p>';
		await use(directRecipe({}, { total: { target: ".sum", currency: "$", decimal: "." } }));
		arm({ pay: { extra: hidden } });
		expect((await run()).result.reason).toBe("pay-by-hand");
		arm({ pay: { extra: `${hidden}<label for="other">Other</label>` } });
		expect((await run({ allowRepeat: true })).result.reason).toBe("total-unreadable");
	});

	test("a quantity text that is cut stops the run", async () => {
		await use(directRecipe({}, { quantity: ".cut" }));
		arm({ pay: { extra: `<p class="cut">${"x".repeat(79)}10</p>` } });
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "quantity-not-one" });
	});

	test("a Stop click of the person ends the run", async () => {
		const { result } = await run({}, (verb, target) => void (verb === "count" && target === "#confirmation" && fake.stop()));
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(states()).toEqual(["handed-off"]);
	});
});

test("the site question of Shop Pay comes before the checkout link", async () => {
	await use(directRecipe(), false);
	await run(TEST_DRIVE);
	const urls = fake.requests().map(({ request }) => String(request.url));
	expect(urls.indexOf(`${PAY_ORIGIN}/`)).toBeGreaterThan(0);
	expect(urls.indexOf(`${PAY_ORIGIN}/`)).toBeLessThan(urls.findIndex((url) => url.includes("/cart/")));
});

describe("the way to Shop Pay", () => {
	test.each<[string, Partial<ShopState>, string]>([
		["an item in the cart", { cart: 1 }, "cart-not-empty"],
		["a cart that cannot be read", { cartFile: 404 }, "cart-not-known"],
		["a rate limit", { cartFile: 429 }, "challenge"],
		["a rate limit of the product", { productStatus: 430 }, "challenge"],
		["a variant that the product does not have", { variants: [{ id: 8, available: true }] }, "variant-not-listed"],
		["a product file that does not answer", { productStatus: 503 }, "product-not-known"],
		["no stock", { variants: [{ id: 7, available: true }, { id: 1004522, available: false }] }, "not-available"],
		["a bot check on the item page", { captchaOn: "item" }, "challenge"],
		["an item page that goes to another site", { offSite: true }, "off-site"],
		["a stopIf target on the item page", { promptOn: "item" }, "blocked"],
	])("%s stops the run before the link", async (_, state, reason) => {
		arm(state);
		expect((await run()).result).toMatchObject({ status: "stopped", reason });
		expect(linkOpens()).toEqual([]);
	});

	test.each<[string, Partial<ShopState>]>([
		["an item in the cart", { cart: 1 }],
		["a variant that the product does not have", { variants: [{ id: 8, available: true }] }],
	])("%s stops the run before the start page of Shop Pay opens", async (_, state) => {
		arm(state);
		await run();
		expect(fake.requests().map(({ request }) => String(request.url))).not.toContain(`${PAY_ORIGIN}/`);
	});

	test("the cart, the product file and the link keep the language and country part of the item address", async () => {
		arm({ locale: "/en-us" });
		const { result } = await run({ item: DIRECT_ITEM.replace("/products/", "/en-us/products/") });
		expect(result.reason).toBe("pay-by-hand");
		expect(linkOpens().map(({ request }) => request.url)).toEqual([`${FAKE_ORIGIN}/en-us/cart/1004522:1?payment=shop_pay`]);
	});

	test("a fetch names the shop, so a page of another site that comes just before it gets no request", async () => {
		let left = false;
		const { result } = await run({}, (verb) => {
			if (left || verb !== "fetch") return;
			left = true;
			fake.leave("https://notes.example.test/");
		});
		expect(left).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
		const sent = fake.requests().filter(({ verb }) => verb === "fetch");
		expect(sent.length).toBeGreaterThan(0);
		expect(sent.every(({ request }) => String(request.url).startsWith(`${FAKE_ORIGIN}/`))).toBe(true);
	});

	test("a product file that is cut before the variant does not stop the link", async () => {
		arm({ productNote: "x".repeat(9000) });
		expect((await run()).result.reason).toBe("pay-by-hand");
	});

	test("a shop that keeps its own checkout page is left to the person", async () => {
		arm({ checkoutTo: "/checkouts/cn/example1" });
		const { result } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page", checkout: null });
		expect(texts[0]).toBe(`snipe fake-shop: at-review (payment-page).${OPEN_CHECKOUT}`);
	});

	test.each(["/checkouts/cn/example1/thank-you", "/done/thank-you"])("a confirmation on the page %s of the shop is not called an order that is not placed", async (checkoutTo) => {
		arm({ checkoutTo });
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
		expect(texts[0]).not.toContain("NOT placed");
	});

	test("a confirmation of the shop that moves on after a moment still counts", async () => {
		arm({ checkoutTo: "/done/thank-you" });
		let seen = 0;
		const { result } = await run({}, () => void (fake.url().endsWith("/done/thank-you") && ++seen === 12 && fake.leave(`${FAKE_ORIGIN}/cart`)));
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test("a confirmation text on the item page does not stop the way to Shop Pay", async () => {
		let left = false;
		const { result } = await run({}, () => {}, (verb, url) => {
			if (verb === "new" && url?.includes("/cart/")) {
				fake.leave(DIRECT_ITEM);
				fake.add('<p id="confirmation"></p>');
				left = true;
			} else if (left && verb === "current") fake.leave(PAY_PAGE);
		});
		expect(left).toBe(true);
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a sign-in page of Shop Pay in the redirect is not read", async () => {
		const login = `${PAY_ORIGIN}/login`;
		arm({ checkoutTo: "/checkouts/cn/example1" });
		const read: string[] = [];
		let [moved, looks] = [false, 0];
		const { result } = await run({}, (verb) => {
			if (moved && fake.url() === login) {
				if (verb !== "tabs") looks > 0 && read.push(verb);
				else if (++looks === 4) fake.leave(PAY_PAGE);
			}
			if (moved || verb !== "count" || !fake.url().endsWith("/checkouts/cn/example1")) return;
			moved = true;
			fake.failNext("count", MOVED);
			fake.movePath(login);
		});
		expect(moved).toBe(true);
		expect(read).toEqual([]);
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a Shop Pay address with no checkout id gets no page read ", async () => {
		arm({ checkoutTo: `${PAY_ORIGIN}/pay/example` });
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
		expect(fake.requests().slice(fake.requests().indexOf(linkOpens()[0] as never) + 1).every(({ verb }) => verb === "tabs")).toBe(true);
	});

	test.each(["dryRun", "at"])("a product file that does not answer stops the preparation with %s", async (mode) => {
		arm({ productStatus: 503 });
		const { result } = await run(mode === "at" ? { at: AT } : { dryRun: true });
		expect(result).toMatchObject({ status: mode === "at" ? "stopped" : "dry-run-failed", reason: "product-not-known" });
		expect(texts.some((text) => text.includes("armed"))).toBe(false);
	});

	test("a product file that does not answer in the preparation after the alert does not end a timed run", async () => {
		let failed = 0;
		const { result } = await run({ at: AT }, (verb, url) => {
			const waiting = texts.length === 1 && clock.now().getTime() < DROP;
			fake.state.productStatus = waiting ? 503 : 200;
			if (waiting && verb === "fetch" && url?.includes(".js?") && url.includes("/products/")) failed += 1;
		});
		expect(failed).toBe(1);
		expect(result.reason).toBe("pay-by-hand");
		expect(linkOpens()).toHaveLength(1);
	});

	test.each<[string, Partial<ShopState>, string]>([
		["an item in the cart", { cart: 1 }, "cart-not-empty"],
		["a rate limit of the cart", { cartFile: 429 }, "challenge"],
	])("%s still ends the preparation after the alert when the product file does not answer", async (_, state, reason) => {
		const { result } = await run({ at: AT }, () => void (texts.length === 1 && Object.assign(fake.state, { productStatus: 503, ...state })));
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(linkOpens()).toEqual([]);
	});

	test("a product file that does not answer at the time is read again", async () => {
		const { result } = await run({ at: AT }, () => {
			if (texts.length === 1) fake.state.productStatus = clock.now().getTime() >= DROP && clock.now().getTime() < DROP + 4_000 ? 503 : 200;
		});
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a bot check on the checkout page of the shop stops the run, also when the page would move on", async () => {
		arm({ checkoutTo: "/captcha" });
		const { result } = await run({}, () => void (linkOpens().length > 0 && clock.elapsed() > 3_000 && fake.url().endsWith("/captcha") && fake.leave(PAY_PAGE)));
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	test("a tab that leaves for another site after the link does not come back into the run", async () => {
		arm({ checkoutTo: "https://other.example.test/" });
		let looks = 0;
		const { result } = await run({}, (verb) => {
			if (verb === "tabs" && fake.url().startsWith("https://other.example.test/") && ++looks === 2) fake.leave(PAY_PAGE);
		});
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
	});

	test("a link that leads back to the cart stops as stuck", async () => {
		const { result } = await run({}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && (fake.state.variants = [])));
		expect(result).toMatchObject({ status: "stopped", reason: "stuck" });
	});

	test("a challenge page of Shop Pay on the way to the checkout stops the run", async () => {
		let left = false;
		const { result } = await run({}, () => {}, (verb, url) => {
			if (left || verb !== "new" || !url?.includes("/cart/")) return;
			left = true;
			fake.movePath(`${PAY_ORIGIN}/challenge`);
		});
		expect(left).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	test("a challenge page that only a read sees in the redirect stops the run", async () => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step === 1 && verb === "current") {
				step = 2;
				fake.failNext("current", MOVED);
				fake.movePath(`${PAY_ORIGIN}/challenge`);
			}
		}, (verb, url) => {
			if (verb === "new" && url?.includes("/cart/")) {
				fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example1`);
				step = 1;
			} else if (step === 2 && verb === "tabs" && fake.url().endsWith("/challenge")) {
				step = 3;
				fake.leave(PAY_PAGE);
			}
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	test("a challenge page that only one read of the shop sees stops a timed run", async () => {
		let step = 0;
		const { result } = await run({ at: AT }, () => {}, (verb, target) => {
			if (step === 1) {
				step = 2;
				fake.movePath(DIRECT_ITEM);
			} else if (step === 0 && clock.now().getTime() >= DROP && verb === "count" && target !== "#security-code") {
				step = 1;
				fake.movePath(`${FAKE_ORIGIN}/challenge`);
			}
		});
		expect(step).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(linkOpens()).toEqual([]);
	});

	test.each<[string, string | undefined]>([["count", "#security-code"], ["fetch", undefined], ["tabs", undefined]])("a challenge title that only a %s reply has stops the run", async (wanted, target) => {
		fake.titleNext(wanted, "Just a moment...", target);
		const { result } = await run();
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(linkOpens()).toEqual([]);
	});

	test.each<[string, string, () => boolean]>([
		["the second preparation", "2027-01-15T13:30:00Z", () => texts.length > 0],
		["the release", AT, () => clock.now().getTime() >= DROP],
	])("a challenge title in the tab list at %s stops the run before each other request", async (_, at, due) => {
		let sent: number | undefined;
		const { result } = await run({ at }, (verb) => {
			if (sent !== undefined || verb !== "tabs" || !due()) return;
			sent = fake.requests().length;
			fake.titleNext("tabs", "Waiting room");
		});
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(fake.verbs().slice(sent)).toEqual(["tabs"]);
	});

	test.each([DIRECT_ITEM, `${PAY_ORIGIN}/`])("a challenge on another site on the way to %s stops the run, also when the tab comes back", async (page) => {
		let step = 0;
		const { result } = await run({}, () => {}, (verb, url) => {
			if (step === 0 && verb === "new" && url === page) {
				step = 1;
				fake.leave("https://wait.example.test/challenge");
			} else if (step === 1 && verb === "tabs") {
				step = 2;
				fake.leave(page);
			}
		});
		expect(step).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(linkOpens()).toEqual([]);
	});

	test("a challenge page of another site that the person opens in the wait does not stop the run", async () => {
		let used = false;
		const { result } = await run({ at: "2027-01-15T13:30:00Z" }, () => {
			if (used || texts.length === 0) return;
			used = true;
			fake.leave("https://notes.example.test/challenge");
		});
		expect(used).toBe(true);
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a confirmation that shows after the look at the item page and moves on is seen", async () => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step !== 1 || verb !== "current") return;
			step = 2;
			fake.leave(`${FAKE_ORIGIN}/done/thank-you`);
		}, (verb, target) => {
			if (verb === "new" && target?.includes("/cart/")) {
				fake.leave(DIRECT_ITEM);
				step = 1;
			} else if (step === 2 && (target === "#confirmation" || verb === "selection")) {
				step = 3;
				fake.leave(PAY_PAGE);
			}
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "already-ordered" });
	});

	test("a challenge page that shows for one moment in place of the start page of Shop Pay stops the run", async () => {
		let step = 0;
		const { result } = await run({}, () => {}, (verb, url) => {
			if (verb === "new" && url === `${PAY_ORIGIN}/`) {
				step = 1;
				fake.movePath(`${PAY_ORIGIN}/challenge`);
			} else if (step === 1 && verb === "tabs") {
				step = 2;
				fake.leave(`${PAY_ORIGIN}/`);
			}
		});
		expect(step).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
	});

	test.each([{}, { at: AT }])("a tab that lists its address some seconds before its page loads is waited for with %p", async (extra) => {
		fake.slowTabs(7_000);
		expect((await run(extra)).result).toMatchObject({ status: "at-review", reason: "pay-by-hand", total: "123.45" });
	});

	test.each<[string, string, Record<string, unknown>, string[]]>([
		["the item page", "/products/", { status: "stopped", reason: "browser-timeout" }, []],
		["the start page of Shop Pay", `${PAY_ORIGIN}/`, { status: "at-review", reason: "pay-by-hand" }, ["handed-off"]],
		["the checkout link", "/cart/", { status: "stopped", reason: "stuck" }, ["handed-off"]],
	])("%s that never loads ends the wait for it", async (_, part, end, saved) => {
		fake.slowTabs(600_000, part);
		expect((await run()).result).toMatchObject(end);
		expect<string[]>(states()).toEqual(saved);
	});

	test("a tab of the item that shows a browser page after it loaded ends as off-site", async () => {
		let left = false;
		const { result } = await run({}, (verb) => {
			if (left || verb !== "fetch") return;
			left = true;
			fake.failNext("fetch", BLOCKED_TEXT);
			fake.movePath("chrome://settings/");
		});
		expect(left).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
	});

	test("a lost answer to the link does not open it again", async () => {
		fake.failNext("new", LOST, 2);
		expect((await run()).result).toMatchObject({ status: "at-review", reason: "payment-page" });
		expect(linkOpens()).toHaveLength(1);
	});

	test("another checkout in the redirect than the one of Shop Pay stops the run", async () => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step === 1 && verb === "current") {
				fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example9`);
				step = 2;
			} else if (step === 2 && verb === "tabs") {
				fake.leave(PAY_PAGE);
				step = 3;
			}
		}, (verb, url) => {
			if (verb !== "new" || !url?.includes("/cart/")) return;
			fake.leave(`${FAKE_ORIGIN}/cart`);
			step = 1;
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "at-review", reason: "page-changed" });
	});

	test("a page of another site in the redirect gives the checkout to the person", async () => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step === 1 && verb === "current") {
				fake.leave("https://other.example.test/");
				step = 2;
			} else if (step === 2 && verb === "tabs") {
				fake.leave(PAY_PAGE);
				step = 3;
			}
		}, (verb, url) => {
			if (verb !== "new" || !url?.includes("/cart/")) return;
			fake.leave(`${FAKE_ORIGIN}/cart`);
			step = 1;
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
	});

	test("a checkout that shows after a lost answer to the link is left to the person", async () => {
		const { result } = await run({}, (verb, url) => {
			if (verb === "new" && url?.includes("/cart/")) fake.failNext("new", LOST);
		}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && fake.leave(PAY_PAGE)));
		expect(result).toMatchObject({ status: "at-review", reason: "payment-page" });
	});

	test.each([['<div id="security-code"></div>', "blocked"], ['<div class="g-recaptcha"></div>', "challenge"]])("%s on a page that redirects while it is read still stops the run", async (extra, reason) => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step !== 1 || verb !== "current") return;
			step = 2;
			fake.failNext("current", MOVED);
		}, (verb, target) => {
			if (verb === "new" && target?.includes("/cart/")) {
				fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example1`);
				fake.add(extra);
				step = 1;
			} else if (step === 2 && target === "#security-code") {
				fake.leave(PAY_PAGE);
				step = 3;
			}
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason });
	});

	test.each([0, 1, 2])("a denied site that only count %d of a page gives still stops the run when the page redirects", async (nth) => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step !== 1 || verb !== "current") return;
			step = 2;
			fake.failNext("current", MOVED);
			fake.failNext("count", DENIED_TEXT, nth);
		}, (verb, target) => {
			if (verb === "new" && target?.includes("/cart/")) {
				fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example1`);
				step = 1;
			} else if (step === 2 && verb === "current") {
				step = 3;
				fake.leave(PAY_PAGE);
			}
		});
		expect(step).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "site-not-allowed" });
	});

	test("a denied site that one read of the order gives counts more than another checkout that a read next to it shows", async () => {
		let step = 0;
		const { result } = await run({}, (verb, target) => {
			if (step !== 0 || verb !== "count" || !target?.startsWith('input[type="password"]')) return;
			step = 1;
			fake.failNext("count", DENIED_TEXT, 1);
			fake.movePath(PAY_PAGE.replace("example1", "example2"));
		});
		expect(step).toBe(1);
		expect(result).toMatchObject({ status: "stopped", reason: "site-not-allowed" });
	});

	test.each(["tabs", "current"])("a tab that shows no web page for a moment in the redirect is waited for, seen first by %s", async (wanted) => {
		let step = 0;
		const { result } = await run({}, (verb) => {
			if (step === 1 && verb === wanted) {
				step = 2;
				if (verb === "current") for (const read of ["current", "count", "count", "count"]) fake.failNext(read, MOVED);
				fake.movePath("about:blank");
			} else if (step === 3 && verb === "tabs") {
				step = 4;
				fake.leave(PAY_PAGE);
			}
		}, (verb, url) => {
			if (verb === "new" && url?.includes("/cart/")) {
				fake.leave(`${FAKE_ORIGIN}/cart`);
				step = 1;
			} else if (step === 2 && verb === "tabs") step = 3;
		});
		expect(step).toBe(4);
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a stopIf target on a page of the shop before Shop Pay stops the run", async () => {
		const { result } = await run({}, () => {}, (verb, url) => {
			if (verb !== "new" || !url?.includes("/cart/")) return;
			fake.leave(`${FAKE_ORIGIN}/checkouts/cn/example1`);
			fake.add('<div id="security-code"></div>');
		});
		expect(result).toMatchObject({ status: "stopped", reason: "blocked" });
	});
});

describe("the order record", () => {
	test("a page that the person opens while the record is saved stays, and the record is lifted", async () => {
		let used = false;
		const { result } = await run({}, () => {
			if (used || states()[0] !== "handed-off") return;
			used = true;
			fake.leave("https://notes.example.test/");
		});
		expect(used).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "page-changed" });
		expect(linkOpens()).toEqual([]);
		expect(fake.url()).toBe("https://notes.example.test/");
		expect(states()).toEqual(["not-sent"]);
	});

	test.each<[string, () => void, string]>([
		["a bot check", () => fake.add('<div class="g-recaptcha"></div>'), "challenge"],
		["a stopIf target", () => fake.add('<div id="security-code"></div>'), "blocked"],
		["a PHI flag", () => fake.phi(), "phi-site"],
		["an item in the cart", () => void (fake.state.cart = 1), "cart-not-empty"],
		["a cart with no answer", () => void (fake.state.cartFile = 503), "cart-not-known"],
		["a rate limit of the cart", () => void (fake.state.cartFile = 429), "challenge"],
	])("%s that shows after the last read of the product opens no link and lifts the record", async (_, show, reason) => {
		let shown = false;
		const { result } = await run({}, () => {
			if (shown || states()[0] !== "handed-off") return;
			shown = true;
			show();
		});
		expect(shown).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(linkOpens()).toEqual([]);
		expect(states()).toEqual(["not-sent"]);
	});

	test.each([['<div class="g-recaptcha"></div>', "challenge"], ['<div id="security-code"></div>', "blocked"]])("%s that shows with the last answer of the cart opens no link", async (extra, reason) => {
		let shown = false;
		const { result } = await run({}, () => {}, (verb) => {
			if (shown || verb !== "fetch" || states()[0] !== "handed-off") return;
			shown = true;
			fake.add(extra);
		});
		expect(shown).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(linkOpens()).toEqual([]);
		expect(states()).toEqual(["not-sent"]);
	});

	const awayOnce = () => {
		const step = { at: 0 };
		return {
			step,
			before: () => {
				if (step.at !== 0 || states()[0] !== "handed-off") return;
				step.at = 1;
				fake.movePath(`${DIRECT_ITEM}&moved=1`);
			},
			after: () => {
				if (step.at !== 1) return;
				step.at = 2;
				fake.movePath(DIRECT_ITEM);
			},
		};
	};

	test("a page that changes for a moment after the record is saved opens no link and lifts the record", async () => {
		const { step, before, after } = awayOnce();
		const { result } = await run({}, before, after);
		expect(step.at).toBe(2);
		expect(result).toMatchObject({ status: "stopped", reason: "page-changed" });
		expect(linkOpens()).toEqual([]);
		expect(states()).toEqual(["not-sent"]);
	});

	test("a page that changes for a moment after the record is saved is read again in a timed run", async () => {
		const { step, before, after } = awayOnce();
		const { result } = await run({ at: AT }, before, after);
		expect(step.at).toBe(2);
		expect(result.reason).toBe("pay-by-hand");
		expect(linkOpens()).toHaveLength(1);
		expect(states()).toEqual(["handed-off"]);
	});

	test("a Stop click while the record is saved lifts it", async () => {
		const { result } = await run({}, () => void (states()[0] === "handed-off" && fake.stop()));
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(linkOpens()).toEqual([]);
		expect(states()).toEqual(["not-sent"]);
	});

	test.each<[string, string, string]>([
		["the checkout link", "/cart/", "pay-by-hand"],
		["the start page of Shop Pay", `${PAY_ORIGIN}/`, "off-site"],
	])("a page that the person opens in the tab of the run just as dg opens %s is not replaced", async (_, address, reason) => {
		let used = false;
		const { result } = await run({}, (verb, url) => {
			if (used || verb !== "new" || !url?.includes(address)) return;
			used = true;
			fake.leave("https://notes.example.test/");
		});
		expect(used).toBe(true);
		expect(fake.tabUrls()).toContain("https://notes.example.test/");
		expect(result.reason).toBe(reason);
	});

	test("a denied link leaves no standing record", async () => {
		await use(directRecipe());
		const { result } = await run({}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && fake.failNext("new", MOVED)));
		expect(result).toMatchObject({ status: "stopped", reason: "browser-error" });
		expect(states()).toEqual(["not-sent"]);
	});

	const refusals = PW_EXT_RELAY.checks.flatMap((one): string[] => {
		if (one.check === "peers") return [one.multiple, one.none({ sessionId: "s1" } as never)];
		if (!("refusal" in one)) return [];
		return [typeof one.refusal === "string" ? one.refusal : one.refusal({ request: { verb: "new" } } as never)];
	});
	test.each(["This agent's tab group is full (200 tabs). Close some with pw --ext close <id>.", ...refusals])("a link that did not go out leaves no standing record: %s", async (text) => {
		const { code, result } = await run({}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && fake.failNext("new", text)));
		expect(code).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "browser-error", message: "snipe fake-shop: stopped (browser-error). The order is NOT placed." });
		expect(states()).toEqual(["not-sent"]);
	});

	test("a Stop click at the link keeps the record, because the checkout can be open", async () => {
		const { result } = await run({}, (verb, url) => void (verb === "new" && url?.includes("/cart/") && fake.stop()));
		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(states()).toEqual(["handed-off"]);
		expect(result.message).toContain(OPEN_CHECKOUT);
	});

	test("the next run for the product is refused until --allow-repeat", async () => {
		await run();
		arm();
		expect(await refusal({ item: DIRECT_ITEM.replace("/products/", "/collections/new/products/") })).toContain("An order record exists for this item (handed-off, 2027-01-15).");
		expect((await run({ allowRepeat: true })).result.reason).toBe("pay-by-hand");
	});

	test("the same variant under another name of the product is refused too, and another product is not", async () => {
		await run();
		arm();
		expect(await refusal({ item: DIRECT_ITEM.replace("item-a", "item-renamed") })).toContain("An order record exists for this item (handed-off, 2027-01-15).");
		expect((await run({ item: `${FAKE_ORIGIN}/products/item-b?variant=8` })).result.reason).toBe("not-available");
	});

	test.each([{ stopAtReview: true }, { maxTotal: undefined }])("the next run with %p opens no second checkout either", async (extra) => {
		await run();
		arm();
		expect(await refusal(extra)).toContain("An order record exists for this item (handed-off, 2027-01-15).");
		expect((await run({ dryRun: true })).result.status).toBe("dry-run-passed");
	});
});

describe("a timed run", () => {
	test("opens the link within 600 ms of the time", async () => {
		arm({ releaseAt: DROP, variantsAt: DROP });
		const { result } = await run({ at: AT });
		expect(result).toMatchObject({ reason: "pay-by-hand", at: "2027-01-15T12:10:00.000Z" });
		expect((linkOpens()[0]?.at ?? 0) - (DROP - Date.parse("2027-01-15T12:00:00Z"))).toBeLessThanOrEqual(600);
		expect(texts[0]).toBe(`snipe fake-shop: armed for ${AT}`);
	});

	test("waits for a late release and reads the product at a slow pace", async () => {
		arm({ variantsAt: DROP + 20_000 });
		const { result } = await run({ at: AT });
		expect(result.reason).toBe("pay-by-hand");
		const start = DROP - Date.parse("2027-01-15T12:00:00Z");
		expect(fake.requests().filter(({ at, request }) => at >= start && String(request.url).includes(".js?")).length).toBeLessThanOrEqual(18);
	});

	test("a product file that never answers in the watch ends as product-not-known", async () => {
		const { result } = await run({ at: AT }, () => void (clock.now().getTime() >= DROP && (fake.state.productStatus = 503)));
		expect(result).toMatchObject({ status: "stopped", reason: "product-not-known" });
		expect(linkOpens()).toEqual([]);
	});

	test("a web page with status 404 in place of the product file is a product that is not released", async () => {
		const { result } = await run({ at: AT }, () => {
			const early = clock.now().getTime() < DROP + 4_000;
			Object.assign(fake.state, early ? { productStatus: 404, productPage: "<title>Not found</title>" } : { productStatus: 200, productPage: undefined });
		});
		expect(result.reason).toBe("pay-by-hand");
	});

	test.each([['<div class="g-recaptcha"></div>', "challenge"], ['<div id="security-code"></div>', "blocked"]])("%s that shows between two reads of the product stops the run before the next request to the shop", async (extra, reason) => {
		arm({ variantsAt: DROP + 200_000 });
		let [reads, shown] = [0, false];
		const { result } = await run({ at: AT }, (verb) => {
			if (verb === "fetch" && shown) reads += 1;
			if (shown || clock.now().getTime() < DROP + 2_000) return;
			shown = true;
			fake.add(extra);
		});
		expect(shown).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason });
		expect(reads).toBe(0);
	});

	test("a web page in place of the product file ends the watch at once", async () => {
		const { result } = await run({ at: AT }, () => {
			if (clock.now().getTime() >= DROP) Object.assign(fake.state, { productStatus: 200, productPage: '<title>Shop</title><form id = "challenge-form"></form>' });
		});
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		const start = DROP - Date.parse("2027-01-15T12:00:00Z");
		expect(fake.requests().filter(({ at, request }) => at >= start && String(request.url).includes("/products/item-a.js?"))).toHaveLength(1);
		expect(linkOpens()).toEqual([]);
	});

	test("ends as not-released after 120 s", async () => {
		arm({ variantsAt: DROP + 200_000 });
		expect((await run({ at: AT })).result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(linkOpens()).toEqual([]);
	});

	test("a watch that has no more read before its end does not wait longer", async () => {
		arm({ variantsAt: DROP + 200_000 });
		jitter = 1;
		const { result } = await run({ at: AT });
		expect(result.reason).toBe("not-released");
		expect(Date.parse(result.endedAt) - DROP).toBeLessThanOrEqual(120_100);
	});

	test("a watch that ends while the record is saved opens no link and lifts the record", async () => {
		let late = false;
		const { result } = await run({ at: AT }, () => {}, () => {
			if (late || states()[0] !== "handed-off") return;
			late = true;
			clock.skip(121_000);
		});
		expect(late).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(linkOpens()).toEqual([]);
		expect(states()).toEqual(["not-sent"]);
	});

	test("a tab of the item that the person closes while the start page of Shop Pay opens stops the run", async () => {
		const { result } = await run({}, (verb, url) => void (verb === "new" && url === `${PAY_ORIGIN}/` && fake.loseTab()));
		expect(result).toMatchObject({ status: "stopped", reason: "no-tab" });
		expect(linkOpens()).toEqual([]);
	});

	test("a run opens each page in its own tab and reads the item tab again after the start page of Shop Pay", async () => {
		await run();
		expect(fake.requests().filter(({ verb }) => verb === "new").map(({ request }) => request.url)).toEqual([DIRECT_ITEM, `${PAY_ORIGIN}/`, `${FAKE_ORIGIN}/cart/1004522:1?payment=shop_pay`]);
		expect([...fake.tabUrls()].sort()).toEqual([DIRECT_ITEM, `${PAY_ORIGIN}/`, PAY_PAGE].sort());
	});

	test("opens a new tab when its tab went away during the wait", async () => {
		let lost = false;
		const { result } = await run({ at: "2027-01-15T13:30:00Z" }, () => {
			if (lost || texts.length === 0) return;
			lost = true;
			fake.loseTab();
		});
		expect(result.reason).toBe("pay-by-hand");
	});

	test("a tab that the person uses for another page in the wait stays as it is", async () => {
		let used = false;
		const { result } = await run({ at: "2027-01-15T13:30:00Z" }, () => {
			if (used || texts.length === 0) return;
			used = true;
			fake.leave("https://notes.example.test/");
		});
		expect(result.reason).toBe("pay-by-hand");
		expect(fake.tabUrls()).toContain("https://notes.example.test/");
	});

	test("a page of Shop Pay that the person opens in the preparation stays as it is", async () => {
		let [home, used] = [0, false];
		const { result } = await run({}, (verb) => {
			if (used || fake.url() !== `${PAY_ORIGIN}/` || verb !== "selection" || ++home !== 1) return;
			used = true;
			fake.movePath(`${PAY_ORIGIN}/orders`);
		});
		expect(used).toBe(true);
		expect(result.reason).toBe("pay-by-hand");
		expect(fake.tabUrls()).toContain(`${PAY_ORIGIN}/orders`);
	});

	test("a page of Shop Pay that the person opens before the start page is known stays, and is not read", async () => {
		const orders = `${PAY_ORIGIN}/orders`;
		let used = false;
		const read: string[] = [];
		const { result } = await run({}, (verb) => {
			if (fake.url() === orders && !["tabs", "new"].includes(verb)) read.push(verb);
			if (used || fake.url() !== `${PAY_ORIGIN}/` || verb !== "tabs") return;
			used = true;
			fake.movePath(orders);
		});
		expect(used).toBe(true);
		expect(read).toEqual([]);
		expect(result.reason).toBe("pay-by-hand");
		expect(fake.tabUrls()).toContain(orders);
	});

	test("a page of Shop Pay that the person opens while the start page is read gets no read", async () => {
		const orders = `${PAY_ORIGIN}/orders`;
		let used = false;
		const read: string[] = [];
		const { result } = await run({}, (verb) => {
			if (fake.url() === orders && !["tabs", "new"].includes(verb)) read.push(verb);
			if (used || fake.url() !== `${PAY_ORIGIN}/` || verb !== "selection") return;
			used = true;
			fake.failNext("selection", MOVED);
			fake.movePath(orders);
		});
		expect(used).toBe(true);
		expect(read).toEqual([]);
		expect(result.reason).toBe("pay-by-hand");
		expect(fake.tabUrls()).toContain(orders);
	});

	test.each(["current", "count"])("a %s answer from another page of Shop Pay stops the reads of the preparation", async (wanted) => {
		const orders = `${PAY_ORIGIN}/orders`;
		let [used, selections] = [false, 0];
		const { result } = await run({}, (verb) => {
			if (fake.url() === orders && verb === "selection") selections += 1;
			if (used || fake.url() !== `${PAY_ORIGIN}/` || verb !== wanted) return;
			used = true;
			fake.movePath(orders);
		});
		expect(used).toBe(true);
		expect(selections).toBe(0);
		expect(result.reason).toBe("pay-by-hand");
		expect(fake.tabUrls()).toContain(orders);
	});

	test("an answer from another page than the one of the last look makes dg look again before it reads more", async () => {
		const notes = "https://notes.example.test/";
		let [used, reads] = [false, 0];
		const { result } = await run({}, (verb) => {
			if (fake.url() === notes && verb !== "tabs") reads += 1;
			if (used || fake.url() !== DIRECT_ITEM || verb !== "selection") return;
			used = true;
			fake.leave(notes);
		});
		expect(used).toBe(true);
		expect(reads).toBe(0);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
		expect(linkOpens()).toEqual([]);
	});

	test("a PHI check that another page answers does not count for the item page", async () => {
		let used = false;
		const { result } = await run({}, (verb) => {
			if (used || fake.url() !== DIRECT_ITEM || verb !== "selection") return;
			used = true;
			fake.leave("https://notes.example.test/");
		}, (verb) => void (verb === "selection" && fake.url() !== DIRECT_ITEM && fake.leave(DIRECT_ITEM)));
		expect(used).toBe(true);
		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
		expect(fake.verbs()).not.toContain("count");
	});

	test("a challenge page in place of the start page of Shop Pay stops the run", async () => {
		const { result } = await run({}, () => {}, (verb, url) => void (verb === "new" && url === `${PAY_ORIGIN}/` && fake.movePath(`${PAY_ORIGIN}/challenge`)));
		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(linkOpens()).toEqual([]);
	});

	test("an item that comes into the cart during the wait stops the run", async () => {
		const { result } = await run({ at: AT }, () => void (texts.length === 1 && (fake.state.cart = 1)));
		expect(result).toMatchObject({ status: "stopped", reason: "cart-not-empty" });
	});
});

describe("refusals before the browser", () => {
	test.each([`${FAKE_ORIGIN}/products/item-a`, `${FAKE_ORIGIN}/products/item-a?variant=1&variant=1`, `${FAKE_ORIGIN}/products/item-a?variant=x`, `${FAKE_ORIGIN}/item?variant=1`])("the item address %s", async (item) => {
		expect(await refusal({ item })).toBe("A recipe with direct needs an --item such as https://<shop>/products/<name>?variant=<id>, with one variant.");
	});

	test.each(["skateboard", "ab-sk-example-name"])("an address with a product name that the browser masks: %s", async (name) => {
		expect(await refusal({ item: `${FAKE_ORIGIN}/products/${name}?variant=1004522` })).toBe("The browser hides a part of this --item address, because it looks like a secret. dg cannot check the page. Buy this item by hand.");
	});

	test("--find", async () => {
		expect(await refusal({ find: "Item A" })).toBe("A recipe with direct takes no --find. Give the address of the product with ?variant=<id>.");
	});

	test("a recipe that no test drive proved", async () => {
		await use(directRecipe(), false);
		expect(await refusal({})).toContain("The fake-shop recipe is not proven.");
	});

	test.each(["fake-shop", "other-name"])("a standing order of the recipe %s", async (shop) => {
		await saveOrder(home.paths, { key: `${shop}|${FAKE_ORIGIN}/collections/new/products/%49tem%2DA`, run: "old", state: "unknown", at: "2027-01-15T10:00:00Z" });
		expect(await refusal({})).toContain("An order record exists for this item (unknown, 2027-01-15).");
		expect((await run({ allowRepeat: true })).result.reason).toBe("pay-by-hand");
	});

});

test("an item text of 80 characters is the longest one", () => {
	const text = "a ".repeat(40).trim().padEnd(80, "b");
	expect(parseRecipe(directRecipe({}, { item: { target: ".pay-line", text } }))).toMatchObject({ review: { item: { text } } });
});

test("another text keeps the proof, and another target does not", () => {
	const other = directRecipe({}, { item: { target: ".pay-line", text: "item b" } });
	expect(recipeHash(other)).toBe(recipeHash(directRecipe()));
	expect(recipeHash(directRecipe({}, { item: { target: ".other", text: "Item A Extra Large" } }))).not.toBe(recipeHash(directRecipe()));
});

test.each<[string, (recipe: Record<string, any>) => void]>([
	["recipe.review.item must be an object", (recipe) => void delete recipe.review.item],
	["recipe.review.ready needs the entries address and card with direct", (recipe) => void delete recipe.review.ready],
	["recipe.review.ready needs the entries address and card with direct", (recipe) => void recipe.review.ready.pop()],
	["recipe.review.ready needs the entries address and card with direct", (recipe) => void recipe.review.ready.shift()],
	["recipe.review.quantity is required with direct", (recipe) => void delete recipe.review.quantity],
	["recipe.review.item.target is a getBy locator. dg checks the text of this element, so it needs a CSS selector.", (recipe) => void (recipe.review.item.target = "getByText('Item A')")],
	["recipe.review.quantity is a getBy locator.", (recipe) => void (recipe.review.quantity = "getByText('1')")],
	["recipe.review.total.target is a getBy locator.", (recipe) => void (recipe.review.total.target = "getByTestId('total')")],
	["recipe.review.quantity is longer than", (recipe) => void (recipe.review.quantity = `.${"q".repeat(PW_EXT_MAX_TARGET_BYTES - 1)}`)],
	["recipe.review.item.text needs a letter or a digit", (recipe) => void (recipe.review.item.text = " - ")],
	["recipe.review.item.text has a part that the browser hides or cuts. dg cannot check it.", (recipe) => void (recipe.review.item.text = "skateboard deck")],
	["recipe.review.item.text has a part that the browser hides or cuts. dg cannot check it.", (recipe) => void (recipe.review.item.text = "Item A [redacted]")],
	["recipe.review.item.text has a part that the browser hides or cuts. dg cannot check it.", (recipe) => void (recipe.review.item.text = "Item A Extra…")],
	["recipe.review.item.text has a part that the browser hides or cuts. dg cannot check it.", (recipe) => void (recipe.review.item.text = "a".repeat(81))],
	...["item", "quantity", "sign-in or code", "card"].map((name): [string, (recipe: Record<string, any>) => void] => [
		`recipe.review.ready has the name ${name} two times, or dg uses it for another check`, (recipe) => void recipe.review.ready.push({ name, target: "#more" }),
	]),
	["recipe.origins needs exactly one site with direct", (recipe) => void recipe.origins.push("https://two.example.test")],
	["recipe.direct must be shopify-cart-link", (recipe) => void (recipe.direct = "other")],
	["recipe.pages is not a recipe key", (recipe) => void (recipe.pages = [])],
])("the recipe check says: %s", (message, change) => {
	const recipe = structuredClone(directRecipe()) as Record<string, any>;
	change(recipe);
	expect(() => parseRecipe(recipe)).toThrow(message);
});

test.each([
	["Item A Extra-Large", "item a EXTRALARGE", true],
	["Item A - Extra\u2011Large / Black", "Item A Extra Large Black", true],
	["Item A Extra-Large", "Item A Large", false],
	["Item A 105", "Item A 10.5", false],
	["Item A [redacted]", "Item A [redacted]", false],
	["Item A 10 5", "Item A 105", false],
	["Item A 10 / 5", "Item A 10 - 5", false],
	["Item A 10 / Black", "Item A 10 - Black", true],
	["Item A 10-5", "Item A 10/5", false],
	["Item A \u0661\u0660-\u0665", "Item A \u0661\u0660\u0665", false],
	["Item A \u0661\u0660-\u0665", "Item A \u0661\u0660-\u0665", true],
	["Item A+", "Item A", false],
	["Item A Extra…", "Item A Extra…", false],
	[undefined, "Item A", false],
])("the line %p fits %p: %p", (shown, wanted, fits) => {
	expect(fitsText(shown, wanted)).toBe(fits);
});

test("a rate limit of the first cart read stops the run, also when the next one would answer", async () => {
	arm({ cartFile: 429 });
	const { result } = await run({}, () => {}, (verb) => void (verb === "fetch" && (fake.state.cartFile = 200)));
	expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
	expect(fake.verbs().filter((verb) => verb === "fetch")).toHaveLength(1);
});

test("a recipe with no direct does not take review.item", () => {
	expect(() => parseRecipe({ ...validRecipe(), review: directRecipe().review })).toThrow("recipe.review.item is not a recipe key");
	expect(parseRecipe(directRecipe())).toEqual(directRecipe());
});

describe("the gate", () => {
	const page = { strange: null, steady: true };
	const order: OrderFacts = { missing: [], ready: [], item: "Item A", quantity: 1, total: 100, wanted: "Item A" };
	const link: LinkFacts = { ...page, cart: "empty", variant: "available" };

	test("a rate limit counts before a page that can be read again", () => {
		expect(faultOf(LINK_CHECKS, { ...link, steady: false, variant: "limited" })?.reason).toBe("challenge");
		expect(faultOf(LINK_CHECKS, { ...link, strange: undefined, cart: "limited" })?.reason).toBe("challenge");
	});

	test("a value that is not known never passes", () => {
		expect(faultOf(ORDER_CHECKS, order)).toBeUndefined();
		expect(faultOf(LINK_CHECKS, link)).toBeUndefined();
		for (const key of Object.keys(order)) if (key !== "wanted" && key !== "ready") expect([key, faultOf(ORDER_CHECKS, { ...order, [key]: undefined })]).not.toEqual([key, undefined]);
		for (const key of Object.keys(link)) expect([key, faultOf(LINK_CHECKS, { ...link, [key]: undefined })]).not.toEqual([key, undefined]);
	});
});
