import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DgCliError } from "@dg/common";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { runSnipe } from "../src/snipe";
import { DRIVER_VERBS } from "../src/snipe/driver";
import type { Recipe } from "../src/snipe/recipe";
import { saveRecipe } from "../src/snipe/store";
import {
	DENIED_TEXT,
	FAKE_ORIGIN,
	type FakeClock,
	type FakeExt,
	type TempHome,
	checkFlow,
	fakeClock,
	fakeExt,
	tempHome,
	validRecipe,
} from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = `${FAKE_ORIGIN}/item`;
const LIST = `${FAKE_ORIGIN}/new`;
const ALERT_TO = "+example-handle";
const START = Date.parse("2027-01-15T12:00:00Z");
const TEN_MINUTES = 600_000;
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
let hooks: Array<(elapsed: number) => void>;

beforeEach(() => {
	home = tempHome();
	clock = fakeClock();
	out = [];
	err = [];
	phoneCalls = [];
	phoneStatus = 0;
	notices = [];
	noticeResult = "sent";
	hooks = [];
	arm();
	saveRecipe(home.paths, validRecipe());
	setAlertTo(ALERT_TO);
});

afterEach(() => {
	try {
		checkFlow(fake);
		const outside = fake.verbs().filter((verb) => !(DRIVER_VERBS as readonly string[]).includes(verb));
		expect(outside).toEqual([]);
		expect(fake.buyPosts()).toBe(0);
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

const iso = (offsetMs: number): string => new Date(START + offsetMs).toISOString().replace(".000Z", "Z");
const abs = (offsetMs: number): number => START + offsetMs;

function deps(random: () => number = () => 0.5, skew: () => number = () => 0) {
	return {
		env: home.env,
		paths: home.paths,
		write: (text: string) => void out.push(text),
		log: (line: string) => void err.push(line),
		now: () => new Date(clock.now().getTime() + skew()),
		sleep: (ms: number, signal?: AbortSignal) => {
			for (const hook of hooks) hook(clock.elapsed());
			return clock.sleep(ms, signal);
		},
		random,
		assertExtension: () => {},
		ext: { ...fake.deps },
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

const flags = (extra: Record<string, unknown> = {}) => ({ ext: true, item: ITEM, stopAtReview: true, at: iso(TEN_MINUTES), ...extra });

async function run(extra: Record<string, unknown> = {}, random: () => number = () => 0.5, skew: () => number = () => 0) {
	out = [];
	const code = await runSnipe("run", ["fake-shop"], flags(extra), deps(random, skew));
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

const recipeWith = (change: (recipe: Recipe) => void) => {
	const recipe = validRecipe();
	change(recipe);
	saveRecipe(home.paths, recipe);
};

const addToCartFirst = (recipe: Recipe) => {
	recipe.pages[0] = { name: "item", steps: [{ name: "Add to cart", verb: "click", target: "#add-to-cart" }] };
};

const requestsOf = (verb: string) => fake.requests().filter((entry) => entry.verb === verb);
const reloadTimes = () => requestsOf("reload").map((entry) => entry.at);
const atOrAfter = (offsetMs: number) => fake.requests().filter((entry) => entry.at >= offsetMs);

describe("timing of the first watch request", () => {
	test.each([0, 0.5, 0.999])("is at the time and less than 5 ms after it for random %p", async (value) => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		const { result } = await run({}, () => value);

		const first = atOrAfter(TEN_MINUTES)[0];
		expect(first?.at).toBeGreaterThanOrEqual(TEN_MINUTES);
		expect(first?.at).toBeLessThan(TEN_MINUTES + 5);
		expect(result.status).toBe("at-review");
	});

	test("the wait after the last prepare phase has no request until one page check 5 s before the time", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		await run();

		expect(fake.requests().filter((entry) => entry.at > TEN_MINUTES - 119_000 && entry.at < TEN_MINUTES - 5_000)).toEqual([]);
		expect(fake.requests().filter((entry) => entry.at >= TEN_MINUTES - 5_000 && entry.at < TEN_MINUTES).map((entry) => entry.verb)).toEqual(["current", "count", "snapshot", "count"]);
	});

	test("the result has at, firedAt and endedAt, and firedAt is at or after at", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		const { result } = await run();

		expect(Date.parse(result.at)).toBe(abs(TEN_MINUTES));
		expect(Date.parse(result.firedAt)).toBeGreaterThanOrEqual(abs(TEN_MINUTES));
		expect(Date.parse(result.endedAt)).toBeGreaterThanOrEqual(Date.parse(result.firedAt));
	});
});

describe("reloads", () => {
	beforeEach(() => {
		arm({ releaseAt: abs(TEN_MINUTES) + 10 * 60_000 });
	});

	test.each([0, 0.5, 0.999])("no gap is under 4000 ms and at most 25 reloads are sent for random %p", async (value) => {
		await run({}, () => value);

		const times = reloadTimes();
		expect(times.length).toBeLessThanOrEqual(25);
		for (let index = 1; index < times.length; index++) expect((times[index] as number) - (times[index - 1] as number)).toBeGreaterThanOrEqual(4000);
	});

	test.each([0, 0.5, 0.999])("the first reload has the time of the first watch request for random %p", async (value) => {
		await run({}, () => value);

		expect(reloadTimes()[0]).toBe(atOrAfter(TEN_MINUTES)[0]?.at as number);
	});

	test.each([
		[0, 4000, 4500],
		[0.5, 5000, 5500],
		[0.999, 5998, 6500],
	])("with random %p the second reload comes %p to %p ms after the first", async (value, low, high) => {
		await run({}, () => value);

		const [first, second] = reloadTimes() as [number, number];
		expect(second - first).toBeGreaterThanOrEqual(low);
		expect(second - first).toBeLessThanOrEqual(high);
	});

	test("an item that never shows ends not-released 120 s after the time with 25 reloads and counts after the last one", async () => {
		const { code, result } = await run({}, () => 0);

		expect(code).toBe(3);
		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(requestsOf("reload")).toHaveLength(25);
		const last = reloadTimes().at(-1) as number;
		expect(requestsOf("count").some((entry) => entry.at > last + 5000)).toBe(true);
		expect(Date.parse(result.endedAt) - abs(TEN_MINUTES)).toBeGreaterThanOrEqual(120_000);
		expect(Date.parse(result.endedAt) - abs(TEN_MINUTES)).toBeLessThan(121_000);
		expect(phoneCalls.at(-1)?.input).toContain("not-released");
	});

	test("a spec whose random throws passes when drop.reload is false", async () => {
		arm({});
		recipeWith((recipe) => {
			recipe.drop = { reload: false };
		});
		const { result } = await run({}, () => {
			throw new Error("random must not be read");
		});

		expect(result.status).toBe("at-review");
		expect(requestsOf("reload")).toHaveLength(0);
	});

	test("page checks that run past the end of the watch window send no click", async () => {
		recipeWith(addToCartFirst);
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		const late = () => (requestsOf("count").some((entry) => String((entry.request as { target?: string }).target).startsWith(":is(#add-to-cart)")) ? 125_000 : 0);
		const { result } = await run({}, () => 0.5, late);

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a sold out item stops with not-released", async () => {
		arm({ soldOut: true });
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
	});

	test("a rate limit page after a reload stops with challenge and no later reload is sent", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 10 * 60_000, rateLimitAt: abs(TEN_MINUTES) + 6000 });
		const { result } = await run({}, () => 0);

		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		const last = reloadTimes().at(-1) as number;
		expect(fake.requests().filter((entry) => entry.at > last + 1000 && entry.verb === "reload")).toEqual([]);
		expect(requestsOf("reload").length).toBeLessThan(5);
	});

	test("a redirect to another origin after a reload stops with off-site", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 10 * 60_000, offSiteAt: abs(TEN_MINUTES) + 6000 });
		const { result } = await run({}, () => 0);

		expect(result).toMatchObject({ status: "stopped", reason: "off-site" });
	});
});

