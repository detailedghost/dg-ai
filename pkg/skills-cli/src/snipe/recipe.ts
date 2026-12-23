import { createHash } from "node:crypto";
import { DgCliError, PW_EXT_MAX_TARGET_BYTES, isSiteKey, looksLikeOpaqueId, parsePwExtCredentialRef } from "@dg/common";

export type ClickStep = { name: string; verb: "click" | "check"; target: string };
export type ValueFill = { name: string; verb: "fill"; target: string; value: string };
export type CredentialFill = { name: string; verb: "fill"; target: string; credential: string };
export type OpenStep = { name: string; verb: "open"; url: string };
export type Step = ClickStep | ValueFill | CredentialFill | OpenStep;
export type Page = { name: string; steps: Step[] };
export type StopIf = { name: string; target: string };
export type ReadyCheck = { name: string; target: string };
export type ItemCheck = { target: string; words?: string[] };
export type TotalFormat = { target: string; currency: string; decimal: "." | "," };
/** The order on the checkout page of the shop. `pending` names what shows while shipping or tax is not in the total yet. */
export type CheckoutTargets = { total: TotalFormat; item?: ItemCheck; quantity?: string; pending?: string[] };
export type Review = {
	total: TotalFormat;
	buy: string;
	confirmation: string;
	ready?: ReadyCheck[];
	quantity?: string;
	item?: ItemCheck;
};
export const DIRECT_LINKS = ["shopify-cart-link", "shopify-cart-link-any-payment"] as const;
export type Direct = (typeof DIRECT_LINKS)[number];
export type Recipe = {
	version: 1;
	shop: string;
	origins: string[];
	signedIn: string;
	signIn?: Step[];
	drop: { reload: boolean };
	direct?: Direct;
	pages: Page[];
	stopIf?: StopIf[];
	checkout?: CheckoutTargets;
	review: Review;
};

export const SHOP_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

const LIMITS = { origins: 4, pages: 12, pageSteps: 40, signIn: 8, stopIf: 4, ready: 6, words: 4, pending: 4, value: 200 };
const CARD_FIELD = /card|cvv|cvc|security.?code|expir/i;
const SNAPSHOT_REF = /^(f\d+)?e\d+$/;
const SECRET_FIELD = /pass(word|wd)?|secret|token|card|cvv|cvc|security.?code|ssn|iban|routing|account.?number|otp|one.?time/i;
const BOT_CHECK = /captcha|turnstile|arkose|px-captcha|challenge-form|cf-chl|queue-it|verify.?human|not.?a.?robot/i;
export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

type Obj = Record<string, unknown>;

function fail(path: string, text: string): never {
	throw new DgCliError(`${path === "" ? "recipe" : `recipe.${path}`} ${text}`);
}

