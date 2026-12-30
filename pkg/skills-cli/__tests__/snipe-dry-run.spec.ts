import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { runSnipe } from "../src/snipe";
import { type Recipe } from "../src/snipe/recipe";
import { readState, saveRecipe, withRunLock } from "../src/snipe/store";
import {
	type FakeClock,
	type FakeExt,
	REQUEST_MS,
	LAST_TAB_TEXT,
	STOPPED_TEXT,
	type TempHome,
	checkFlow,
	fakeClock,
	fakeExt,
	tempHome,
	validRecipe,
} from "./snipe-fixtures";
import { type ShopState, newShopState } from "./snipe-shop";

const ITEM = "http://127.0.0.1:4173/item";
const KEYS = [
	"run",
	"shop",
	"item",
	"mode",
	"status",
	"reason",
	"page",
	"step",
	"steps",
	"total",
	"maxTotal",
	"at",
	"startsIn",
	"leadOk",
	"startedAt",
	"firedAt",
	"endedAt",
	"alert",
	"notice",
	"useNotice",
];

let home: TempHome;
let clock: FakeClock;
let fake: FakeExt;
let out: string[];
let err: string[];
let order: string[];

beforeEach(() => {
	home = tempHome();
	clock = fakeClock();
	out = [];
	err = [];
	order = [];
	arm();
	saveRecipe(home.paths, validRecipe());
});

const DRY_RUN_VERBS = ["open", "current", "selection", "count"];

afterEach(() => {
	try {
		checkFlow(fake);
		const outside = fake.verbs().filter((verb) => !DRY_RUN_VERBS.includes(verb));
		if (outside.length > 0) throw new Error(`A dry run sent ${outside.join(", ")}.`);
		if (fake.buyPosts() > 0 || fake.state.orders > 0) throw new Error("A dry run bought.");
		if (fake.state.cart > 0) throw new Error("A dry run changed the cart.");
	} finally {
		fake.dispose();
		home.cleanup();
	}
});

function arm(state: Partial<ShopState> = {}): void {
	fake?.dispose();
	fake = fakeExt(newShopState(state), { clock });
}

function deps(connect = fake.deps.connect) {
	return {
		env: home.env,
		paths: home.paths,
		write: (text: string) => void out.push(text),
		log: (line: string) => void err.push(line),
		now: clock.now,
		sleep: clock.sleep,
		assertExtension: () => void order.push(`assert@${fake.requests().length}`),
		ext: { ...fake.deps, connect },
	};
}

const flags = (extra: Record<string, unknown> = {}) => ({ ext: true, item: ITEM, dryRun: true, ...extra });
const result = () => JSON.parse(out.join("")) as Record<string, any>;

async function dryRun(extra: Record<string, unknown> = {}, connect?: FakeExt["deps"]["connect"]) {
	const code = await runSnipe("run", ["fake-shop"], flags(extra), deps(connect));
	return { code, result: result() };
}

async function refused(run: () => Promise<unknown>, exitCode = 1): Promise<string> {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		expect((error as DgCliError).exitCode).toBe(exitCode);
		return (error as Error).message;
	}
	throw new Error("the command did not fail");
}

const recipeWith = (change: (recipe: Recipe) => void) => {
	const recipe = validRecipe();
	change(recipe);
	saveRecipe(home.paths, recipe);
};