describe("release", () => {
	test("an item released 1.2 s after the time is added to the cart 1.2 s to 2 s after the time", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 1200, selfUpdating: true });
		const { result } = await run();

		const click = requestsOf("click").find((entry) => (entry.request as { target?: string }).target === "#add-to-cart");
		expect(click?.at).toBeGreaterThanOrEqual(TEN_MINUTES + 1200);
		expect(click?.at).toBeLessThanOrEqual(TEN_MINUTES + 2000);
		expect(result.status).toBe("at-review");
	});

	test("a button that is disabled until 2 s after the time gives disabled replies, then exactly 1 item in the cart", async () => {
		arm({ disabledUntil: abs(TEN_MINUTES) + 2000, selfUpdating: true });
		recipeWith(addToCartFirst);
		const { result } = await run();

		expect(result.status).toBe("at-review");
		expect(fake.state.cart).toBe(1);
		const clicks = requestsOf("click").filter((entry) => (entry.request as { target?: string }).target === "#add-to-cart");
		expect(clicks.length).toBeGreaterThan(1);
		expect(clicks[0]?.at).toBeGreaterThanOrEqual(TEN_MINUTES);
		expect(clicks.at(-1)?.at).toBeGreaterThanOrEqual(TEN_MINUTES + 2000);
		expect(clicks.at(-1)?.at).toBeLessThanOrEqual(TEN_MINUTES + 2500);
	});

	test("with drop.reload false the run sends zero reload requests", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 1200, selfUpdating: true });
		recipeWith((recipe) => {
			recipe.drop = { reload: false };
		});
		await run();

		expect(requestsOf("reload")).toHaveLength(0);
	});
});

