import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	DEADLINE_MS,
	DRIVER_VERBS,
	DIRECT_VERBS,
	type DriverVerb,
	createDriver,
	parseCount,
	parseCurrent,
	tabAddress,
} from "../src/snipe/driver";
import {
	DENIED_TEXT,
	type FakeClock,
	LAST_TAB_TEXT,
	type FakeExt,
	REQUEST_MS,
	checkFlow,
	fakeClock,
	fakeExt,
} from "./snipe-fixtures";
import { SHOP_ORIGIN, newShopState } from "./snipe-shop";

const ITEM = "http://127.0.0.1:4173/item";
let clock: FakeClock;
let fake: FakeExt;

beforeEach(() => {
	clock = fakeClock();
	fake = fakeExt(newShopState(), { clock });
});

afterEach(() => {
	try {
		checkFlow(fake);
	} finally {
		fake.dispose();
	}
});

const driver = (ext: Partial<FakeExt["deps"]> = {}) => createDriver({ ext: { ...fake.deps, ...ext }, sleep: clock.sleep });

describe("snipe driver of a direct run", () => {
	let own: FakeExt;
	beforeEach(() => void (own = fakeExt(newShopState(), { clock })));
	afterEach(() => own.dispose());
	const direct = () => createDriver({ ext: own.deps, sleep: clock.sleep, verbs: DIRECT_VERBS, shop: SHOP_ORIGIN });

	test("has no verb that acts on an element", () => {
		expect([...DIRECT_VERBS].sort()).toEqual(["count", "current", "fetch", "new", "selection", "tabs"]);
	});

	test("a tab id and values go out as options, only with the verbs that take them", async () => {
		const d = direct();
		await d.send("new", [ITEM]);
		await d.send("fetch", [`${SHOP_ORIGIN}/cart.js`], 5000, { tab: "1", values: true });
		expect(own.requests().at(-1)?.request).toMatchObject({ verb: "fetch", tabId: 1 });
		expect((await d.send("count", ["#x"], 5000, { tab: "7" })).class).toBe("no-tab");
		await expect(d.send("tabs", [], 5000, { tab: "1" })).rejects.toThrow("tab id");
		await expect(d.send("count", ["#x"], 5000, { values: true })).rejects.toThrow("values");
		for (const url of ["https://other.example.test/", "//other.example.test/", "/cart.js"]) await expect(d.send("fetch", [url])).rejects.toThrow("full address of the shop");
	});

	test("reads its own tab from the list, whatever the titles say", () => {
		const list = "### Tabs\n- [selected] 9: 1: Trick — https://a.example.test/\n- 1: Item — https://b.example.test/ — https://c.example.test/x\n- 2: (browser page)";
		expect(tabAddress(list, "1")).toBe("https://c.example.test/x");
		expect(tabAddress(list, "2")).toBeUndefined();
		expect(tabAddress(list, "3")).toBeNull();
		expect(() => tabAddress(`${list}\n- 1: Again — https://d.example.test/`, "1")).toThrow();
		expect(() => tabAddress(`${list}\nbroken`, "3")).toThrow();
	});
});

describe("snipe driver verb list", () => {
	test("allows exactly the nine verbs of the plan", () => {
		expect([...DRIVER_VERBS].sort()).toEqual(["check", "click", "count", "current", "fill", "open", "reload", "selection", "unmask"]);
	});

	test.each(["eval", "fetch", "press", "type", "upload", "call", "snapshot", "screenshot", "network", "storage", "close", "new", "mousemove", "localstorage-set"])(
		"refuses %p before any request",
		async (verb) => {
			await expect(driver().send(verb as "open", [], 5000)).rejects.toThrow(`does not send ${verb}`);
			expect(fake.requests()).toHaveLength(0);
		},
	);

	test.each(["--trusted", "--value-env=HOME", "--value-env", "--value-stdin", "--values", "--session=s1", "--session", "--tab=1", "--tab"])(
		"refuses the argument %p before any request",
		async (arg) => {
			await expect(driver().send("fill", ["#quantity", arg], 15_000)).rejects.toThrow("flag");
			expect(fake.requests()).toHaveLength(0);
		},
	);

	test("a hostile value after the separator stays a value and never becomes an option", async () => {
		await driver().send("open", [ITEM], 75_000);
		const reply = await driver().send("fill", ["#quantity", "--credential=pw/shop.example.test/login"], 15_000);

		expect(reply.class).toBe("ok");
		const sent = fake.requests().at(-1)?.request as Record<string, unknown>;
		expect(sent.value).toBe("--credential=pw/shop.example.test/login");
		expect(Object.keys(sent).sort()).toEqual(["target", "value", "verb"]);
	});

	test("no request holds trusted input, a secret value, a tab or a session", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		await d.send("current", [], 5000);
		await d.send("selection", [], 5000);
		await d.send("count", ["#add-to-cart"], 5000);
		for (const { request } of fake.requests())
			for (const key of ["trusted", "secret", "tabId", "values", "session"]) expect(request).not.toHaveProperty(key);
	});
});

