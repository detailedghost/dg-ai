import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runSnipe } from "../src/snipe";
import { type AnyRecipe, type TermsFinding, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { readRecipe, saveRecipe } from "../src/snipe/store";
import { useNotice } from "../src/snipe/terms";
import { FAKE_ORIGIN, type FakeClock, type FakeExt, PAY_ORIGIN, type TempHome, directRecipe, fakeClock, fakeExt, tempHome, validRecipe } from "./snipe-fixtures";
import { newShopState } from "./snipe-shop";

const RESPONSIBILITY =
	"You use dg snipe at your own discretion and on your own responsibility. dg is not liable for what comes from it, for example when a run breaks the terms of service of a site.";
const ROBOTS: TermsFinding = { site: FAKE_ORIGIN, source: "https://shop.example.test/robots.txt", date: "2027-01-10", bots: "no-statement" };
const TERMS: TermsFinding = { site: FAKE_ORIGIN, source: "https://help.example.test/terms", date: "2027-01-11", bots: "not-allowed" };

describe("the notice of a recipe", () => {
	test("with no finding says that the rules were not checked", () => {
		expect(useNotice(validRecipe())).toEqual([RESPONSIBILITY, `${FAKE_ORIGIN}: the rules on bots and automated tools were not checked.`]);
	});

	test("names the page and the day of a statement against bots, also when another page has none", () => {
		expect(useNotice({ ...validRecipe(), terms: [ROBOTS, TERMS] })[1]).toBe(`${FAKE_ORIGIN} states that bots or automated tools are not allowed: https://help.example.test/terms (read 2027-01-11).`);
	});

	test("with no statement found says where it looked and that this is no permission", () => {
		expect(useNotice({ ...validRecipe(), terms: [ROBOTS] })[1]).toBe(`${FAKE_ORIGIN}: no statement about bots was found in https://shop.example.test/robots.txt (read 2027-01-10). This does not mean that the site allows them.`);
	});

	test("of a direct recipe has a line for Shop Pay too", () => {
		expect(useNotice({ ...directRecipe(), terms: [TERMS] }).slice(2)).toEqual([`${PAY_ORIGIN}: the rules on bots and automated tools were not checked.`]);
	});
});

describe("the terms of a recipe", () => {
	test("are kept, and do not end the proof of the recipe", () => {
		const recipe = { ...validRecipe(), terms: [ROBOTS, TERMS] };
		expect(parseRecipe(recipe)).toEqual(recipe);
		expect(recipeHash(recipe)).toBe(recipeHash(validRecipe()));
		expect(parseRecipe({ ...directRecipe(), terms: [{ ...TERMS, site: PAY_ORIGIN }] }).terms?.[0]?.site).toBe(PAY_ORIGIN);
	});

	test.each<[string, unknown]>([
		["recipe.terms needs 1 to 12 entries", []],
		["recipe.terms[0].site is not a site of this recipe", [{ ...TERMS, site: "https://other.example.test" }]],
		["recipe.terms[0].site is not a site of this recipe", [{ ...TERMS, site: PAY_ORIGIN }]],
		["recipe.terms[0].source must be the https address of the page that was read", [{ ...TERMS, source: "the terms page" }]],
		["recipe.terms[0].source must be the https address of the page that was read", [{ ...TERMS, source: "http://help.example.test/terms" }]],
		["recipe.terms[0].source must be the https address of the page that was read", [{ ...TERMS, source: "https://name:word@help.example.test/terms" }]],
		["recipe.terms[0].source must have no part from ? or #", [{ ...TERMS, source: "https://help.example.test/terms?token=word" }]],
		["recipe.terms[0].source must have no part from ? or #", [{ ...TERMS, source: "https://help.example.test/terms#access_token=word" }]],
		["recipe.terms[0].source has a path that looks like a secret", [{ ...TERMS, source: "https://help.example.test/ab-sk-example-name/terms" }]],
		["recipe.terms[0].source has a path that looks like a secret", [{ ...TERMS, source: "https://help.example.test/ab-%73k-example-name/terms" }]],
		["recipe.terms[0].date must be the day of the read", [{ ...TERMS, date: "2027-02-30" }]],
		["recipe.terms[0].date must be the day of the read", [{ ...TERMS, date: "today" }]],
		["recipe.terms[0].bots must be not-allowed or no-statement", [{ ...TERMS, bots: "allowed" }]],
		["recipe.terms[0].text is not a recipe key", [{ ...TERMS, text: "x" }]],
	])("are refused: %s", (message, terms) => {
		expect(() => parseRecipe({ ...validRecipe(), terms })).toThrow(message);
	});

	test.each(["https://help.example.test/policies/terms-of-service", "https://help.example.test/pages/terms-2027-update"])("can name the page %s", (source) => {
		expect(parseRecipe({ ...validRecipe(), terms: [{ ...TERMS, source }] }).terms?.[0]?.source).toBe(source);
	});

	test("cannot carry a control character into the notice", () => {
		const parsed = parseRecipe({ ...validRecipe(), terms: [{ ...TERMS, source: "https://help.example.test/a\u001b[2J" }] });
		expect(useNotice(parsed).join("")).not.toContain("\u001b");
	});
});

describe("a run", () => {
	let home: TempHome;
	let clock: FakeClock;
	let fake: FakeExt;
	let events: string[];

	beforeEach(() => {
		home = tempHome();
		clock = fakeClock();
		fake = fakeExt(newShopState(), { clock });
		events = [];
	});
	afterEach(() => {
		fake.dispose();
		home.cleanup();
	});

	async function run(recipe: AnyRecipe, item: string, extra: Record<string, unknown>) {
		saveRecipe(home.paths, recipe);
		const out: string[] = [];
		await runSnipe("run", ["fake-shop"], { ext: true, item, ...extra }, {
			env: home.env,
			paths: home.paths,
			write: (text) => void out.push(text),
			log: (line) => void events.push(`${fake.requests().length}|${line}`),
			now: clock.now,
			sleep: clock.sleep,
			assertExtension: () => {},
			ext: fake.deps,
			notice: async () => "sent",
		});
		return JSON.parse(out.join("")) as Record<string, unknown>;
	}

	const click = { ...validRecipe(), terms: [TERMS] };
	const direct = { ...directRecipe(), terms: [TERMS] };
	const [ITEM, VARIANT] = [`${FAKE_ORIGIN}/item`, `${FAKE_ORIGIN}/products/item-a?variant=1004522`];
	test.each<[string, AnyRecipe, string, Record<string, unknown>]>([
		["dry run", click, ITEM, { dryRun: true }],
		["test drive", click, ITEM, { stopAtReview: true }],
		["timed run", click, ITEM, { at: "2027-01-15T12:10:00Z" }],
		["direct dry run", direct, VARIANT, { dryRun: true }],
		["direct timed run", direct, VARIANT, { at: "2027-01-15T12:10:00Z" }],
	])("a %s prints the notice before the first request and keeps it in the result", async (_, recipe, item, extra) => {
		const result = await run(recipe, item, extra);
		const lines = useNotice(readRecipe(home.paths, "fake-shop") as AnyRecipe);
		expect(lines.join(" ")).toContain("https://help.example.test/terms (read 2027-01-11)");
		expect(events.slice(0, lines.length)).toEqual(lines.map((line) => `0|snipe: notice: ${line}`));
		expect(result.useNotice).toEqual(lines);
		expect(fake.requests().length).toBeGreaterThan(0);
	});
});
