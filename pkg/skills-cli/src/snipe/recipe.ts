import { createHash } from "node:crypto";
import { DgCliError, PW_EXT_MAX_TARGET_BYTES, isSiteKey, looksLikeOpaqueId, parsePwExtCredentialRef, redactText } from "@dg/common";
import { SHOP_PAY_ORIGIN, decoded } from "./direct";

export type ClickStep = { name: string; verb: "click" | "check"; target: string };
export type ValueFill = { name: string; verb: "fill"; target: string; value: string };
export type CredentialFill = { name: string; verb: "fill"; target: string; credential: string };
export type OpenStep = { name: string; verb: "open"; url: string };
export type Step = ClickStep | ValueFill | CredentialFill | OpenStep;
export type Page = { name: string; steps: Step[] };
export type StopIf = { name: string; target: string };
export type ReadyCheck = { name: string; target: string };
export type Review = {
	total: { target: string; currency: string; decimal: "." | "," };
	buy: string;
	confirmation: string;
	ready?: ReadyCheck[];
	quantity?: string;
};
/** The one order line on Shop Pay and its whole text. */
export type ItemCheck = { target: string; text: string };
/** What one page of a site says about bots, as the agent that recorded the recipe read it. */
export type TermsFinding = { site: string; source: string; date: string; bots: "not-allowed" | "no-statement" };
/** A recipe for the direct checkout link of a Shopify shop. It names no pay button, because dg never clicks one there. */
export type DirectRecipe = {
	version: 1;
	shop: string;
	origins: [string];
	direct: "shopify-cart-link";
	terms?: TermsFinding[];
	stopIf?: StopIf[];
	review: Required<Omit<Review, "buy">> & { item: ItemCheck };
};
export type AnyRecipe = Recipe | DirectRecipe;
export const isDirect = (recipe: AnyRecipe): recipe is DirectRecipe => "direct" in recipe;
/** Each site that a run of the recipe opens. */
export const sitesOf = (recipe: AnyRecipe): string[] => [...recipe.origins, ...(isDirect(recipe) ? [SHOP_PAY_ORIGIN] : [])];
export type Recipe = {
	version: 1;
	shop: string;
	origins: string[];
	signedIn: string;
	signIn?: Step[];
	terms?: TermsFinding[];
	drop: { reload: boolean };
	pages: Page[];
	stopIf?: StopIf[];
	review: Review;
};

export const SHOP_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

const LIMITS = { origins: 4, pages: 12, pageSteps: 40, signIn: 8, stopIf: 4, ready: 6, value: 200, terms: 12, source: 200, label: 80 };
const CARD_FIELD = /card|cvv|cvc|security.?code|expir/i;
const SNAPSHOT_REF = /^(f\d+)?e\d+$/;
const SECRET_FIELD = /pass(word|wd)?|secret|token|card|cvv|cvc|security.?code|ssn|iban|routing|account.?number|otp|one.?time/i;
const BOT_CHECK = /captcha|turnstile|arkose|px-captcha|challenge-form|cf-chl|queue-it|verify.?human|not.?a.?robot/i;
/** The check of the sign-in and code fields on Shop Pay. */
export const PROMPT_CHECK = "sign-in or code";
const OWN_CHECKS = ["item", "quantity", PROMPT_CHECK];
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

function reviewParts(raw: Obj): Omit<Review, "buy"> {
	const total = object(raw.total, "review.total", ["target", "currency", "decimal"]);
	const currency = text(total.currency, "review.total.currency");
	if (currency.length > 5) fail("review.total.currency", "has more than 5 characters");
	if (/[\d.,]/.test(currency)) fail("review.total.currency", "has a digit, a dot or a comma in it");
	if (total.decimal !== "." && total.decimal !== ",") fail("review.total.decimal", 'must be "." or ","');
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
	return {
		total: { target: target(total.target, "review.total.target"), currency, decimal: total.decimal },
		confirmation: target(raw.confirmation, "review.confirmation"),
		...(ready ? { ready } : {}),
		...(quantity === undefined ? {} : { quantity }),
	};
}

function review(value: unknown): Review {
	const raw = object(value, "review", ["total", "buy", "confirmation", "ready", "quantity"]);
	const buy = target(raw.buy, "review.buy");
	actsOnBotCheck("review.buy", buy);
	const { total, ...rest } = reviewParts(raw);
	return { total, buy, ...rest };
}