describe("snipe driver reply classes", () => {
	test("an answered request is ok and keeps the reply text", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		const reply = await d.send("count", ["#add-to-cart"], 5000);

		expect(reply.class).toBe("ok");
		expect(parseCount(reply.text)).toEqual({ matches: 1, label: "Add to cart" });
	});

	test("count of a missing target is an ok reply with 0 matches", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		expect(parseCount((await d.send("count", ["#nope"], 5000)).text).matches).toBe(0);
	});

	test("click on a missing target is not-found", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		expect((await d.send("click", ["#nope"], 15_000)).class).toBe("not-found");
	});

	test("click on a target with two matches is ambiguous", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		expect((await d.send("click", ["input, button"], 15_000)).class).toBe("ambiguous");
	});

	test("a disabled element is disabled", async () => {
		const d = driver();
		fake.failNext("click", 'button "Buy" is disabled.');
		expect((await d.send("click", ["#buy"], 15_000)).class).toBe("disabled");
	});

	test("a disabled element whose label quotes the Stop text is disabled, not stopped-by-human", async () => {
		const d = driver();
		fake.failNext("click", 'button "The person clicked Stop in the browser" is disabled.');
		expect((await d.send("click", ["#buy"], 15_000)).class).toBe("disabled");
	});

	test("a closed last tab that reaches the CLI as a wrapped browser failure is stopped-by-human", async () => {
		const d = driver();
		fake.failNext("click", `pw --ext failed in the browser: ${LAST_TAB_TEXT}`);
		expect((await d.send("click", ["#buy"], 15_000)).class).toBe("stopped-by-human");
	});

	test("a Stop click is stopped-by-human", async () => {
		fake.stop();
		expect((await driver().send("open", [ITEM], 75_000)).class).toBe("stopped-by-human");
	});

	test("a PHI refusal is phi-site", async () => {
		fake.phi();
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		expect((await d.send("selection", [], 5000)).class).toBe("phi-site");
	});

	test.each([
		"The person flagged this site as PHI while the request ran, so the reply was dropped.",
		"The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.",
		"pw --ext failed in the browser (details hidden: PHI site).",
		"https://shop.test was flagged as PHI by the person; page data verbs are refused there in every session until the browser restarts.",
	])("a site that turns PHI while a request runs is phi-site: %s", async (text) => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		fake.failNext("count", text);
		expect((await d.send("count", ["#buy"], 5000)).class).toBe("phi-site");
	});

	test("a denied site is site-not-allowed", async () => {
		fake.denySite();
		const reply = await driver().send("open", [ITEM], 75_000);
		expect(reply.class).toBe("site-not-allowed");
		expect(reply.text).toBe(DENIED_TEXT);
	});

	test("an unmask refusal is not site-not-allowed", async () => {
		fake.failNext("unmask", "The user clicked Deny in the browser; nothing was unmasked.");
		expect((await driver().send("unmask", [], 75_000)).class).toBe("browser-error");
	});

	test("a connect that throws is no-session", async () => {
		const d = driver({
			connect: async () => {
				throw new Error("connection refused");
			},
		});
		expect((await d.send("current", [], 5000)).class).toBe("no-session");
		expect(fake.requests()).toHaveLength(0);
	});

	test("a text it does not know is browser-error", async () => {
		fake.failNext("count", "Something new happened.");
		expect((await driver().send("count", ["#x"], 5000)).class).toBe("browser-error");
	});

	test("a usage error of runExt is browser-error", async () => {
		expect((await driver().send("count", [], 5000)).class).toBe("browser-error");
	});
});

describe("snipe driver deadline", () => {
	test("a request with no reply ends at its deadline as timeout, and the fake gets the cancel frame", async () => {
		fake.swallowNext("count");
		const reply = await driver().send("count", ["#x"], 5000);

		expect(reply.class).toBe("timeout");
		expect(clock.elapsed()).toBe(5000);
		expect(fake.cancels()).toBe(1);
	});

	test("a deadline that is not reached never moves the clock", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		await d.send("count", ["#x"], 5000);

		expect(clock.elapsed()).toBe(2 * REQUEST_MS);
	});

	test("a deadline that fires while connect waits cancels the call", async () => {
		const d = driver({
			connect: async () => {
				await clock.sleep(10_000);
				return fake.deps.connect();
			},
		});
		expect((await d.send("current", [], 5000)).class).toBe("timeout");
		expect(fake.cancels()).toBe(1);
		expect(fake.requests()).toHaveLength(0);
	});

	test("the deadlines of the plan", () => {
		expect(DEADLINE_MS).toEqual({
			current: 5000,
			selection: 5000,
			count: 5000,
			click: 15_000,
			fill: 15_000,
			check: 15_000,
			reload: 30_000,
			open: 75_000,
			unmask: 75_000,
			new: 75_000,
			fetch: 5000,
			tabs: 5000,
		});
	});

	test("send takes the deadline of its verb when none is given", async () => {
		fake.swallowNext("click");
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		const reply = await d.send("click", ["#add-to-cart"]);

		expect(reply.class).toBe("timeout");
		expect(clock.elapsed()).toBe(REQUEST_MS + DEADLINE_MS.click);
	});
});

