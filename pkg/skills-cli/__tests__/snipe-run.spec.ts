import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DgCliError } from "@dg/common";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { runSnipe } from "../src/snipe";
import { DRIVER_VERBS, createDriver, parseCount } from "../src/snipe/driver";
import type { Recipe } from "../src/snipe/recipe";
import { readState, saveRecipe } from "../src/snipe/store";
import {
	FAKE_ORIGIN,
	FAKE_PASSWORD,
	type FakeClock,
	type FakeExt,
	type TempHome,
	checkFlow,
	fakeClock,
	STOPPED_TEXT,
	fakeExt,
	tempHome,
	validRecipe,
} from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = `${FAKE_ORIGIN}/item`;
const ALERT_TO = "+example-handle";
const AT_REVIEW_TEXT = "snipe fake-shop: at-review (stop-at-review) total 123.45 The page is open in your browser.";
const DENY_UNMASK = "The user clicked Deny in the browser; nothing was unmasked.";

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let out: string[];
let err: string[];
let phoneCalls: Array<{ command: string[]; input: string }>;
let phoneStatus: number;
let notices: DesktopNotice[];
let noticeResult: NoticeResult;

beforeEach(() => {
	home = tempHome();
	clock = fakeClock();
	out = [];
	err = [];
	phoneCalls = [];
	phoneStatus = 0;
	notices = [];
	noticeResult = "sent";
	arm();
	saveRecipe(home.paths, validRecipe());
	setAlertTo(ALERT_TO);
});

