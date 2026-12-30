import { describe, expect, test } from "bun:test";
import { DgCliError } from "@dg/common";
import { type Recipe, parseRecipe, recipeHash } from "../src/snipe/recipe";
import { CARD_LIKE, CARD_LIKE_DASHED, TOKEN_LIKE, validRecipe } from "./snipe-fixtures";

type Loose = Record<string, any>;

function failure(change: (recipe: Loose) => void): string {
	const recipe = structuredClone(validRecipe()) as Loose;
	change(recipe);
	try {
		parseRecipe(recipe);
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		expect((error as DgCliError).exitCode).toBe(1);
		return (error as Error).message;
	}
	throw new Error("the recipe was accepted");
}

function accepted(change: (recipe: Loose) => void): Recipe {
	const recipe = structuredClone(validRecipe()) as Loose;
	change(recipe);
	return parseRecipe(recipe) as Recipe;
}

const SNAPSHOT_REF = "is a snapshot ref. Use a CSS selector or a getBy locator.";
const SECRET_FIELD = "looks like a secret field. A recipe holds no secret. Use credential in signIn, or let the browser session hold it.";

describe("parseRecipe", () => {
	test("returns the recipe that passes every rule", () => {
		expect(parseRecipe(validRecipe())).toEqual(validRecipe());
	});

	test("reads a missing drop as reload true", () => {
		expect(accepted((recipe) => delete recipe.drop).drop).toEqual({ reload: true });
	});

	test("fails an unknown key at the top level, in a page, in a step and in review", () => {
		expect(failure((r) => (r.extra = 1))).toBe("recipe.extra is not a recipe key");
		expect(failure((r) => (r.pages[0].extra = 1))).toBe("recipe.pages[0].extra is not a recipe key");
		expect(failure((r) => (r.pages[0].steps[1].extra = 1))).toBe("recipe.pages[0].steps[1].extra is not a recipe key");
		expect(failure((r) => (r.review.extra = 1))).toBe("recipe.review.extra is not a recipe key");
		expect(failure((r) => (r.review.total.extra = 1))).toBe("recipe.review.total.extra is not a recipe key");
		expect(failure((r) => (r.drop.extra = 1))).toBe("recipe.drop.extra is not a recipe key");
		expect(failure((r) => (r.stopIf[0].extra = 1))).toBe("recipe.stopIf[0].extra is not a recipe key");
		expect(failure((r) => (r.signIn[0].extra = 1))).toBe("recipe.signIn[0].extra is not a recipe key");
	});

	test("refuses a key that would turn on a buy", () => {
		expect(failure((r) => (r.maxTotal = "10"))).toBe("recipe.maxTotal is not a recipe key");
	});

	test("fails version 2", () => {
		expect(failure((r) => (r.version = 2))).toBe("recipe.version must be 1");
	});

	test("fails a value that is not an object", () => {
		expect(() => parseRecipe([])).toThrow("recipe must be an object");
		expect(() => parseRecipe(null)).toThrow("recipe must be an object");
	});

	test("fails a missing required key", () => {
		expect(failure((r) => delete r.review)).toContain("recipe.review");
		expect(failure((r) => delete r.signedIn)).toContain("recipe.signedIn");
		expect(failure((r) => delete r.pages)).toContain("recipe.pages");
	});

	test("accepts shop-a and fails Shop_A", () => {
		expect(accepted((r) => (r.shop = "shop-a")).shop).toBe("shop-a");
		expect(failure((r) => (r.shop = "Shop_A"))).toContain("recipe.shop");
		expect(failure((r) => (r.shop = "../x"))).toContain("recipe.shop");
		expect(failure((r) => (r.shop = "a".repeat(41)))).toContain("recipe.shop");
	});

	test("fails no origin and five origins", () => {
		expect(failure((r) => (r.origins = []))).toContain("recipe.origins");
		expect(
			failure((r) => (r.origins = ["https://a.example.test", "https://b.example.test", "https://c.example.test", "https://d.example.test", "https://e.example.test"])),
		).toContain("recipe.origins");
	});

	test("checks the scheme of each origin", () => {
		expect(failure((r) => (r.origins = ["http://shop.example.test"]))).toContain("recipe.origins[0]");
		expect(failure((r) => (r.origins = ["https://shop.example.test/path"]))).toContain("recipe.origins[0]");
		expect(failure((r) => (r.origins = ["ftp://shop.example.test"]))).toContain("recipe.origins[0]");
		expect(accepted((r) => (r.origins = ["https://shop.example.test"])).origins).toEqual(["https://shop.example.test"]);
		expect(accepted((r) => (r.origins = ["http://localhost:4173"])).origins).toEqual(["http://localhost:4173"]);
		expect(accepted((r) => (r.origins = ["http://127.0.0.1:4173"])).origins).toEqual(["http://127.0.0.1:4173"]);
	});

	test("fails a snapshot ref as a target and accepts a selector and a getBy locator", () => {
		expect(failure((r) => (r.signedIn = "e12"))).toBe(`recipe.signedIn ${SNAPSHOT_REF}`);
		expect(failure((r) => (r.pages[0].steps[1].target = "f1e3"))).toBe(`recipe.pages[0].steps[1].target ${SNAPSHOT_REF}`);
		expect(failure((r) => (r.review.buy = "e1"))).toBe(`recipe.review.buy ${SNAPSHOT_REF}`);
		expect(failure((r) => (r.stopIf[0].target = "e9"))).toBe(`recipe.stopIf[0].target ${SNAPSHOT_REF}`);
		expect(accepted((r) => (r.review.buy = "#buy")).review.buy).toBe("#buy");
		expect(accepted((r) => (r.review.buy = "getByRole('button', { name: 'Place order' })")).review.buy).toContain("getByRole");
	});

	test("fails a target longer than the extension limit", () => {
		expect(failure((r) => (r.signedIn = `#${"a".repeat(512)}`))).toContain("recipe.signedIn");
		expect(failure((r) => (r.signedIn = ""))).toContain("recipe.signedIn");
	});

	test.each(["$1", "$.", ",€"])("fails the currency %p", (currency) => {
		expect(failure((r) => (r.review.total.currency = currency))).toBe("recipe.review.total.currency has a digit, a dot or a comma in it");
	});

	test("fails a check step with a getBy locator", () => {
		expect(failure((r) => (r.pages[2].steps[0].target = "getByLabel('Terms')"))).toContain("A check step needs a CSS selector.");
	});

	test("fails a step on the buy target that is written with other spaces", () => {
		expect(failure((r) => ((r.review.buy = "form  #buy"), (r.pages[1].steps[0].target = " form #buy ")))).toContain("is the buy target");
	});

	test("fails an open step on another origin and accepts one on a listed origin", () => {
		const open = (url: string) => (r: Loose) => r.pages[1].steps.unshift({ name: "Open", verb: "open", url });
		expect(failure(open("https://other.example.test/cart"))).toBe("recipe.pages[1].steps[0].url is not on an origin of this recipe");
		expect(failure(open("http://buyer:example@127.0.0.1:4173/cart"))).toBe("recipe.pages[1].steps[0].url has a user name or a password in it");
		expect(failure(open("http://buyer@127.0.0.1:4173/cart"))).toContain("has a user name or a password in it");
		expect(failure(open("not a url"))).toContain("recipe.pages[1].steps[0].url");
		expect(accepted(open("http://127.0.0.1:4173/cart")).pages[1]?.steps[0]).toMatchObject({ verb: "open" });
	});

	test("requires the fields of each verb", () => {
		expect(failure((r) => delete r.pages[0].steps[1].target)).toContain("recipe.pages[0].steps[1].target");
		expect(failure((r) => (r.pages[0].steps[1].verb = "press"))).toContain("recipe.pages[0].steps[1].verb");
		expect(failure((r) => delete r.pages[0].steps[1].name)).toContain("recipe.pages[0].steps[1].name");
		expect(failure((r) => (r.pages[0].steps[1].value = "x"))).toContain("recipe.pages[0].steps[1].value");
	});

	test("fails a fill with both value and credential and a fill with neither", () => {
		expect(failure((r) => (r.signIn[1].value = "x"))).toContain("recipe.signIn[1]");
		expect(failure((r) => delete r.signIn[0].value)).toContain("recipe.signIn[0]");
		expect(failure((r) => delete r.pages[0].steps[0].value)).toContain("recipe.pages[0].steps[0]");
	});

	test("accepts a credential in signIn and fails one in pages or one that is not a stored name", () => {
		expect(accepted(() => {}).signIn?.[1]).toMatchObject({ credential: "pw/shop.example.test/login" });
		expect(failure((r) => {
			delete r.pages[0].steps[0].value;
			r.pages[0].steps[0].credential = "pw/shop.example.test/login";
		})).toBe("recipe.pages[0].steps[0] fills a normal field from the credential store. The extension fills a stored value only into a password field. Save this value in the shop account.");
		expect(failure((r) => (r.signIn[1].credential = "login"))).toContain("recipe.signIn[1].credential");
		expect(failure((r) => (r.signIn[1].credential = "pw/Bad Site/x"))).toContain("recipe.signIn[1].credential");
	});

	test("refuses a value in a field that looks like a secret", () => {
		const fill = (name: string, target: string) => (r: Loose) => (r.pages[0].steps[0] = { name, verb: "fill", target, value: "x" });
		expect(failure(fill("Password", "#field"))).toBe(`recipe.pages[0].steps[0] ${SECRET_FIELD}`);
		expect(failure(fill("Number", "#card-number"))).toBe(`recipe.pages[0].steps[0] ${SECRET_FIELD}`);
		expect(failure(fill("Number", "input[name=cvv]"))).toBe(`recipe.pages[0].steps[0] ${SECRET_FIELD}`);
		expect(failure((r) => (r.signIn[0] = { name: "Password", verb: "fill", target: "#p", value: "x" }))).toBe(`recipe.signIn[0] ${SECRET_FIELD}`);
		expect(accepted(fill("Quantity", "#quantity")).pages[0]?.steps[0]).toMatchObject({ value: "x" });
	});

	test("refuses a value that looks like a card number or a token", () => {
		const value = (text: string) => (r: Loose) => (r.pages[0].steps[0].value = text);
		expect(failure(value(CARD_LIKE))).toContain("recipe.pages[0].steps[0].value");
		expect(failure(value(CARD_LIKE_DASHED))).toContain("recipe.pages[0].steps[0].value");
		expect(failure(value(TOKEN_LIKE))).toContain("recipe.pages[0].steps[0].value");
		expect(failure(value("x".repeat(201)))).toContain("recipe.pages[0].steps[0].value");
		expect(accepted(value("2")).pages[0]?.steps[0]).toMatchObject({ value: "2" });
		expect(accepted(value("Large")).pages[0]?.steps[0]).toMatchObject({ value: "Large" });
	});

	test("refuses a step that acts on a bot check and allows the same target in stopIf", () => {
		const message = "acts on a bot check. dg snipe never answers one.";
		expect(failure((r) => (r.pages[0].steps[1].target = "iframe[src*=recaptcha]"))).toBe(`recipe.pages[0].steps[1].target ${message}`);
		expect(failure((r) => (r.pages[0].steps[1].name = "Solve the Captcha"))).toBe(`recipe.pages[0].steps[1].name ${message}`);
		expect(failure((r) => (r.signIn[2].target = "#cf-chl-widget"))).toBe(`recipe.signIn[2].target ${message}`);
		expect(failure((r) => (r.review.buy = "#captcha-buy"))).toBe(`recipe.review.buy ${message}`);
		expect(accepted((r) => (r.stopIf[0].target = "iframe[src*=recaptcha]")).stopIf?.[0]?.target).toBe("iframe[src*=recaptcha]");
		expect(accepted((r) => (r.signedIn = "#captcha-free")).signedIn).toBe("#captcha-free");
		expect(accepted((r) => (r.review.total.target = "#turnstile-total")).review.total.target).toBe("#turnstile-total");
		expect(accepted((r) => (r.review.confirmation = "#queue-it-done")).review.confirmation).toBe("#queue-it-done");
	});

	test("refuses a step whose target is the buy target", () => {
		const message = "is the buy target. Only review.buy holds it.";
		expect(failure((r) => (r.pages[2].steps[1].target = "#buy"))).toBe(`recipe.pages[2].steps[1].target ${message}`);
		expect(failure((r) => (r.signIn[2].target = "#buy"))).toBe(`recipe.signIn[2].target ${message}`);
	});

	test("holds the limits on pages, steps, signIn and stopIf", () => {
		const step = { name: "Next", verb: "click", target: "#next" };
		expect(failure((r) => (r.pages = Array.from({ length: 13 }, (_, i) => ({ name: `p${i}`, steps: [step] }))))).toContain("recipe.pages");
		expect(failure((r) => (r.pages = Array.from({ length: 8 }, (_, i) => ({ name: `p${i}`, steps: Array(i === 0 ? 6 : 5).fill(step) }))))).toContain("recipe.pages");
		expect(failure((r) => (r.signIn = Array(9).fill(step)))).toContain("recipe.signIn");
		expect(failure((r) => (r.stopIf = Array(5).fill({ name: "x", target: "#x" })))).toContain("recipe.stopIf");
		expect(failure((r) => (r.pages[1].steps = []))).toContain("recipe.pages[1].steps");
		expect(failure((r) => (r.pages = []))).toContain("recipe.pages");
	});

	test("accepts 12 pages, 40 page steps, 8 signIn steps and 4 stopIf entries", () => {
		const step = { name: "Next", verb: "click", target: "#next" };
		const recipe = accepted((r) => {
			r.pages = Array.from({ length: 12 }, (_, i) => ({ name: `p${i}`, steps: Array(i < 4 ? 4 : 3).fill(step) }));
			r.signIn = Array(8).fill(step);
			r.stopIf = Array(4).fill({ name: "x", target: "#x" });
		});
		expect(recipe.pages).toHaveLength(12);
		expect(recipe.signIn).toHaveLength(8);
		expect(recipe.stopIf).toHaveLength(4);
	});

	test("checks the review block", () => {
		expect(failure((r) => (r.review.total.decimal = ";"))).toContain("recipe.review.total.decimal");
		expect(failure((r) => (r.review.total.currency = "USD123"))).toContain("recipe.review.total.currency");
		expect(failure((r) => (r.review.total.currency = ""))).toContain("recipe.review.total.currency");
		expect(accepted((r) => (r.review.total.decimal = ",")).review.total.decimal).toBe(",");
		expect(failure((r) => delete r.review.buy)).toContain("recipe.review.buy");
		expect(failure((r) => delete r.review.confirmation)).toContain("recipe.review.confirmation");
	});

	test("checks the drop block", () => {
		expect(failure((r) => (r.drop = { reload: "yes" }))).toContain("recipe.drop.reload");
		expect(accepted((r) => (r.drop = { reload: false })).drop).toEqual({ reload: false });
		expect(failure((r) => (r.drop = {}))).toContain("recipe.drop.reload");
	});
});