describe("dg snipe run --dry-run output", () => {
	test("prints one JSON object with the keys of the plan", async () => {
		const { code, result: printed } = await dryRun();

		expect(code).toBe(0);
		expect(out).toHaveLength(1);
		expect(out[0]?.endsWith("\n")).toBe(true);
		expect(Object.keys(printed)).toEqual(KEYS);
		expect(printed).toMatchObject({
			shop: "fake-shop",
			item: ITEM,
			mode: "dry-run",
			status: "dry-run-passed",
			reason: null,
			page: null,
			step: null,
			total: null,
			maxTotal: null,
			at: null,
			startsIn: null,
			leadOk: null,
			firedAt: null,
			alert: null,
			notice: null,
		});
		expect(printed.run).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(printed.startedAt).toBe("2027-01-15T12:00:00.000Z");
		expect(Date.parse(printed.endedAt)).toBeGreaterThan(Date.parse(printed.startedAt));
	});

	test("lists each step of the recipe with page, name, verb and result", async () => {
		const { result: printed } = await dryRun();

		expect(printed.steps).toEqual([
			{ page: "item", name: "Quantity", verb: "fill", result: "found" },
			{ page: "item", name: "Add to cart", verb: "click", result: "found" },
			{ page: "cart", name: "Checkout", verb: "click", result: "not-reached" },
			{ page: "checkout", name: "Terms", verb: "check", result: "not-reached" },
			{ page: "checkout", name: "Continue", verb: "click", result: "not-reached" },
		]);
	});

	test("an open step has no target and is not-reached", async () => {
		recipeWith((recipe) => {
			recipe.pages[0]?.steps.unshift({ name: "Home", verb: "open", url: "http://127.0.0.1:4173/item" });
		});
		const { result: printed } = await dryRun();

		expect(printed.status).toBe("dry-run-passed");
		expect(printed.steps[0]).toEqual({ page: "item", name: "Home", verb: "open", result: "not-reached" });
	});

	test("changes nothing: only open, current, selection and count go out, and the cart stays empty", async () => {
		await dryRun();

		expect(new Set(fake.verbs())).toEqual(new Set(["open", "current", "selection", "count"]));
		expect(fake.buyPosts()).toBe(0);
		expect(fake.state.cart).toBe(0);
		expect(fake.state.orders).toBe(0);
	});

	test("sends the sequence open, current, PHI probe, challenge check, sign-in count and step counts", async () => {
		await dryRun();

		expect(fake.verbs()).toEqual(["open", "current", "selection", "current", "count", "count", "count", "count"]);
		expect(fake.requests().map((entry) => (entry.request as { target?: string }).target ?? null).slice(4)).toEqual([
			expect.stringContaining("recaptcha"),
			"#account-menu",
			"#quantity",
			"#add-to-cart",
		]);
	});

	test("prints progress to stderr with the snipe prefix", async () => {
		await dryRun();

		expect(err.length).toBeGreaterThan(0);
		for (const line of err) expect(line.startsWith("snipe: ")).toBe(true);
	});

	test("prints the item with no query, and no line of output holds the query text", async () => {
		const { result: printed } = await dryRun({ item: `${ITEM}?variant=sku-7731&ref=abc#frag` });

		expect(printed.item).toBe(ITEM);
		for (const line of [...out, ...err]) {
			expect(line).not.toContain("sku-7731");
			expect(line).not.toContain("frag");
		}
		expect((fake.requests()[0]?.request as { url: string }).url).toBe(`${ITEM}?variant=sku-7731&ref=abc#frag`);
	});

	test("records no proof, sends no alert and leaves alert and notice null", async () => {
		const { result: printed } = await dryRun();

		expect(readState(home.paths).proofs).toEqual({});
		expect(printed.alert).toBeNull();
		expect(printed.notice).toBeNull();
	});
});