describe("a page that changes during a wait", () => {
	const quiet = (recipe: Recipe) => {
		recipe.drop = { reload: false };
	};
	const leaveAt = (target: string, at: number) => {
		let left = false;
		hooks.push((elapsed) => {
			if (left || elapsed < at) return;
			left = true;
			fake.leave(target);
		});
	};

	test.each([
		["a waiting room", `${FAKE_ORIGIN}/wait`, "challenge"],
		["a bot check", `${FAKE_ORIGIN}/captcha`, "challenge"],
		["another origin", "https://other.example.test/item", "off-site"],
	])("%s that replaces the unreleased item page stops the watch within 3 s", async (_, target, reason) => {
		arm({ releaseAt: abs(TEN_MINUTES) + 10 * 60_000 });
		recipeWith(quiet);
		leaveAt(target, TEN_MINUTES + 10_000);
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason });
		expect(Date.parse(result.endedAt)).toBeLessThan(abs(TEN_MINUTES) + 13_000);
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a waiting room that shows during the armed wait stops the run before the first reload", async () => {
		let left = false;
		hooks.push((elapsed) => {
			if (left || elapsed < TEN_MINUTES - 100_000) return;
			left = true;
			fake.leave(`${FAKE_ORIGIN}/wait`);
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "challenge" });
		expect(requestsOf("reload")).toHaveLength(0);
	});

	test("a retried step is not sent again on a page of another origin", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) });
		recipeWith((recipe) => {
			recipe.pages[2]?.steps.splice(1, 0, { name: "Note", verb: "fill", target: "#other-field", value: "none" });
		});
		let left = false;
		hooks.push(() => {
			if (left || requestsOf("fill").length < 2) return;
			left = true;
			fake.leave("https://other.example.test/item");
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "off-site", step: "Note" });
		expect(requestsOf("fill").filter((entry) => (entry.request as { target?: string }).target === "#other-field")).toHaveLength(1);
	});
});