afterEach(() => {
	try {
		checkFlow(fake);
		const outside = fake.verbs().filter((verb) => !(DRIVER_VERBS as readonly string[]).includes(verb));
		expect(outside).toEqual([]);
		expect(fake.verbs()).not.toContain("close");
		const buyClicks = fake.requests().filter((entry) => entry.verb === "click" && (entry.request as { target?: string }).target === "#buy");
		expect(buyClicks).toEqual([]);
		expect(fake.buyPosts()).toBe(0);
		expect(fake.state.orders).toBe(0);
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState(state), { clock });
}

function setAlertTo(value: string | undefined): void {
	mkdirSync(dirname(home.paths.configTomlPath), { recursive: true });
	writeFileSync(home.paths.configTomlPath, value === undefined ? "" : `[plugins.snipe.settings]\nalert_to = "${value}"\n`);
}

function deps(ext: Partial<FakeExt["deps"]> = {}) {
	return {
		env: home.env,
		paths: home.paths,
		write: (text: string) => void out.push(text),
		log: (line: string) => void err.push(line),
		now: clock.now,
		sleep: clock.sleep,
		assertExtension: () => {},
		ext: { ...fake.deps, ...ext },
		phone: async (command: string[], input: string) => {
			phoneCalls.push({ command, input });
			return phoneStatus;
		},
		notice: async (notice: DesktopNotice) => {
			notices.push(notice);
			return noticeResult;
		},
	};
}

const flags = (extra: Record<string, unknown> = {}) => ({ ext: true, item: ITEM, stopAtReview: true, ...extra });
const result = () => JSON.parse(out.join("")) as Record<string, any>;

async function run(extra: Record<string, unknown> = {}, ext: Partial<FakeExt["deps"]> = {}) {
	out = [];
	const code = await runSnipe("run", ["fake-shop"], flags(extra), deps(ext));
	return { code, result: result() };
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

const recipeWith = (change: (recipe: Recipe) => void) => {
	const recipe = validRecipe();
	change(recipe);
	saveRecipe(home.paths, recipe);
};

const itemSteps = (recipe: Recipe) => recipe.pages[0]?.steps ?? [];

function signInRecipe(recipe: Recipe): void {
	recipe.signIn = [
		{ name: "Sign in page", verb: "open", url: `${FAKE_ORIGIN}/sign-in` },
		{ name: "Email", verb: "fill", target: "#email", value: "buyer@example.test" },
		{ name: "Password", verb: "fill", target: "#sign-in-field", credential: "pw/shop.example.test/login" },
		{ name: "Sign in", verb: "click", target: "#sign-in" },
	];
}

function readyRecipe(recipe: Recipe): void {
	recipe.review.ready = [
		{ name: "payment", target: "#payment-method" },
		{ name: "shipping", target: "#ship-to" },
	];
	recipe.review.quantity = ".qty-one";
}

const requestsOf = (verb: string) => fake.requests().filter((entry) => entry.verb === verb).map((entry) => entry.request as Record<string, unknown>);

function everythingPrinted(): string {
	const state = join(home.paths.stateDir, "snipe", "state.json");
	return [...out, ...err, ...phoneCalls.map((call) => `${call.command.join(" ")} ${call.input}`), ...notices.map((n) => `${n.title} ${n.body}`), existsSync(state) ? readFileSync(state, "utf8") : ""].join("\n");
}

describe("dg snipe run --stop-at-review", () => {
	test("ends at-review on the review page with the total, one item in the cart and no buy post", async () => {
		const { code, result: printed } = await run();

		expect(code).toBe(0);
		expect(printed).toMatchObject({
			status: "at-review",
			reason: "stop-at-review",
			mode: "stop-at-review",
			total: "123.45",
			page: "review",
			step: null,
			alert: "sent",
			notice: "sent",
		});
		expect(fake.state.cart).toBe(1);
		expect(new URL(fake.url()).pathname).toBe("/review");
		expect(fake.buyPosts()).toBe(0);
		expect(printed.steps.map((step: { result: string }) => step.result)).toEqual(["done", "done", "done", "done", "done"]);
	});

	test("prints the item with no query and sends no later request than the review page counts", async () => {
		const { result: printed } = await run({ item: `${ITEM}?variant=sku-7731#frag` });

		expect(printed.item).toBe(ITEM);
		expect(everythingPrinted()).not.toContain("sku-7731");
	});

	test("sends only the nine verbs, and a click never holds the buy target", async () => {
		await run();

		expect(new Set(fake.verbs())).toEqual(new Set(["open", "current", "selection", "count", "click", "fill", "check"]));
		expect(fake.verbs()).not.toContain("unmask");
		for (const entry of requestsOf("click")) expect(entry.target).not.toBe("#buy");
	});

	test("probes the buy target with count and never clicks it", async () => {
		await run();

		const counts = requestsOf("count").map((entry) => entry.target);
		expect(counts.at(-1)).toBe("#buy");
		expect(counts).toContain("#order-total");
	});

	test("records the proof, and recipe show prints proven: true", async () => {
		await run();

		expect(Object.keys(readState(home.paths).proofs)).toEqual(["fake-shop"]);
		out = [];
		await runSnipe("recipe-show", ["fake-shop"], {}, deps());
		expect(result().proven).toBe(true);
	});

	test("a run with no test flag and no --max-total ends at-review with no-max-total and records the proof", async () => {
		const { code, result: printed } = await run({ stopAtReview: undefined });

		expect(code).toBe(0);
		expect(printed).toMatchObject({ mode: "buy", status: "at-review", reason: "no-max-total", total: "123.45" });
		expect(readState(home.paths).proofs["fake-shop"]).toBeDefined();
	});

	test("a run with --max-total and no test flag and no proof is refused with no request", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ stopAtReview: undefined, maxTotal: "500" }), deps()));

		expect(message).toBe("The fake-shop recipe is not proven. Run dg snipe run fake-shop --item <url> --ext --stop-at-review on a normal item first.");
		expect(fake.requests()).toHaveLength(0);
	});

	test("--stop-at-review with --max-total still stops at the review page", async () => {
		const { result: printed } = await run({ maxTotal: "10" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review", maxTotal: "10" });
	});
});