describe("dg snipe run --dry-run results", () => {
	test("a wrong target on the first page is missing-target and missing on that step", async () => {
		recipeWith((recipe) => {
			const step = recipe.pages[0]?.steps[1];
			if (step && step.verb !== "open") step.target = "#no-such-button";
		});
		const { code, result: printed } = await dryRun();

		expect(code).toBe(3);
		expect(printed).toMatchObject({ status: "dry-run-failed", reason: "missing-target", page: "item", step: "Add to cart" });
		expect(printed.steps[1].result).toBe("missing");
		expect(printed.steps[0].result).toBe("found");
	});

	test("a target with 2 matches is ambiguous", async () => {
		recipeWith((recipe) => {
			const step = recipe.pages[0]?.steps[1];
			if (step && step.verb !== "open") step.target = "button, a";
		});
		const { code, result: printed } = await dryRun();

		expect(code).toBe(3);
		expect(printed.steps[1].result).toBe("ambiguous");
		expect(printed.reason).toBe("missing-target");
	});

	test("a signed-out shop is sign-in-needed", async () => {
		arm({ signedIn: false });
		const { code, result: printed } = await dryRun();

		expect(code).toBe(3);
		expect(printed).toMatchObject({ status: "dry-run-failed", reason: "sign-in-needed", page: "item", step: "signedIn" });
		expect(printed.steps.slice(0, 2).map((step: { result: string }) => step.result)).toEqual(["found", "found"]);
	});

	test("a shop that sends the item to a challenge page is challenge, with no request after the check", async () => {
		arm({ captchaOn: "item" });
		const { code, result: printed } = await dryRun();

		expect(code).toBe(3);
		expect(printed.reason).toBe("challenge");
		expect(fake.verbs()).toEqual(["open", "current", "selection", "current"]);
	});

	test("a challenge element on a page with a plain title is challenge", async () => {
		const { result: printed } = await dryRun({ item: "http://127.0.0.1:4173/embedded-check" });

		expect(printed.reason).toBe("challenge");
		expect(fake.verbs()).toEqual(["open", "current", "selection", "current", "count"]);
	});

	test("a page titled Waiting room is challenge", async () => {
		const { result: printed } = await dryRun({ item: "http://127.0.0.1:4173/wait" });

		expect(printed.reason).toBe("challenge");
		expect(fake.verbs().at(-1)).toBe("current");
	});

	test("a rate limit page is challenge", async () => {
		arm({ rateLimited: true });
		expect((await dryRun()).result.reason).toBe("challenge");
	});

	test("a shop that sends the item to another origin is off-site", async () => {
		arm({ offSite: true });
		const { code, result: printed } = await dryRun();

		expect(code).toBe(3);
		expect(printed.reason).toBe("off-site");
		expect(new Set(fake.verbs())).toEqual(new Set(["open", "current"]));
	});

	test("an open that the tab shows late waits for the item page and passes", async () => {
		fake.leave("https://other.example.test/before");
		fake.lagOpen(8);
		const { code, result: printed } = await dryRun();

		expect(code).toBe(0);
		expect(printed.status).toBe("dry-run-passed");
	});

	test("a tab that is not on a web page is off-site", async () => {
		const { result: printed } = await dryRun({}, async () => {
			const client = await fake.deps.connect();
			return {
				...client,
				request: async (...args: Parameters<typeof client.request>) => {
					const reply = await client.request(...args);
					return args[0].request.verb === "current" ? { ...reply, data: { text: "### Page\n- Page URL: (browser page)" } } : reply;
				},
				send: client.send,
				postAsset: client.postAsset,
				close: client.close,
			};
		});

		expect(printed.reason).toBe("off-site");
		expect(new Set(fake.verbs())).toEqual(new Set(["open", "current"]));
	});

	test("a PHI site is phi-site and no count request goes out", async () => {
		fake.phi();
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("phi-site");
		expect(fake.verbs()).not.toContain("count");
	});

	test("a Stop click is stopped-by-human and no later request goes out", async () => {
		fake.stop();
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("stopped-by-human");
		expect(fake.requests()).toHaveLength(1);
	});

	test("a Stop click in the middle of a run ends it at that request", async () => {
		fake.failNext("count", STOPPED_TEXT, 2);
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("stopped-by-human");
		expect(printed).toMatchObject({ page: "item", step: "Quantity" });
		expect(fake.verbs().filter((verb) => verb === "count")).toHaveLength(3);
		expect(fake.verbs().at(-1)).toBe("count");
	});

	test("a closed last tab ends the run as stopped-by-human", async () => {
		fake.failNext("count", LAST_TAB_TEXT, 2);
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("stopped-by-human");
		expect(fake.verbs().filter((verb) => verb === "count")).toHaveLength(3);
	});

	test("a denied site is site-not-allowed", async () => {
		fake.denySite();
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("site-not-allowed");
		expect(fake.requests()).toHaveLength(1);
	});

	test("a connect that throws is no-session", async () => {
		const { code, result: printed } = await dryRun({}, async () => {
			throw new Error("connection refused");
		});

		expect(code).toBe(3);
		expect(printed.reason).toBe("no-session");
	});

	test("a count with no reply is browser-timeout after 5 s of fake time, and the fake gets a cancel frame", async () => {
		fake.swallowNext("count");
		const { result: printed } = await dryRun();

		expect(printed.reason).toBe("browser-timeout");
		expect(clock.elapsed()).toBe(4 * REQUEST_MS + 5000);
		expect(fake.cancels()).toBe(1);
		expect(fake.verbs().at(-1)).toBe("count");
	});

	test("a count reply that cannot be read is browser-error", async () => {
		const { result: printed } = await dryRun({}, async () => {
			const client = await fake.deps.connect();
			return {
				...client,
				request: async (...args: Parameters<typeof client.request>) => {
					const reply = await client.request(...args);
					return args[0].request.verb === "count" ? { ...reply, data: { text: "garbled" } } : reply;
				},
				send: client.send,
				postAsset: client.postAsset,
				close: client.close,
			};
		});

		expect(printed.reason).toBe("browser-error");
	});

	test("a terminal reply in the middle leaves the later steps not-reached", async () => {
		fake.failNext("count", "Something new happened.", 3);
		const { result: printed } = await dryRun();

		expect(printed).toMatchObject({ reason: "browser-error", page: "item", step: "Add to cart" });
		expect(printed.steps.map((step: { result: string }) => step.result)).toEqual(["found", "not-reached", "not-reached", "not-reached", "not-reached"]);
		expect(fake.verbs().filter((verb) => verb === "count")).toHaveLength(4);
	});
});