describe("phases", () => {
	test("a start 10 minutes ahead prepares twice and a start 60 s ahead prepares once", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		await run();
		expect(requestsOf("selection")).toHaveLength(2);

		const soon = Math.ceil(clock.elapsed() / 1000) * 1000 + 60_000;
		arm({ releaseAt: abs(soon) + 500 });
		await run({ at: iso(soon) });
		const after = requestsOf("selection");
		expect(after).toHaveLength(1);
	});

	test("the armed alert goes out on both channels before the wait", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		await run();

		expect(phoneCalls[0]?.input).toBe(`snipe fake-shop: armed for ${iso(TEN_MINUTES)}`);
		expect(notices[0]?.body).toBe(`snipe fake-shop: armed for ${iso(TEN_MINUTES)}`);
		expect(err).toContain("snipe: armed");
		expect(err).toContain("snipe: preparing");
		expect(err).toContain("snipe: watching");
		expect(err.some((line) => line.startsWith("snipe: waiting until "))).toBe(true);
		expect(err).toContain("snipe: page item");
	});

	test("an armed alert whose phone result is failed stops with alert-failed before the time and sends no watch request", async () => {
		phoneStatus = 1;
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "alert-failed" });
		expect(clock.elapsed()).toBeLessThan(TEN_MINUTES);
		expect(atOrAfter(TEN_MINUTES)).toEqual([]);
	});

	test.each(["failed", "off"] as const)("an armed alert with the phone result sent and the notice result %s does not stop the run", async (value) => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		noticeResult = value;
		const { result } = await run();

		expect(result.status).toBe("at-review");
	});

	test("a clock that jumps to 121 s after the time during the wait stops with not-released and no watch request", async () => {
		let skew = 0;
		hooks.push((elapsed) => {
			if (elapsed >= TEN_MINUTES - 3000) skew = 125_000;
		});
		const { result } = await run({}, () => 0.5, () => skew);

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(atOrAfter(TEN_MINUTES)).toEqual([]);
	});

	test("stop during the watch stops with stopped-by-human and no later request", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 600_000 });
		hooks.push((elapsed) => {
			if (elapsed >= TEN_MINUTES + 1000) fake.stop();
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "stopped-by-human" });
		const stopped = fake.requests().at(-1)?.at as number;
		expect(stopped).toBeLessThan(TEN_MINUTES + 2000);
	});

	test("a sign-in that the second prepare phase finds lost, with no signIn in the recipe, stops with sign-in-needed before the time", async () => {
		recipeWith((recipe) => {
			recipe.signIn = undefined;
		});
		hooks.push((elapsed) => {
			if (elapsed >= 60_000) fake.state.signedIn = false;
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "sign-in-needed" });
		expect(clock.elapsed()).toBeLessThan(TEN_MINUTES);
		expect(atOrAfter(TEN_MINUTES)).toEqual([]);
	});

	test("with no alert_to a timed run arms on the desktop notice alone", async () => {
		setAlertTo(undefined);
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		const { result } = await run();

		expect(result).toMatchObject({ status: "at-review", alert: "off", notice: "sent" });
		expect(notices[0]?.body).toBe(`snipe fake-shop: armed for ${iso(TEN_MINUTES)}`);
		expect(phoneCalls).toHaveLength(0);
	});

	test.each(["failed", "off"] as const)("with no alert_to and the notice result %s a timed run stops with alert-failed", async (value) => {
		setAlertTo(undefined);
		noticeResult = value;
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "alert-failed" });
	});

	test("a dry run with --at returns with no wait, no alert and no notice", async () => {
		const { code, result } = await run({ stopAtReview: undefined, dryRun: true });

		expect(code).toBe(0);
		expect(result.status).toBe("dry-run-passed");
		expect(clock.elapsed()).toBeLessThan(5000);
		expect(phoneCalls).toHaveLength(0);
		expect(notices).toHaveLength(0);
	});
});