describe("--find on an immediate run", () => {
	const LIST = `${FAKE_ORIGIN}/new`;

	test("clicks the link once before the item steps and reaches the review page", async () => {
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		const targets = requestsOf("click").map((entry) => entry.target);
		expect(targets[0]).toBe("getByRole('link', { name: 'Item A', exact: true }).first()");
		expect(targets.filter((target) => String(target).includes("getByRole"))).toHaveLength(1);
		expect(targets).toContain("#add-to-cart");
		expect(printed.steps.find((step: { page: string }) => step.page === "find")).toMatchObject({ name: "Item A", result: "done" });
	});

	test("a link with the exact name wins over an earlier link that only contains it", async () => {
		arm({ listDecoy: true });
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});

	test("a stopIf prompt on the list page stops with blocked before the link is clicked", async () => {
		recipeWith((recipe) => {
			recipe.stopIf = [{ name: "Prompt", target: "h1" }];
		});
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "stopped", reason: "blocked" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test.each(["a:has(b), #terms", "a:HAS(b), #terms"])("the buy selector %s on the same page as a click step stops with buy-target", async (buy) => {
		recipeWith((recipe) => {
			recipe.review.buy = buy;
		});
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "buy-target", step: "Continue" });
	});

	test("a list page whose links are the buy control stops with buy-target and sends no click", async () => {
		recipeWith((recipe) => {
			recipe.review.buy = "a";
			recipe.pages = [{ name: "item", steps: [{ name: "Add to cart", verb: "click", target: "#add-to-cart" }] }];
		});
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "stopped", reason: "buy-target" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a link that changes only the query of the address is followed", async () => {
		const { result: printed } = await run({ item: `${ITEM}?category=drops`, find: "Item B" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});

	test("a link that only contains the name is still found", async () => {
		const { result: printed } = await run({ item: LIST, find: "Item" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});

	test("a link that never shows stops with stuck after 15 s and sends no click", async () => {
		arm({ releaseAt: Date.parse("2027-01-15T12:00:00Z") + 3_600_000 });
		const startedAt = clock.elapsed();
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "stopped", reason: "stuck" });
		expect(clock.elapsed() - startedAt).toBeGreaterThanOrEqual(15_000);
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a link to another origin stops with origin-changed", async () => {
		arm({ listOffSite: true });
		const { result: printed } = await run({ item: LIST, find: "Item A" });

		expect(printed).toMatchObject({ status: "stopped", reason: "origin-changed" });
	});
});

describe("a click step that hits the buy control through another selector", () => {
	test.each(["button#buy", "button[type=submit]", "form[action='/buy']", "getByRole('button', { name: 'Buy' })"])("%s stops with buy-target and sends no buy", async (target) => {
		recipeWith((recipe) => {
			recipe.pages.push({ name: "last", steps: [{ name: "Address", verb: "click", target: "#ship-to" }, { name: "Finish", verb: "click", target }] });
		});
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "buy-target", step: "Finish" });
		expect(requestsOf("click").map((entry) => entry.target)).not.toContain(target);
	});
});