/** A text in lowercase with no spaces, hyphens and separators, except between two digits, so that `10.5` and `105` stay different. */
const plainText = (value: string): string =>
	value
		.normalize("NFKC")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.replace(/(?<![\p{N}\s\p{Pd}\/,·•|:()])[\s\p{Pd}\/,·•|:()]+|[\s\p{Pd}\/,·•|:()]+(?!\p{N}|[\s\p{Pd}\/,·•|:()])/gu, "");

/** True for a label that was not cut and not masked. */
export const isWhole = (shown: string | undefined): shown is string => shown !== undefined && !/…|\[redacted\]/.test(shown);

/** False for a text that the browser masks in each reply, such as a word that looks like a secret. No check of it can hold. */
export const isShown = (value: string): boolean => isWhole(redactText(value));

/** True when the page shows this text and nothing more. A label that was cut or masked never fits. */
export const fitsText = (shown: string | undefined, wanted: string): boolean =>
	isWhole(shown) && plainText(wanted) !== "" && plainText(shown) === plainText(wanted);

/** Parts of a text that a reply can leave out: a field, and an element with a name that looks like a secret. */
const LEFT_OUT = "[id],[name],[autocomplete],input,select,textarea";

/** The element of a CSS target, only when nothing but its own whole text gives it a name. A label from an attribute can differ from the text. */
export const ownText = (goal: string): string => `:is(${goal}):not(:has(${LEFT_OUT})):not([aria-label],[aria-labelledby],[alt],[title],[placeholder],label,label *)`;

const quoted = (value: string): string => `"${value.replace(/["\\]/g, "\\$&")}"`;

/** The element of a CSS target, only when the page has exactly this id on it. */
export const withId = (goal: string, id: string): string => `:is(${goal})[id=${quoted(id)}]`;

/** The labels that can name the element with this id. With no id that is known to be exact, each label for a field can. */
export const labelsFor = (id: string | undefined): string => (id === undefined ? "label[for]" : `label[for=${quoted(id)}]`);

function textTarget(goal: string, path: string): string {
	if (goal.trim().startsWith("getBy")) fail(path, "is a getBy locator. dg checks the text of this element, so it needs a CSS selector.");
	target(ownText(goal), path);
	return goal;
}

function directReview(value: unknown): DirectRecipe["review"] {
	const raw = object(value, "review", ["total", "confirmation", "ready", "quantity", "item"]);
	const { ready, quantity, ...base } = reviewParts(raw);
	if (!ready || !["address", "card"].every((name) => ready.some((entry) => entry.name === name))) return fail("review.ready", "needs the entries address and card with direct");
	const names = [...OWN_CHECKS, ...ready.map(({ name }) => name)];
	const twice = names.find((name, index) => names.indexOf(name) !== index);
	if (twice !== undefined) fail("review.ready", `has the name ${twice} two times, or dg uses it for another check`);
	if (quantity === undefined) return fail("review.quantity", "is required with direct");
	const line = object(raw.item, "review.item", ["target", "text"]);
	const goal = target(line.target, "review.item.target");
	actsOnBotCheck("review.item.target", goal);
	const wanted = text(line.text, "review.item.text");
	if (plainText(wanted) === "") fail("review.item.text", "needs a letter or a digit");
	if (!isShown(wanted) || wanted.replace(/\s+/g, " ").trim().length > LIMITS.label) fail("review.item.text", "has a part that the browser hides or cuts. dg cannot check it.");
	textTarget(base.total.target, "review.total.target");
	return { ...base, ready, quantity: textTarget(quantity, "review.quantity"), item: { target: textTarget(goal, "review.item.target"), text: wanted } };
}

const isDay = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