describe("timed unmask", () => {
	beforeEach(() => {
		recipeWith((recipe) => {
			recipe.signIn = [
				{ name: "Sign in page", verb: "open", url: `${FAKE_ORIGIN}/sign-in` },
				{ name: "Email", verb: "fill", target: "#email", value: "buyer@example.test" },
				{ name: "Password", verb: "fill", target: "#sign-in-field", credential: "pw/shop.example.test/login" },
				{ name: "Sign in", verb: "click", target: "#sign-in" },
			];
		});
		arm({ signedIn: false, releaseAt: abs(TEN_MINUTES) - 60_000 });
	});

	test("the unmask of a sign-in credential is sent in the first prepare phase with --minutes 5 and ended after the fill", async () => {
		const { result } = await run();

		const grants = requestsOf("unmask");
		expect((grants[0]?.request as { minutes?: number }).minutes).toBe(5);
		expect(grants[0]?.at).toBeLessThan(TEN_MINUTES - 120_000);
		expect(result.status).toBe("at-review");
		expect(grants).toHaveLength(2);
		expect(grants.at(-1)?.request).toMatchObject({ off: true });
	});

	test.each([
		["group", false],
		["selected", false],
		["selected", true],
	] as const)("a %s that goes away during the sign-in ends the grant before the next try, signed in by then: %p", async (how, signedIn) => {
		const connect = fake.deps.connect;
		let lost = false;
		fake.deps.connect = async (...args) => {
			if (!lost && requestsOf("fill").length === 1) {
				lost = true;
				fake.loseTab(how);
				fake.state.signedIn = signedIn;
			}
			return connect(...args);
		};
		const { result } = await run();
		expect(lost).toBe(true);
		expect(result).toMatchObject({ status: "at-review" });
		expect(requestsOf("unmask").map((entry) => (entry.request as { off?: boolean }).off === true)).toEqual(signedIn ? [false, true] : [false, true, false, true]);
	});

	test("a denied unmask stops with sign-in-needed before the time and alerts the human", async () => {
		fake.failNext("unmask", DENY_UNMASK);
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "sign-in-needed" });
		expect(clock.elapsed()).toBeLessThan(TEN_MINUTES);
		expect(phoneCalls.at(-1)?.input).toContain("sign-in-needed");
	});

	test("a site that denies the agent ends the run before the time", async () => {
		fake.denySite();
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "site-not-allowed" });
		expect(DENIED_TEXT).toContain("Deny");
	});
});

describe("a tab that goes away", () => {
	const loseAt = (offsetMs: number, how: "group" | "selected") => {
		let lost = false;
		hooks.push((elapsed) => {
			if (lost || elapsed < offsetMs) return;
			lost = true;
			fake.loseTab(how);
		});
	};

	test.each([
		["group", 300_000],
		["selected", 300_000],
		["group", 60_000],
		["selected", 60_000],
		["group", 4_700],
		["selected", 2_000],
	] as const)("the %s that closes %d ms before the time is opened again before the time", async (how, before) => {
		recipeWith(addToCartFirst);
		loseAt(TEN_MINUTES - before, how);
		const { code, result } = await run();
		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(code).toBe(0);
		expect(fake.state.cart).toBe(1);
		expect(requestsOf("click").every((entry) => entry.at >= TEN_MINUTES)).toBe(true);
	});

	test("a tab that is gone at the start is opened by the run", async () => {
		fake.loseTab("selected");
		expect((await run()).code).toBe(0);
		expect(requestsOf("new")).toHaveLength(1);
	});

	test("a tab that goes away after the time stops the run with no more action", async () => {
		arm({ releaseAt: abs(TEN_MINUTES + 20_000) });
		loseAt(TEN_MINUTES + 8_000, "group");
		expect((await run()).result).toMatchObject({ status: "stopped", reason: "no-tab" });
		expect(fake.state.cart).toBe(0);
		expect(requestsOf("new")).toHaveLength(0);
	});
});

describe("refusals", () => {
	test("--at 24 hours ahead exits 1 with its message", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ at: iso(24 * 60 * 60 * 1000) }), deps()));

		expect(message).toBe("--at is more than 23 hours away. Start the run later.");
		expect(fake.requests()).toHaveLength(0);
	});

	test.each(["a", "x".repeat(81), "bad;name", "back\\slash", 'quote"s', "new\nline"])("--find %p is refused", async (find) => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ find, at: undefined }), deps()));

		expect(message).toBe("--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens.");
		expect(fake.requests()).toHaveLength(0);
	});
});