describe("a page that changes while the browser answers", () => {
	const CHANGED = [
		"The page changed; nothing was done. Retry.",
		"The page changed while the site question was open; nothing ran. Retry.",
		"The tab left the agent's group or changed while the request ran; nothing was done. Retry.",
	];
	const LOST = ["pw --ext failed in the browser: Frame with ID 0 was removed.", "pw --ext failed in the browser: The page returned an unexpected result."];

	test.each(["current", "count", "selection"].flatMap((verb) => [...CHANGED, ...LOST].map((text) => [verb, text] as const)))("%s is sent again after: %s", async (verb, text) => {
		for (const skip of [0, 0, verb === "selection" ? 0 : 6]) fake.failNext(verb, text, skip);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});

	test.each(CHANGED)("a click that did nothing is sent again after: %s", async (text) => {
		fake.failNext("click", text);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(fake.state.cart).toBe(1);
	});

	test("a click with a lost answer is never sent again", async () => {
		fake.failNext("click", LOST[0] as string);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "browser-error", step: "Add to cart" });
		expect(requestsOf("click").filter((entry) => entry.target === "#add-to-cart")).toHaveLength(1);
	});

	test("a review page that changes during the checks is checked again from the start", async () => {
		const base = await run();
		const total = fake.requests().filter((entry) => entry.verb === "count" && (entry.request as { target?: string }).target === "#order-total").length;
		expect(base.result.status).toBe("at-review");
		const counts = fake.requests().filter((entry) => entry.verb === "count").length;
		arm();
		fake.failNext("count", LOST[0] as string, counts - 1);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(fake.requests().filter((entry) => entry.verb === "count" && (entry.request as { target?: string }).target === "#order-total").length).toBeGreaterThan(total);
	});

	test("a health data check that was repeated after a page change is done again for its origin", async () => {
		await run();
		const plain = requestsOf("selection").length;
		arm();
		fake.failNext("selection", CHANGED[0] as string);
		const { result: printed } = await run();

		expect(printed.status).toBe("at-review");
		expect(requestsOf("selection")).toHaveLength(plain + 2);
	});

	test("the log of a browser error drops control characters from the page text", async () => {
		fake.failNext("count", "boom \u001b]0;owned\u0007 \u001b[2Kdone");
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "browser-error" });
		const logged = err.join("\n");
		expect(logged).toContain("snipe: the browser answered: ");
		expect(logged).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
	});

	test("a page that never settles stops after 5 s and the log names the answer of the browser", async () => {
		for (let index = 0; index < 100; index++) fake.failNext("count", LOST[0] as string);
		const startedAt = clock.elapsed();
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "browser-error" });
		expect(clock.elapsed() - startedAt).toBeLessThan(8_000);
		expect(err.join("\n")).toContain("snipe: the browser answered: ");
		expect(err.join("\n")).toContain("Frame with ID 0 was removed.");
	});
});