const at = (path: string, key: string | number) => (typeof key === "number" ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`);

function object(value: unknown, path: string, keys: readonly string[]): Obj {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(path, "must be an object");
	for (const key of Object.keys(value)) if (!keys.includes(key)) fail(at(path, key), "is not a recipe key");
	return value as Obj;
}

function array(value: unknown, path: string, min: number, max: number): unknown[] {
	if (!Array.isArray(value)) return fail(path, "must be a list");
	if (value.length < min || value.length > max) fail(path, `needs ${min} to ${max} entries`);
	return value;
}

function text(value: unknown, path: string): string {
	if (typeof value !== "string" || value === "") return fail(path, "must be a non-empty string");
	return value;
}

function target(value: unknown, path: string): string {
	const result = text(value, path);
	if (Buffer.byteLength(result) > PW_EXT_MAX_TARGET_BYTES) fail(path, `is longer than ${PW_EXT_MAX_TARGET_BYTES} bytes`);
	if (SNAPSHOT_REF.test(result)) fail(path, "is a snapshot ref. Use a CSS selector or a getBy locator.");
	return result;
}

function actsOnBotCheck(path: string, value: string): void {
	if (BOT_CHECK.test(value)) fail(path, "acts on a bot check. dg snipe never answers one.");
}

function origin(value: unknown, path: string): string {
	const result = text(value, path);
	const loopback = isSiteKey(result) && LOOPBACK_HOSTS.has(new URL(result).hostname);
	const scheme = isSiteKey(result) ? new URL(result).protocol : "";
	if (!isSiteKey(result) || !(scheme === "https:" || (scheme === "http:" && loopback)))
		fail(path, "must be an https origin such as https://shop.example.test, or an http origin on 127.0.0.1 or localhost.");
	return result;
}

function fillValue(step: Obj, path: string): string {
	const result = text(step.value, at(path, "value"));
	const where = at(path, "value");
	if (result.length > LIMITS.value) fail(where, `has more than ${LIMITS.value} characters`);
	if (SECRET_FIELD.test(String(step.name)) || SECRET_FIELD.test(String(step.target)))
		fail(path, "looks like a secret field. A recipe holds no secret. Use credential in signIn, or let the browser session hold it.");
	if (/\d{13,19}/.test(result.replace(/[ -]/g, ""))) fail(where, "looks like a card number. A recipe holds no secret.");
	if (looksLikeOpaqueId(result)) fail(where, "looks like a token. A recipe holds no secret.");
	return result;
}

function credential(value: unknown, path: string): string {
	const result = text(value, path);
	try {
		parsePwExtCredentialRef(result);
	} catch {
		fail(path, "must be a stored name such as pw/<site>/<name>.");
	}
	return result;
}

const STEP_KEYS = { click: ["name", "verb", "target"], check: ["name", "verb", "target"], fill: ["name", "verb", "target", "value", "credential"], open: ["name", "verb", "url"] } as const;

function step(value: unknown, path: string, origins: string[], inSignIn: boolean): Step {
	const verb = typeof value === "object" && value !== null ? (value as Obj).verb : undefined;
	if (typeof verb !== "string" || !Object.hasOwn(STEP_KEYS, verb)) return fail(at(path, "verb"), "must be open, click, fill or check");
	const kind = verb as keyof typeof STEP_KEYS;
	const raw = object(value, path, STEP_KEYS[kind]);
	const name = text(raw.name, at(path, "name"));
	actsOnBotCheck(at(path, "name"), name);

	if (kind === "open") {
		const url = text(raw.url, at(path, "url"));
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return fail(at(path, "url"), "is not a URL");
		}
		if (parsed.username !== "" || parsed.password !== "") fail(at(path, "url"), "has a user name or a password in it");
		if (!origins.includes(parsed.origin)) fail(at(path, "url"), "is not on an origin of this recipe");
		return { name, verb: "open", url };
	}

	const where = at(path, "target");
	const goal = target(raw.target, where);
	actsOnBotCheck(where, goal);
	if (kind === "check" && goal.startsWith("getBy")) fail(where, "is a getBy locator. A check step needs a CSS selector.");
	if (kind !== "fill") return { name, verb: kind, target: goal };

	if (raw.credential !== undefined && [name, goal, String(raw.credential)].some((part) => CARD_FIELD.test(part)))
		fail(path, "fills a card field. dg snipe never fills a card; keep the card saved in the shop.");
	if (raw.credential !== undefined && !inSignIn)
		fail(path, "fills a normal field from the credential store. The extension fills a stored value only into a password field. Save this value in the shop account.");
	if ((raw.value === undefined) === (raw.credential === undefined)) fail(path, "needs exactly one of value and credential");
	if (raw.credential !== undefined) return { name, verb: "fill", target: goal, credential: credential(raw.credential, at(path, "credential")) };
	return { name, verb: "fill", target: goal, value: fillValue(raw, path) };
}

function steps(value: unknown, path: string, origins: string[], inSignIn: boolean, min: number, max: number): Step[] {
	return array(value, path, min, max).map((item, index) => step(item, at(path, index), origins, inSignIn));
}

/** The letters and digits of a text in lowercase, so that one word, a hyphen and a space compare as equal. */
export const plainWord = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function itemCheck(value: unknown, path: string): ItemCheck {
	const raw = object(value, path, ["target", "words"]);
	const goal = target(raw.target, at(path, "target"));
	actsOnBotCheck(at(path, "target"), goal);
	if (raw.words === undefined) return { target: goal };
	const words = array(raw.words, at(path, "words"), 1, LIMITS.words).map((item, index) => {
		const where = at(at(path, "words"), index);
		const word = text(item, where);
		if (plainWord(word).length < 3) fail(where, "needs 3 letters or digits or more");
		return word;
	});
	return { target: goal, words };
}

function totalFormat(value: unknown, path: string): TotalFormat {
	const total = object(value, path, ["target", "currency", "decimal"]);
	const currency = text(total.currency, at(path, "currency"));
	if (currency.length > 5) fail(at(path, "currency"), "has more than 5 characters");
	if (/[\d.,]/.test(currency)) fail(at(path, "currency"), "has a digit, a dot or a comma in it");
	if (total.decimal !== "." && total.decimal !== ",") return fail(at(path, "decimal"), 'must be "." or ","');
	return { target: target(total.target, at(path, "target")), currency, decimal: total.decimal };
}

function checkoutTargets(value: unknown): CheckoutTargets {
	const raw = object(value, "checkout", ["total", "item", "quantity", "pending"]);
	const quantity = target(raw.quantity, "checkout.quantity");
	actsOnBotCheck("checkout.quantity", quantity);
	const pending = array(raw.pending, "checkout.pending", 1, LIMITS.pending).map((item, index) => target(item, at("checkout.pending", index)));
	return { total: totalFormat(raw.total, "checkout.total"), item: itemCheck(raw.item, "checkout.item"), quantity, pending };
}

function review(value: unknown): Review {
	const raw = object(value, "review", ["total", "buy", "confirmation", "ready", "quantity", "item"]);
	const total = totalFormat(raw.total, "review.total");
	const buy = target(raw.buy, "review.buy");
	actsOnBotCheck("review.buy", buy);
	const ready =
		raw.ready === undefined
			? undefined
			: array(raw.ready, "review.ready", 1, LIMITS.ready).map((item, index): ReadyCheck => {
					const path = at("review.ready", index);
					const entry = object(item, path, ["name", "target"]);
					const name = text(entry.name, at(path, "name"));
					const goal = target(entry.target, at(path, "target"));
					actsOnBotCheck(at(path, "name"), name);
					actsOnBotCheck(at(path, "target"), goal);
					return { name, target: goal };
				});
	const quantity = raw.quantity === undefined ? undefined : target(raw.quantity, "review.quantity");
	if (quantity !== undefined) actsOnBotCheck("review.quantity", quantity);
	const item = raw.item === undefined ? undefined : itemCheck(raw.item, "review.item");
	return {
		total,
		buy,
		confirmation: target(raw.confirmation, "review.confirmation"),
		...(ready ? { ready } : {}),
		...(quantity === undefined ? {} : { quantity }),
		...(item === undefined ? {} : { item }),
	};
}

function drop(value: unknown): { reload: boolean } {
	if (value === undefined) return { reload: true };
	const raw = object(value, "drop", ["reload"]);
	if (typeof raw.reload !== "boolean") return fail("drop.reload", "must be true or false");
	return { reload: raw.reload };
}

function direct(value: unknown): Direct {
	return DIRECT_LINKS.find((link) => link === value) ?? fail("direct", `must be ${DIRECT_LINKS.join(" or ")}`);
}

function refuseBuyTarget(items: Step[], path: string, buy: string): void {
	const plain = (selector: string): string => selector.trim().replace(/\s+/g, " ");
	items.forEach((item, index) => {
		if (item.verb !== "open" && plain(item.target) === plain(buy)) fail(at(at(path, index), "target"), "is the buy target. Only review.buy holds it.");
	});
}

/** Checks a recipe value and returns it with defaults applied; throws a DgCliError that names the failing path. */
export function parseRecipe(value: unknown): Recipe {
	const raw = object(value, "", ["version", "shop", "origins", "signedIn", "signIn", "drop", "direct", "pages", "stopIf", "checkout", "review"]);
	if (raw.version !== 1) fail("version", "must be 1");
	const shop = text(raw.shop, "shop");
	if (!SHOP_NAME.test(shop)) fail("shop", "must be lowercase letters, digits and hyphens, at most 40 characters");
	const origins = array(raw.origins, "origins", 1, LIMITS.origins).map((item, index) => origin(item, at("origins", index)));
	const signedIn = target(raw.signedIn, "signedIn");
	const signIn = raw.signIn === undefined ? undefined : steps(raw.signIn, "signIn", origins, true, 0, LIMITS.signIn);
	const pageList = array(raw.pages, "pages", 1, LIMITS.pages).map((item, index): Page => {
		const path = at("pages", index);
		const page = object(item, path, ["name", "steps"]);
		return { name: text(page.name, at(path, "name")), steps: steps(page.steps, at(path, "steps"), origins, false, 1, LIMITS.pageSteps) };
	});
	if (pageList.reduce((sum, page) => sum + page.steps.length, 0) > LIMITS.pageSteps) fail("pages", `have more than ${LIMITS.pageSteps} steps in total`);
	const stopIf =
		raw.stopIf === undefined
			? undefined
			: array(raw.stopIf, "stopIf", 0, LIMITS.stopIf).map((item, index): StopIf => {
					const path = at("stopIf", index);
					const entry = object(item, path, ["name", "target"]);
					return { name: text(entry.name, at(path, "name")), target: target(entry.target, at(path, "target")) };
				});
	const checked = review(raw.review);
	if (signIn) refuseBuyTarget(signIn, "signIn", checked.buy);
	pageList.forEach((page, index) => refuseBuyTarget(page.steps, at(at("pages", index), "steps"), checked.buy));

	return {
		version: 1,
		shop,
		origins,
		signedIn,
		...(signIn ? { signIn } : {}),
		drop: drop(raw.drop),
		...(raw.direct === undefined ? {} : { direct: direct(raw.direct) }),
		pages: pageList,
		...(stopIf ? { stopIf } : {}),
		...(raw.checkout === undefined ? {} : { checkout: checkoutTargets(raw.checkout) }),
		review: checked,
	};
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, sortKeys((value as Obj)[key])]),
	);
}

const hashOf = (value: unknown): string => createHash("sha256").update(JSON.stringify(sortKeys(value))).digest("hex");

export const recipeHash = (recipe: Recipe): string => hashOf(recipe);

/** The hash of what a run uses on the Shop Pay page, without the words that name one item. */
export function shopPayHash(recipe: Recipe, origin: string): string {
	const { item, ...review } = recipe.review;
	return hashOf({ direct: recipe.direct, origin, review: { ...review, item: item?.target } });
}