function terms(value: unknown, sites: readonly string[]): TermsFinding[] {
	return array(value, "terms", 1, LIMITS.terms).map((item, index): TermsFinding => {
		const path = at("terms", index);
		const entry = object(item, path, ["site", "source", "date", "bots"]);
		const site = text(entry.site, at(path, "site"));
		if (!sites.includes(site)) return fail(at(path, "site"), "is not a site of this recipe");
		const source = text(entry.source, at(path, "source"));
		const page = URL.canParse(source) ? new URL(source) : undefined;
		const web = page?.protocol === "https:" || (page?.protocol === "http:" && LOOPBACK_HOSTS.has(page.hostname));
		if (!page || !web || page.username !== "" || page.password !== "" || page.href.length > LIMITS.source)
			return fail(at(path, "source"), `must be the https address of the page that was read, at most ${LIMITS.source} characters`);
		if (/[?#]/.test(page.href)) return fail(at(path, "source"), "must have no part from ? or #. Each run prints this address, and such a part can hold a secret.");
		if (![page.pathname, decoded(page.pathname)].every(isShown)) return fail(at(path, "source"), "has a path that looks like a secret. Each run prints this address.");
		const date = text(entry.date, at(path, "date"));
		if (!isDay(date)) return fail(at(path, "date"), "must be the day of the read, such as 2027-01-15");
		if (entry.bots !== "not-allowed" && entry.bots !== "no-statement") return fail(at(path, "bots"), "must be not-allowed or no-statement");
		return { site, source: page.href, date, bots: entry.bots };
	});
}

function drop(value: unknown): { reload: boolean } {
	if (value === undefined) return { reload: true };
	const raw = object(value, "drop", ["reload"]);
	if (typeof raw.reload !== "boolean") return fail("drop.reload", "must be true or false");
	return { reload: raw.reload };
}

function refuseBuyTarget(items: Step[], path: string, buy: string): void {
	const plain = (selector: string): string => selector.trim().replace(/\s+/g, " ");
	items.forEach((item, index) => {
		if (item.verb !== "open" && plain(item.target) === plain(buy)) fail(at(at(path, index), "target"), "is the buy target. Only review.buy holds it.");
	});
}

/** Checks a recipe value and returns it with defaults applied; throws a DgCliError that names the failing path. */
export function parseRecipe(value: unknown): AnyRecipe {
	const direct = typeof value === "object" && value !== null && "direct" in value;
	const raw = object(value, "", ["version", "shop", "origins", "terms", "stopIf", "review", ...(direct ? ["direct"] : ["signedIn", "signIn", "drop", "pages"])]);
	if (raw.version !== 1) fail("version", "must be 1");
	const shop = text(raw.shop, "shop");
	if (!SHOP_NAME.test(shop)) fail("shop", "must be lowercase letters, digits and hyphens, at most 40 characters");
	const origins = array(raw.origins, "origins", 1, LIMITS.origins).map((item, index) => origin(item, at("origins", index)));
	const stopIf =
		raw.stopIf === undefined
			? undefined
			: array(raw.stopIf, "stopIf", 0, LIMITS.stopIf).map((item, index): StopIf => {
					const path = at("stopIf", index);
					const entry = object(item, path, ["name", "target"]);
					return { name: text(entry.name, at(path, "name")), target: target(entry.target, at(path, "target")) };
				});
	const found = raw.terms === undefined ? undefined : terms(raw.terms, direct ? [...origins, SHOP_PAY_ORIGIN] : origins);
	const shared = { version: 1, shop, ...(found ? { terms: found } : {}), ...(stopIf ? { stopIf } : {}) } as const;
	if (direct) {
		if (raw.direct !== "shopify-cart-link") return fail("direct", "must be shopify-cart-link");
		const [site] = origins;
		if (site === undefined || origins.length !== 1) return fail("origins", "needs exactly one site with direct");
		return { ...shared, origins: [site], direct: raw.direct, review: directReview(raw.review) };
	}
	const signedIn = target(raw.signedIn, "signedIn");
	const signIn = raw.signIn === undefined ? undefined : steps(raw.signIn, "signIn", origins, true, 0, LIMITS.signIn);
	const pageList = array(raw.pages, "pages", 1, LIMITS.pages).map((item, index): Page => {
		const path = at("pages", index);
		const page = object(item, path, ["name", "steps"]);
		return { name: text(page.name, at(path, "name")), steps: steps(page.steps, at(path, "steps"), origins, false, 1, LIMITS.pageSteps) };
	});
	if (pageList.reduce((sum, page) => sum + page.steps.length, 0) > LIMITS.pageSteps) fail("pages", `have more than ${LIMITS.pageSteps} steps in total`);
	const checked = review(raw.review);
	if (signIn) refuseBuyTarget(signIn, "signIn", checked.buy);
	pageList.forEach((page, index) => refuseBuyTarget(page.steps, at(at("pages", index), "steps"), checked.buy));

	return {
		...shared,
		origins,
		signedIn,
		...(signIn ? { signIn } : {}),
		drop: drop(raw.drop),
		pages: pageList,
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

/** The hash of what a test drive proves. `terms` steers no step. The text of a direct recipe names one item, so it can change with the item. */
export function recipeHash(recipe: AnyRecipe): string {
	const { terms: _, ...steered } = recipe;
	const proven = isDirect(recipe) ? { ...steered, review: { ...recipe.review, item: { ...recipe.review.item, text: "" } } } : steered;
	return createHash("sha256").update(JSON.stringify(sortKeys(proven))).digest("hex");
}