describe("an open that does not change the tab", () => {
	test("a tab on the same path with another query is not taken for the item", async () => {
		fake.leave(`${ITEM}?id=1`);
		fake.lagOpen(10_000);
		const { result: printed } = await run({ item: `${ITEM}?id=2` });

		expect(printed).toMatchObject({ status: "stopped", reason: "stuck" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a tab that stays on another page of the shop stops with stuck and sends no click", async () => {
		fake.leave(`${FAKE_ORIGIN}/cart`);
		fake.lagOpen(10_000);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "stuck" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a tab that already shows the page of a redirected item goes through the start page and continues", async () => {
		arm({ listSlash: true });
		fake.leave(`${FAKE_ORIGIN}/new/`);
		const { result: printed } = await run({ item: `${FAKE_ORIGIN}/moved`, find: "Item A" });

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
	});
});

describe("review checks", () => {
	test("an unreadable total ends at-review with total-unreadable and no proof", async () => {
		arm({ total: "Total" });
		const { code, result: printed } = await run();

		expect(code).toBe(0);
		expect(printed).toMatchObject({ status: "at-review", reason: "total-unreadable", total: null });
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("a review.buy target with no match ends at-review and records no proof", async () => {
		recipeWith((recipe) => {
			recipe.review.buy = "#no-such-buy";
		});
		const { result: printed } = await run();

		expect(printed.status).toBe("at-review");
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("a review.buy target with 2 matches records no proof", async () => {
		recipeWith((recipe) => {
			recipe.review.buy = "#buy, #order-total";
		});
		const { result: printed } = await run();

		expect(printed.status).toBe("at-review");
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("ready and quantity targets that match are reported as done and the run is proven", async () => {
		recipeWith(readyRecipe);
		const { result: printed } = await run();

		expect(printed.reason).toBe("stop-at-review");
		expect(printed.steps.slice(5)).toEqual([
			{ page: "review", name: "payment", verb: "check", result: "done" },
			{ page: "review", name: "shipping", verb: "check", result: "done" },
			{ page: "review", name: "quantity", verb: "check", result: "done" },
		]);
		expect(readState(home.paths).proofs["fake-shop"]).toBeDefined();
	});

	test("a saved payment method that is missing ends at-review with checkout-not-ready and names payment", async () => {
		arm({ payment: false });
		recipeWith(readyRecipe);
		const { code, result: printed } = await run();

		expect(code).toBe(0);
		expect(printed).toMatchObject({ status: "at-review", reason: "checkout-not-ready", step: "payment", page: "review", total: null });
		expect(printed.steps.at(5)).toEqual({ page: "review", name: "payment", verb: "check", result: "failed" });
		expect(phoneCalls[0]?.input).toContain("payment");
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("a cart quantity of 2 ends at-review with quantity-not-one", async () => {
		arm({ qty: 2 });
		recipeWith(readyRecipe);
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", reason: "quantity-not-one", step: "quantity", total: null });
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("a quantity target with 2 matches is quantity-not-one", async () => {
		recipeWith((recipe) => {
			readyRecipe(recipe);
			recipe.review.quantity = "p";
		});
		const { result: printed } = await run();

		expect(printed.reason).toBe("quantity-not-one");
	});

	test("a recipe with no ready or quantity key adds no review steps", async () => {
		const { result: printed } = await run();

		expect(printed.steps.every((step: { page: string }) => step.page !== "review")).toBe(true);
	});
});

describe("stops", () => {
	const stopped = async (reason: string, extra: Record<string, unknown> = {}) => {
		const { code, result: printed } = await run(extra);
		expect(code).toBe(3);
		expect(printed).toMatchObject({ status: "stopped", reason });
		expect(phoneCalls).toHaveLength(1);
		expect(notices).toHaveLength(1);
		return printed;
	};

	test("a captcha on the cart page stops with challenge, alerts, and ends on a count or a current", async () => {
		arm({ captchaOn: "cart" });
		await stopped("challenge");

		expect(["count", "current"]).toContain(fake.verbs().at(-1) ?? "");
		expect(fake.state.cart).toBe(1);
		expect(phoneCalls[0]?.input).toBe("snipe fake-shop: stopped (challenge)");
	});

	test("the title Waiting room on the way to checkout stops with challenge", async () => {
		arm({ queueOn: "checkout" });
		await stopped("challenge");
	});

	test("a challenge path stops with challenge", async () => {
		arm({ captchaOn: "item" });
		await stopped("challenge");
		expect(fake.verbs()).not.toContain("click");
	});

	test("a redirect to another origin stops with off-site", async () => {
		arm({ offSite: true });
		await stopped("off-site");
	});

	test("a stopIf match stops with blocked and the entry name in step", async () => {
		arm({ promptOn: "checkout" });
		const printed = await stopped("blocked");

		expect(printed.step).toBe("Security code prompt");
		expect(requestsOf("click").map((entry) => entry.target)).not.toContain("#continue");
	});

	test("a stopIf match on the review page stops with blocked", async () => {
		arm({ promptOn: "review" });
		const printed = await stopped("blocked");

		expect(printed.step).toBe("Security code prompt");
		expect(readState(home.paths).proofs).toEqual({});
	});

	test("a missing target on a later page stops with stuck after 15 s of fake time", async () => {
		recipeWith((recipe) => {
			const step = recipe.pages[1]?.steps[0];
			if (step && step.verb !== "open") step.target = "#no-such-checkout";
		});
		const startedAt = clock.elapsed();
		const printed = await stopped("stuck");

		expect(clock.elapsed() - startedAt).toBeGreaterThanOrEqual(15_000);
		expect(printed).toMatchObject({ page: "cart", step: "Checkout" });
	});

	test("a missing target for a step stops with stuck and marks the step failed", async () => {
		recipeWith((recipe) => {
			const step = itemSteps(recipe)[1];
			if (step && step.verb !== "open") step.target = "#no-such-button";
		});
		const startedAt = clock.elapsed();
		const printed = await stopped("stuck");

		expect(clock.elapsed() - startedAt).toBeGreaterThanOrEqual(15_000);
		expect(printed.steps[1].result).toBe("failed");
		expect(printed.step).toBe("Add to cart");
	});

	test("a lost click reply stops with browser-timeout and the click is sent once", async () => {
		fake.swallowNext("click");
		const printed = await stopped("browser-timeout");

		expect(requestsOf("click")).toHaveLength(1);
		expect(requestsOf("click")[0]?.target).toBe("#add-to-cart");
		expect(printed.steps[1].result).toBe("failed");
	});

	test("two disabled replies and then ok put 1 item in the cart with 3 click requests", async () => {
		fake.failNext("click", 'button "Add to cart" is disabled.');
		fake.failNext("click", 'button "Add to cart" is disabled.');
		const { result: printed } = await run();

		expect(printed.status).toBe("at-review");
		expect(fake.state.cart).toBe(1);
		expect(requestsOf("click").filter((entry) => entry.target === "#add-to-cart")).toHaveLength(3);
	});

	test("a failure class other than not-found, disabled and ambiguous is not sent again", async () => {
		fake.failNext("click", "Something new happened.");
		const printed = await stopped("browser-error");

		expect(requestsOf("click")).toHaveLength(1);
		expect(printed.steps[1].result).toBe("failed");
	});

	test("a stop in the middle of the page loop stops with stopped-by-human and no later request", async () => {
		const wrapped: Partial<FakeExt["deps"]> = {
			connect: async (sessionId) => {
				const inner = await fake.deps.connect(sessionId);
				return {
					...inner,
					request: (frame, accept, timeoutMs) => {
						if (frame.request.verb === "click") fake.stop();
						return inner.request(frame, accept, timeoutMs);
					},
				};
			},
		};
		const { code, result: printed } = await run({}, wrapped);

		expect(code).toBe(3);
		expect(printed.reason).toBe("stopped-by-human");
		expect(fake.verbs().at(-1)).toBe("click");
		expect(phoneCalls).toHaveLength(1);
	});

	test("a denied site stops with site-not-allowed", async () => {
		fake.denySite();
		await stopped("site-not-allowed");
	});

	test("a PHI site stops with phi-site before any count", async () => {
		fake.phi();
		await stopped("phi-site");

		expect(fake.verbs()).not.toContain("count");
	});

	test("a flag that arrives while a page is polled stops with phi-site", async () => {
		fake.failNext("current", "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.");
		await stopped("phi-site");
	});

	test("a connect that throws stops with no-session", async () => {
		const { code, result: printed } = await run(
			{},
			{
				connect: async () => {
					throw new Error("no daemon");
				},
			},
		);

		expect(code).toBe(3);
		expect(printed.reason).toBe("no-session");
	});

	test("signed out with no signIn stops with sign-in-needed", async () => {
		arm({ signedIn: false });
		recipeWith((recipe) => {
			delete recipe.signIn;
		});
		await stopped("sign-in-needed");

		expect(fake.verbs()).not.toContain("fill");
	});

	test("every stopped run sends one alert and the dry run sends none", async () => {
		arm({ captchaOn: "item" });
		await run();
		expect(phoneCalls).toHaveLength(1);
		expect(notices).toHaveLength(1);

		phoneCalls = [];
		notices = [];
		arm();
		await run({ stopAtReview: undefined, dryRun: true });
		expect(phoneCalls).toHaveLength(0);
		expect(notices).toHaveLength(0);
	});
});

describe("sign-in", () => {
	beforeEach(() => {
		arm({ signedIn: false });
		recipeWith(signInRecipe);
	});

	test("a credential sign-in sends the stored name with no value, then reaches the review page", async () => {
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		const credentialFill = requestsOf("fill").find((entry) => entry.credential !== undefined);
		expect(credentialFill).toMatchObject({ target: "#sign-in-field", credential: "pw/shop.example.test/login" });
		expect(credentialFill?.value).toBeUndefined();
		expect(requestsOf("unmask").map((entry) => entry.minutes ?? entry.off)).toEqual([5, true]);
		expect(everythingPrinted()).not.toContain(FAKE_PASSWORD);
		expect(JSON.stringify(fake.requests())).not.toContain(FAKE_PASSWORD);
	});

	test("the unmask is granted before the credential fill and ended right after it", async () => {
		await run();

		const order = fake.requests().filter((entry) => ["unmask", "fill"].includes(entry.verb)).map((entry) => `${entry.verb}:${(entry.request as { credential?: string }).credential ?? ""}`);
		expect(order.slice(0, 4)).toEqual(["unmask:", "fill:", "fill:pw/shop.example.test/login", "unmask:"]);
	});

	test("a denied unmask stops with sign-in-needed and sends no fill", async () => {
		fake.failNext("unmask", DENY_UNMASK);
		const { code, result: printed } = await run();

		expect(code).toBe(3);
		expect(printed.reason).toBe("sign-in-needed");
		expect(fake.verbs()).not.toContain("fill");
		expect(requestsOf("unmask")).toHaveLength(1);
	});

	test("an unmask that gets no answer stops with sign-in-needed", async () => {
		fake.swallowNext("unmask");
		const { result: printed } = await run();

		expect(printed.reason).toBe("sign-in-needed");
		expect(fake.verbs()).not.toContain("fill");
	});

	test("a signIn step that fails after the grant is followed by one unmask --off", async () => {
		fake.failNext("fill", "Something broke.");
		const { result: printed } = await run();

		expect(printed.status).toBe("stopped");
		expect(requestsOf("unmask").map((entry) => entry.minutes ?? entry.off)).toEqual([5, true]);
	});

	test("a sign-in that does not take stops with sign-in-needed", async () => {
		recipeWith((recipe) => {
			signInRecipe(recipe);
			recipe.signedIn = "#never-there";
		});
		const { result: printed } = await run();

		expect(printed.reason).toBe("sign-in-needed");
	});
});

describe("navigation guards", () => {
	test("a click that lands on another origin stops with off-site before any later step", async () => {
		arm({ offSiteOn: "cart" });
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "off-site" });
		expect(requestsOf("count").map((entry) => entry.target)).not.toContain("#checkout");
		expect(requestsOf("click").map((entry) => entry.target)).not.toContain("#checkout");
	});

	test("a page that starts with an open step runs it first, then checks stopIf on the new page", async () => {
		arm({ promptOn: "checkout" });
		recipeWith((recipe) => {
			recipe.pages.splice(1, 1, {
				name: "cart",
				steps: [
					{ name: "Checkout page", verb: "open", url: `${FAKE_ORIGIN}/checkout` },
					{ name: "Terms", verb: "check", target: "#terms" },
				],
			});
		});
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "stopped", reason: "blocked", step: "Security code prompt" });
		expect(requestsOf("check")).toHaveLength(0);
	});
});

describe("ending the unmask", () => {
	beforeEach(() => {
		arm({ signedIn: false });
		recipeWith(signInRecipe);
	});

	test("an unmask --off that fails ends the run with unmask-not-ended and an alert", async () => {
		fake.failNext("unmask", "Boom.", 1);
		const { code, result: printed } = await run();

		expect(code).toBe(3);
		expect(printed).toMatchObject({ status: "stopped", reason: "unmask-not-ended" });
		expect(phoneCalls).toHaveLength(1);
		expect(phoneCalls[0]?.input).toContain("unmask-not-ended");
	});

	test("an unmask --off that meets Stop ends the run with stopped-by-human and sends nothing after it", async () => {
		fake.failNext("unmask", STOPPED_TEXT, 1);
		const { printed } = await run().then((done) => ({ printed: done.result }));

		expect(printed).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		expect(fake.verbs().at(-1)).toBe("unmask");
	});
});

describe("origins", () => {
	test("a recipe with two origins opens the second origin once in the prepare phase, then the item again", async () => {
		recipeWith((recipe) => {
			recipe.origins.push("https://other.example.test");
		});
		await run();

		const opens = requestsOf("open").map((entry) => entry.url);
		expect(opens.filter((url) => url === "https://other.example.test/")).toHaveLength(1);
		expect(opens.slice(0, 3)).toEqual([ITEM, "https://other.example.test/", ITEM]);
		expect(requestsOf("selection")).toHaveLength(2);
	});

	test("a recipe with one origin visits no other origin", async () => {
		await run();

		expect(requestsOf("open")).toHaveLength(1);
	});
});

describe("alerts", () => {
	test("the alert text for at-review is fixed, holds no URL and goes to both channels", async () => {
		await run();

		expect(phoneCalls).toHaveLength(1);
		expect(phoneCalls[0]?.command.slice(-4)).toEqual(["phone", "text", ALERT_TO, "-"]);
		expect(phoneCalls[0]?.input).toBe(AT_REVIEW_TEXT);
		expect(notices).toEqual([{ title: "dg snipe", body: AT_REVIEW_TEXT }]);
		expect(AT_REVIEW_TEXT).not.toMatch(/https?:/);
	});

	test("no alert_to gives alert off", async () => {
		setAlertTo(undefined);
		const { result: printed } = await run();

		expect(printed.alert).toBe("off");
		expect(printed.notice).toBe("sent");
		expect(phoneCalls).toHaveLength(0);
		expect(err.join("\n")).not.toContain("the alert was not sent");
	});

	test("a phone command that exits 1 gives alert failed, keeps the status and the exit code, and says so on stderr", async () => {
		phoneStatus = 1;
		const { code, result: printed } = await run();

		expect(code).toBe(0);
		expect(printed).toMatchObject({ status: "at-review", alert: "failed" });
		expect(err).toContain("snipe: the alert was not sent");
	});

	test("a notice that fails keeps the status and says so on stderr; a notice that is off prints no line", async () => {
		noticeResult = "failed";
		const failed = await run();
		expect(failed.result).toMatchObject({ status: "at-review", notice: "failed" });
		expect(failed.code).toBe(0);
		expect(err).toContain("snipe: the desktop notice was not sent");

		err = [];
		noticeResult = "off";
		arm();
		const off = await run();
		expect(off.result.notice).toBe("off");
		expect(err.join("\n")).not.toContain("desktop notice");
	});

	test("the notice sender gets one call with the title and the same text as the phone alert", async () => {
		await run();

		expect(notices).toHaveLength(1);
		expect(notices[0]).toEqual({ title: "dg snipe", body: phoneCalls[0]?.input as string });
	});

	test("a bad alert_to is refused at load with its message and no request", async () => {
		setAlertTo("bad value");
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()));

		expect(message).toBe("plugins.snipe.settings.alert_to must be a phone target such as +<handle>.");
		expect(fake.requests()).toHaveLength(0);
	});

	test("a dry run with a bad alert_to does not read it", async () => {
		setAlertTo("bad value");
		const { result: printed } = await run({ stopAtReview: undefined, dryRun: true });

		expect(printed.status).toBe("dry-run-passed");
	});
});

describe("secrets and redaction", () => {
	test("the stored password never appears in output, alerts, requests or the state file", async () => {
		arm({ signedIn: false });
		recipeWith(signInRecipe);
		await run();

		expect(everythingPrinted()).not.toContain(FAKE_PASSWORD);
	});

	test("a total label such as $1,234.50 passes the CLI redaction unchanged", async () => {
		arm({ total: "$1,234.50" });
		const { result: printed } = await run();

		expect(printed).toMatchObject({ status: "at-review", total: "1234.50" });
	});

	test("an order number label passes the CLI redaction unchanged", async () => {
		const driver = createDriver({ ext: fake.deps, sleep: clock.sleep });
		await driver.send("open", [`${FAKE_ORIGIN}/confirmation`]);

		const number = parseCount((await driver.send("count", ["#order-number"])).text);
		const ref = parseCount((await driver.send("count", ["#order-ref"])).text);

		expect(number.label).toBe("Order number 1004522");
		expect(ref.label).toBe("Order A1B2C3D4E5");
	});
});