describe("recipeHash", () => {
	test("gives 64 hex characters that stay the same when the key order changes", () => {
		const recipe = validRecipe();
		const shuffled = Object.fromEntries(Object.entries(recipe).reverse()) as Recipe;
		expect(recipeHash(recipe)).toMatch(/^[0-9a-f]{64}$/);
		expect(recipeHash(shuffled)).toBe(recipeHash(recipe));
	});

	test("changes when a target changes", () => {
		const other = structuredClone(validRecipe());
		other.review.buy = "#place-order";
		expect(recipeHash(other)).not.toBe(recipeHash(validRecipe()));
	});
});

describe("parseRecipe review checks", () => {
	test("accepts review.ready with 1 to 6 named targets and a review.quantity target", () => {
		const recipe = accepted((r) => {
			r.review.ready = [
				{ name: "payment", target: "#payment-method" },
				{ name: "shipping", target: "#ship-to" },
			];
			r.review.quantity = ".qty-one";
		});

		expect(recipe.review.ready).toEqual([
			{ name: "payment", target: "#payment-method" },
			{ name: "shipping", target: "#ship-to" },
		]);
		expect(recipe.review.quantity).toBe(".qty-one");
	});

	test("a recipe with neither key keeps the review block of the plan", () => {
		const recipe = accepted(() => {});

		expect(Object.keys(recipe.review)).toEqual(["total", "buy", "confirmation"]);
	});

	test("fails an empty list, more than 6 entries and an unknown key", () => {
		expect(failure((r) => (r.review.ready = []))).toBe("recipe.review.ready needs 1 to 6 entries");
		expect(failure((r) => (r.review.ready = Array.from({ length: 7 }, (_, i) => ({ name: `n${i}`, target: `#t${i}` }))))).toBe(
			"recipe.review.ready needs 1 to 6 entries",
		);
		expect(failure((r) => (r.review.ready = [{ name: "payment", target: "#p", text: "x" }]))).toBe(
			"recipe.review.ready[0].text is not a recipe key",
		);
	});

	test("fails a snapshot ref and a bot check in a ready or quantity target", () => {
		expect(failure((r) => (r.review.ready = [{ name: "payment", target: "e4" }]))).toBe(`recipe.review.ready[0].target ${SNAPSHOT_REF}`);
		expect(failure((r) => (r.review.ready = [{ name: "payment", target: "#captcha-box" }]))).toBe(
			"recipe.review.ready[0].target acts on a bot check. dg snipe never answers one.",
		);
		expect(failure((r) => (r.review.quantity = "e9"))).toBe(`recipe.review.quantity ${SNAPSHOT_REF}`);
		expect(failure((r) => (r.review.quantity = "#captcha-qty"))).toBe("recipe.review.quantity acts on a bot check. dg snipe never answers one.");
	});

	test("a ready target changes the recipe hash", () => {
		const other = accepted((r) => (r.review.ready = [{ name: "payment", target: "#payment-method" }]));

		expect(recipeHash(other)).not.toBe(recipeHash(validRecipe()));
	});
});