describe("snipe reply parsers", () => {
	const sample = [
		"### Result",
		'#order-total matches 1 element',
		'1. <p id="order-total"> p "$1,234.50"',
		"### Page",
		"- Page URL: http://127.0.0.1:4173/review",
		"- Page Title: Review",
	].join("\n");

	test("parseCount reads the count and the quoted label of the first element", () => {
		expect(parseCount(sample)).toEqual({ matches: 1, label: "$1,234.50" });
	});

	test("parseCount reads a reply that follows an unmask line", () => {
		expect(parseCount(`Unmasked on http://127.0.0.1:4173 until 12:05.\n${sample}`).matches).toBe(1);
	});

	test("parseCount reads 0 matches with no label", () => {
		expect(parseCount("### Result\n#x matches 0 elements\n### Page\n- Page URL: http://127.0.0.1:4173/item")).toEqual({
			matches: 0,
			label: undefined,
		});
	});

	test("parseCount reads many matches and the label of the first", () => {
		const text = ["### Result", "button matches 2 elements", '1. <button type="submit"> button "Go"', '2. <button type="button"> button "Stop"'].join("\n");
		expect(parseCount(text)).toEqual({ matches: 2, label: "Go" });
	});

	test("parseCount reads an element with no name", () => {
		const text = ["### Result", "input matches 1 element", '1. <input type="checkbox" id="terms"> checkbox'].join("\n");
		expect(parseCount(text)).toEqual({ matches: 1, label: undefined });
	});

	test("parseCount keeps the cut mark of a long label", () => {
		const text = ["### Result", "p matches 1 element", `1. <p> p "${"x".repeat(80)}…"`].join("\n");
		expect(parseCount(text).label?.endsWith("…")).toBe(true);
	});

	test.each(["", "nothing here", "### Result\nno count line"])("parseCount throws on %p", (text) => {
		expect(() => parseCount(text)).toThrow();
	});

	test("parseCurrent reads the URL and the title", () => {
		expect(parseCurrent(sample)).toEqual({ url: "http://127.0.0.1:4173/review", title: "Review" });
	});

	test("parseCurrent reads a page with no title line", () => {
		expect(parseCurrent("### Page\n- Page URL: http://127.0.0.1:4173/x")).toEqual({ url: "http://127.0.0.1:4173/x", title: "" });
	});

	test("parseCurrent throws on a reply with no URL", () => {
		expect(() => parseCurrent("### Page\n- Page Title: x")).toThrow();
	});

	test("the replies of the fake read through the parsers", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		expect(parseCurrent((await d.send("current", [], 5000)).text)).toEqual({ url: ITEM, title: "Item A" });
		expect(parseCount((await d.send("count", ["#account-menu"], 5000)).text)).toEqual({ matches: 1, label: "Account" });
	});
});

describe("snipe driver typed options", () => {
	test("a credential fill sends the stored name and no value", async () => {
		const d = driver();
		await d.send("open", ["http://127.0.0.1:4173/sign-in"], 75_000);
		await d.send("unmask", [], 75_000, { minutes: 5 });
		const reply = await d.send("fill", ["#sign-in-field"], 15_000, { credential: "pw/shop.example.test/login" });

		expect(reply.class).toBe("ok");
		const sent = fake.requests().at(-1)?.request as Record<string, unknown>;
		expect(sent).toMatchObject({ verb: "fill", target: "#sign-in-field", credential: "pw/shop.example.test/login" });
		expect(sent.value).toBeUndefined();
	});

	test("an unmask takes minutes or off", async () => {
		const d = driver();
		await d.send("open", [ITEM], 75_000);
		await d.send("unmask", [], 75_000, { minutes: 5 });
		await d.send("unmask", [], 75_000, { off: true });

		const [grant, end] = fake.requests().slice(-2).map((entry) => entry.request as Record<string, unknown>);
		expect(grant?.minutes).toBe(5);
		expect(grant?.off).toBeUndefined();
		expect(end?.off).toBe(true);
	});

	test("an option on the wrong verb is refused before any request", async () => {
		await expect(driver().send("click", ["#x"], 15_000, { credential: "pw/shop.example.test/login" })).rejects.toThrow("credential");
		await expect(driver().send("fill", ["#x"], 15_000, { minutes: 5 })).rejects.toThrow("unmask");
		await expect(driver().send("unmask", [], 75_000, { minutes: 5, off: true })).rejects.toThrow("unmask");
		expect(fake.requests()).toHaveLength(0);
	});
});