describe("dg snipe run --dry-run timing", () => {
	test("--at 10 minutes ahead prints startsIn near 600 and leadOk true, and the clock moves only by request times", async () => {
		const at = new Date(clock.now().getTime() + 600_000).toISOString().replace(".000", "");
		const { result: printed } = await dryRun({ at });

		expect(printed.startsIn).toBeGreaterThanOrEqual(599);
		expect(printed.startsIn).toBeLessThanOrEqual(600);
		expect(printed.leadOk).toBe(true);
		expect(printed.at).toBe(new Date(at).toISOString());
		expect(clock.elapsed()).toBeLessThanOrEqual(fake.requests().length * REQUEST_MS);
	});

	test("--at 60 seconds ahead prints leadOk false", async () => {
		const at = new Date(clock.now().getTime() + 60_000).toISOString().replace(".000", "");
		const { result: printed } = await dryRun({ at });

		expect(printed.startsIn).toBeLessThanOrEqual(60);
		expect(printed.leadOk).toBe(false);
	});

	test("--at with an offset is read as that moment", async () => {
		const { result: printed } = await dryRun({ at: "2027-01-15T07:20:00-05:00" });

		expect(printed.startsIn).toBe(1200);
		expect(printed.at).toBe("2027-01-15T12:20:00.000Z");
	});

	test("--max-total is printed as given", async () => {
		expect((await dryRun({ maxTotal: "249.99" })).result.maxTotal).toBe("249.99");
	});
});

describe("dg snipe run refusals", () => {
	const zeroRequests = () => expect(fake.requests()).toHaveLength(0);

	test("without --ext it exits 1 with its message and makes no request", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ ext: undefined }), deps()));

		expect(message).toBe("dg snipe run drives your real browser. Pass --ext.");
		zeroRequests();
		expect(order).toEqual([]);
	});

	test("with --ext it calls assertExtensionInstalled before any request", async () => {
		await dryRun();

		expect(order).toEqual(["assert@0"]);
	});

	test("a CLI-only install is refused before any request", async () => {
		const message = await refused(() =>
			runSnipe("run", ["fake-shop"], flags(), {
				...deps(),
				assertExtension: (subject: string) => {
					throw new DgCliError(`${subject} needs the dg-ai-extension.`);
				},
			}),
		);

		expect(message).toBe("dg snipe run needs the dg-ai-extension.");
		zeroRequests();
	});

	test("--dry-run with --stop-at-review exits 1", async () => {
		const message = await refused(() => runSnipe("run", ["fake-shop"], flags({ stopAtReview: true }), deps()));

		expect(message).toBe("Use --dry-run or --stop-at-review, not both.");
		zeroRequests();
	});

	test.each([
		["a bad --at", { at: "tomorrow" }, "--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00."],
		["an --at with no offset", { at: "2027-01-15T18:00:00" }, "--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00."],
		["an --at that is not a date", { at: "2027-13-45T18:00:00Z" }, "--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00."],
		["a past --at", { at: "2027-01-15T11:59:59Z" }, "--at is in the past."],
		["a bad --max-total", { maxTotal: "$250" }, "--max-total needs a plain amount such as 250 or 249.99."],
		["a --max-total with 3 decimals", { maxTotal: "1.234" }, "--max-total needs a plain amount such as 250 or 249.99."],
		["a --find of spaces", { find: "    " }, "--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens."],
		["a --find with one letter and spaces", { find: "  a  " }, "--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens."],
		["an --item on another origin", { item: "https://other.example.test/item" }, "--item is not on a site of the fake-shop recipe."],
		["an --item that is not a URL", { item: "item" }, "--item is not on a site of the fake-shop recipe."],
		["an http --item on a public host", { item: "http://shop.example.test/item" }, "--item is not on a site of the fake-shop recipe."],
	])("%s exits 1 with its message and makes no request", async (_name, extra, expected) => {
		expect(await refused(() => runSnipe("run", ["fake-shop"], flags(extra), deps()))).toBe(expected);
		zeroRequests();
	});

	test("an unknown shop exits 1", async () => {
		expect(await refused(() => runSnipe("run", ["other-shop"], flags(), deps()))).toBe("No recipe is saved for other-shop.");
		zeroRequests();
	});

	test("an origin in pw.phi_sites exits 1 and the fake records zero requests", async () => {
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, '[pw]\nphi_sites = ["http://127.0.0.1:4173"]\n');

		expect(await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()))).toBe(
			"http://127.0.0.1:4173 is in pw.phi_sites. dg snipe does not run on a PHI site.",
		);
		zeroRequests();
	});

	test("a second run while the run lock is held exits 2", async () => {
		await withRunLock(home.paths, async () => {
			expect(await refused(() => runSnipe("run", ["fake-shop"], flags(), deps()), 2)).toBe("Another dg snipe run is active.");
		});

		zeroRequests();
		expect((await dryRun()).code).toBe(0);
	}, 20_000);

	test("an error inside a run is not read as a held lock", async () => {
		const error = await refused(
			() =>
				runSnipe("run", ["fake-shop"], flags(), {
					...deps(),
					now: () => {
						throw new DgCliError("clock broke");
					},
				}),
		);

		expect(error).toBe("clock broke");
	});
});