describe("parseRecipe credential fills in pages", () => {
	const message = (path: string) =>
		`recipe.${path} fills a normal field from the credential store. The extension fills a stored value only into a password field. Save this value in the shop account.`;

	test.each(["name", "address", "address2", "city", "region", "postal", "country", "phone", "email", "Coupon"])("a page fill named %s with a credential fails", (name) => {
		expect(failure((r) => r.pages[0].steps.unshift({ name, verb: "fill", target: "#profile-field", credential: "pw/shop.example.test/profile" }))).toBe(message("pages[0].steps[0]"));
	});

	test("a credential fill in signIn still passes", () => {
		expect(accepted(() => {}).signIn?.some((step) => "credential" in step)).toBe(true);
	});

	test("a card credential fails in a page and in signIn, by credential name, step name and target", () => {
		const message = "fills a card field. dg snipe never fills a card; keep the card saved in the shop.";
		expect(
			failure((r) => r.pages[0].steps.unshift({ name: "name", verb: "fill", target: "#cc-number", credential: "pw/shop.example.test/card" }))
		).toBe(`recipe.pages[0].steps[0] ${message}`);
		expect(
			failure((r) => r.pages[0].steps.unshift({ name: "name", verb: "fill", target: "#card-number", credential: "pw/shop.example.test/profile" }))
		).toBe(`recipe.pages[0].steps[0] ${message}`);
		expect(
			failure((r) => r.signIn.push({ name: "CVV", verb: "fill", target: "#f", credential: "pw/shop.example.test/profile" }))
		).toBe(`recipe.signIn[3] ${message}`);
		expect(
			failure((r) => r.pages[0].steps.unshift({ name: "phone", verb: "fill", target: "#expiry-date", credential: "pw/shop.example.test/profile" }))
		).toBe(`recipe.pages[0].steps[0] ${message}`);
	});
});