describe("--find", () => {
	const findTarget = (name: string) => `getByRole('link', { name: '${name}' })`;

	test("a timed run reloads the list, clicks the link one time and reaches the review page", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 1500 });
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "at-review", reason: "stop-at-review" });
		expect(requestsOf("reload").length).toBeGreaterThan(0);
		const clicks = requestsOf("click").filter((entry) => (entry.request as { target?: string }).target === "getByRole('link', { name: 'Item A', exact: true }).first()");
		expect(clicks).toHaveLength(1);
		expect(result.steps.find((step: { page: string }) => step.page === "find")).toMatchObject({ name: "Item A", result: "done" });
	});

	test("a name that never shows ends not-released after the last reload with no click", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 10 * 60_000 });
		const { result } = await run({ item: LIST, find: "Item A" }, () => 0);

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(requestsOf("click")).toHaveLength(0);
		expect(requestsOf("reload")).toHaveLength(25);
	});

	test("a link to another origin stops with origin-changed", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 1500, listOffSite: true });
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "origin-changed" });
	});

	test("an apostrophe in the name is escaped inside the quotes", async () => {
		const { result } = await run({ item: LIST, find: "Item A's", stopAtReview: undefined, dryRun: true });

		expect(result.status).toBe("dry-run-passed");
		const targets = requestsOf("count").map((entry) => (entry.request as { target?: string }).target);
		expect(targets).toContain("getByRole('link', { name: 'Item A\\'s' })");
	});

	test("a dry run counts the link one time, reports found or missing and sends no click", async () => {
		const found = await run({ item: LIST, find: "Item A", stopAtReview: undefined, dryRun: true, at: undefined });
		expect(found.result.steps.find((step: { page: string }) => step.page === "find")).toMatchObject({ result: "found" });
		expect(requestsOf("count").filter((entry) => (entry.request as { target?: string }).target === findTarget("Item A"))).toHaveLength(1);
		expect(requestsOf("click")).toHaveLength(0);

		arm({ releaseAt: abs(10 * 60_000) });
		const missing = await run({ item: LIST, find: "Item A", stopAtReview: undefined, dryRun: true, at: undefined });
		expect(missing.result.steps.find((step: { page: string }) => step.page === "find")).toMatchObject({ result: "missing" });
		expect(requestsOf("click")).toHaveLength(0);
	});

	test("a --find link that shows at the end of the watch window is not clicked after the window ends", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 119_700, selfUpdating: true });
		const { result } = await run({ item: LIST, find: "Item A" });

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(requestsOf("click")).toHaveLength(0);
	});
});

describe("the checks before the watched step and the watch window", () => {
	test("a stopIf prompt on the item page stops with blocked before the watched step is sent", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500, promptOn: "item" });
		recipeWith(addToCartFirst);
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "blocked", step: "Security code prompt" });
		expect(requestsOf("click")).toHaveLength(0);
		expect(fake.state.cart).toBe(0);
	});

	test("a first page that starts with open sends the open before the time and counts it", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 500 });
		recipeWith((recipe) => {
			recipe.pages[0] = {
				name: "item",
				steps: [
					{ name: "Open item", verb: "open", url: ITEM },
					{ name: "Add to cart", verb: "click", target: "#add-to-cart" },
				],
			};
		});
		const { result } = await run();

		expect(result.status).toBe("at-review");
		expect(result.steps.slice(0, 2).map((step: { result: string }) => step.result)).toEqual(["done", "done"]);
		const opens = requestsOf("open").filter((entry) => (entry.request as { url?: string }).url === ITEM);
		expect(opens).toHaveLength(3);
		expect(opens.at(-1)?.at).toBeLessThan(TEN_MINUTES);
		expect(fake.state.cart).toBe(1);
	});

	test("a first page of only open steps sends the open before the time and not again in the page loop", async () => {
		arm({ releaseAt: 0 });
		recipeWith((recipe) => {
			recipe.pages[0] = { name: "item", steps: [{ name: "Open item", verb: "open", url: ITEM }] };
			recipe.pages.splice(1, 0, { name: "add", steps: [{ name: "Add to cart", verb: "click", target: "#add-to-cart" }] });
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "at-review" });
		const opens = requestsOf("open").filter((entry) => (entry.request as { url?: string }).url === ITEM);
		expect(opens).toHaveLength(3);
		expect(result.steps[0]).toMatchObject({ name: "Open item", result: "done" });
	});

	test("an item that shows at the end of the watch window and is checked past it stops with not-released", async () => {
		arm({ releaseAt: abs(TEN_MINUTES) + 119_700, selfUpdating: true });
		recipeWith((recipe) => {
			addToCartFirst(recipe);
			recipe.drop = { reload: false };
			recipe.stopIf = ["a", "b", "c", "d"].map((name) => ({ name: `Prompt ${name}`, target: `#no-prompt-${name}` }));
		});
		const { result } = await run();

		expect(result).toMatchObject({ status: "stopped", reason: "not-released" });
		expect(requestsOf("click")).toHaveLength(0);
	});
});
