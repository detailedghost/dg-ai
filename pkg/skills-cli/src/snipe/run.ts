import { randomUUID } from "node:crypto";
import type { AlertResult } from "./alert";
import { sleepUntil } from "./clock";
import { DEADLINE_MS, type Driver, type DriverReply, type DriverVerb, type ReplyClass, type SendOptions, type Sleep, isRefGone, markerRefs, parseCount, parseCurrent } from "./driver";
import { sendBuyClick } from "./buy";
import { CART_PATH, type ProductRead, STOREFRONT_PATH, checkoutLink, fetchStatus, fitsVariant, isCheckoutPage, parseCart, parseProduct, parseStorefront, productHandle } from "./direct";
import { CHECKOUT_FORM, type CheckoutReport, checkShopOrder, readMethods } from "./checkout";
import { SHOP_PAY_ORIGIN, isPaymentOrigin, reviewsOnShopPay, selectedAddress } from "./payment";
import { type Direct, type Recipe, type Step, plainWord, recipeHash } from "./recipe";
import { type CheckoutProof, type OrderRecord, type Proof, orderKey } from "./store";
import { amountToMinor, formatAmount, parseTotal } from "./total";

export const LEAD_MS = 120_000;
export const WATCH_POLL_MS = 250;
export const LAST_GUARD_MS = 5_000;
export const WATCH_GUARD_MS = 2_000;
export const RELOAD_GAP_MS = 5_000;
export const RELOAD_JITTER_MS = 1_000;
export const MAX_RELOADS = 25;
export const WATCH_WINDOW_MS = 120_000;

const POLL_MS = 100;
const MARK_SPARE_MS = 300;
const MARK_MIN_MS = 300;
const MARK_MAX_MS = 3_000;
const MARK_CHECK_MS = 1_000;
const EARLY_RELOADS_MS = [1_500, 3_000, 5_000];
const EARLY_GAP_MS = 1_000;
const EARLY_JITTER_MS = 150;
const CHECKOUT_LEAVE_MS = 3_000;
const VALUES_ASK_MS = 75_000;
const PAGE_CHANGE_MS = 5_000;
const REVIEW_TRIES = 3;
const TARGET_WAIT_MS = 15_000;
const UNMASK_MINUTES = 5;
const MAX_ALERT_CHARS = 300;
const CONFIRM_WAIT_MS = 30_000;
const CONFIRM_POLL_MS = 500;
const PAY_VISIT_POLL_MS = 500;
const PAY_DRAW_MS = 8_000;
const SHOP_PAGE_READ_MS = 8_000;
const SHOP_PAGE_BUY_MS = 2_000;

const CHALLENGE_TITLE = /captcha|are you human|verify you are human|just a moment|attention required|access denied|too many requests|\b429\b|waiting room|queue/i;
const CHALLENGE_PATH = /\/(checkpoint|challenge|captcha)(\/|$)/i;
const CHALLENGE_SELECTORS =
	'iframe[src*="recaptcha"], iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs.com"], iframe[src*="captcha-delivery.com"], iframe[src*="geo.captcha"], #challenge-form, [id^="px-captcha"], [data-sitekey], .h-captcha, .g-recaptcha, .cf-turnstile';

const PROMPT_SELECTORS = 'input[type="password"], input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]';

export type RunMode = "dry-run" | "stop-at-review" | "buy";
export type RunOptions = { item: string; shown: string; mode: RunMode; at?: Date; atText?: string; find?: string; maxTotal?: string; orderKey?: string; allowRepeat?: boolean; payByHand?: boolean };
export type RunDeps = {
	driver: Driver;
	now: () => Date;
	sleep: Sleep;
	random?: () => number;
	shopPay?: string;
	log: (line: string) => void;
	alert?: (text: string) => Promise<AlertResult>;
	saveProof?: (proof: Proof) => Promise<void>;
	saveCheckout?: (origin: string, seen: Omit<CheckoutProof, "direct">) => Promise<void>;
	saveOrder?: (...records: OrderRecord[]) => Promise<void>;
	standingOrder?: (key: string) => OrderRecord | undefined;
};
export type StepResult = {
	page: string;
	name: string;
	verb: Step["verb"];
	result: "found" | "missing" | "ambiguous" | "done" | "failed" | "not-reached";
};
export type RunStatus = "dry-run-passed" | "dry-run-failed" | "at-review" | "bought" | "unknown" | "stopped";
export type RunResult = {
	run: string;
	shop: string;
	item: string;
	mode: RunMode;
	status: RunStatus;
	reason: string | null;
	page: string | null;
	step: string | null;
	steps: StepResult[];
	total: string | null;
	maxTotal: string | null;
	checkout: CheckoutReport | null;
	at: string | null;
	startsIn: number | null;
	leadOk: boolean | null;
	startedAt: string;
	firedAt: string | null;
	endedAt: string;
	alert: AlertResult["alert"] | null;
	notice: AlertResult["notice"] | null;
};

type Outcome = { status: RunStatus; reason: string | null };
type Mark = { refs: string[] | undefined };
type Where = { page: string | null; step: string | null };

class Stop extends Error {
	constructor(readonly reason: string) {
		super(reason);
	}
}

/** The tab of the run or its group is gone. Before the time, the run opens its own tab again. */
class NoTab extends Stop {
	constructor() {
		super("no-tab");
	}
}

/** Ends the run at a payment page, where only the human acts. */
class AtPayment extends Error {}

const STOP_REASON: Record<Exclude<ReplyClass, "ok">, string> = {
	"stopped-by-human": "stopped-by-human",
	"phi-site": "phi-site",
	"site-not-allowed": "site-not-allowed",
	"no-session": "no-session",
	"no-tab": "no-tab",
	timeout: "browser-timeout",
	"browser-error": "browser-error",
	"not-found": "browser-error",
	ambiguous: "browser-error",
	disabled: "browser-error",
	"page-changed": "browser-error",
	"reply-lost": "browser-error",
};

const GRANT_REASON: Partial<Record<ReplyClass, string>> = { "browser-error": "sign-in-needed", timeout: "sign-in-needed" };
const WAITS: ReadonlySet<ReplyClass> = new Set(["not-found", "disabled", "ambiguous", "page-changed"]);
const READS: ReadonlySet<DriverVerb> = new Set(["current", "count", "selection"]);
const SESSION_ENDED: ReadonlySet<string> = new Set(["stopped-by-human", "no-session"]);
const ENDS_RUN: ReadonlySet<ReplyClass> = new Set(["stopped-by-human", "phi-site", "site-not-allowed", "no-session"]);
const LINK_UNCERTAIN: ReadonlySet<ReplyClass> = new Set(["timeout", "reply-lost", "browser-error"]);
const ACTS_ON_PAGE: ReadonlySet<Step["verb"]> = new Set(["click", "open"]);

const hasTarget = (step: Step): step is Exclude<Step, { verb: "open" }> => step.verb !== "open";
const isCredential = (step: Step): boolean => step.verb === "fill" && "credential" in step;

function sendArgs(step: Step): [DriverVerb, string[], SendOptions?] {
	if (step.verb === "open") return ["open", [step.url]];
	if (step.verb === "fill") return "credential" in step ? ["fill", [step.target], { credential: step.credential }] : ["fill", [step.target, step.value]];
	return [step.verb, [step.target]];
}

type CheckoutLink = "closed" | "opened" | "uncertain";
const CHECKOUT_TEXT: Record<CheckoutLink | "ordered", string> = {
	closed: "",
	opened: " The checkout link was opened. Finish by hand in your browser. Do not run again.",
	ordered: " Check your orders in the shop. Do not run again.",
	uncertain: " The checkout link may be open. Check your browser before you run again.",
};

function alertText(shop: string, outcome: Outcome, total: string | null, step: string | null, checkout: CheckoutLink): string {
	if (outcome.status === "bought") return `snipe ${shop}: bought, total ${total}`;
	if (outcome.status === "unknown")
		return `snipe ${shop}: the buy click was sent and no confirmation was seen. Check your orders in the shop. Do not run again before you check.`;
	if (outcome.reason === "payment-page")
		return `snipe ${shop}: at-review (payment-page) The checkout is open in your browser. Check the item, the quantity and the total, then pay by hand. Do not run again.`;
	const checked = outcome.reason === "checkout-not-ready" || outcome.reason === "quantity-not-one" || outcome.reason === "item-not-confirmed";
	return [
		`snipe ${shop}: ${outcome.status} (${outcome.reason})`,
		total === null ? "" : ` total ${total}`,
		checked && step !== null ? ` Check: ${step}.` : "",
		outcome.status === "at-review" ? " The page is open in your browser." : "",
		outcome.status === "stopped" ? CHECKOUT_TEXT[outcome.reason === "already-ordered" ? "ordered" : checkout] : "",
	]
		.join("")
		.slice(0, MAX_ALERT_CHARS);
}

const originOf = (url: string): string => {
	try {
		return new URL(url).origin;
	} catch {
		return "";
	}
};

const LINKS = "a, [role=link]";
const linkTarget = (name: string, exact = false): string => `getByRole('link', { name: '${name.replaceAll("'", "\\'")}'${exact ? ", exact: true" : ""} })`;

const pathOf = (url: string): string => {
	try {
		return new URL(url).pathname;
	} catch {
		return "";
	}
};

const pageOf = (url: string): string => `${originOf(url)}${pathOf(url)}`;

type Phase = "signIn" | "item" | "checkout";

const routeOf = (url: string): string => /^#!?\/.*/.exec(new URL(url).hash)?.[0] ?? "";

/** True for the same path and hash route with every query value of the item kept, except the variant; the shop may add values. */
const sameItem = (item: string, url: string): boolean => {
	if (pageOf(item) !== pageOf(url) || routeOf(item) !== routeOf(url)) return false;
	const query = new URL(url).searchParams;
	return [...new URL(item).searchParams].every(([name, value]) => name === "variant" || query.getAll(name).includes(value));
};

const addressOf = (url: string): string => {
	try {
		return `${pageOf(url)}${new URL(url).search}`;
	} catch {
		return url;
	}
};

/** Runs a recipe in the browser: a dry run counts the first page; any other run goes through the pages to the review page and stops there. */
export async function runRecipe(recipe: Recipe, options: RunOptions, deps: RunDeps): Promise<RunResult> {
	const startedAt = deps.now();
	const run = randomUUID();
	const startsIn = options.at ? Math.floor((options.at.getTime() - startedAt.getTime()) / 1000) : null;
	const steps: StepResult[] = recipe.pages.flatMap((page) =>
		page.steps.map((step) => ({ page: page.name, name: step.name, verb: step.verb, result: "not-reached" as const })),
	);
	const offsets = recipe.pages.map((_, index) => recipe.pages.slice(0, index).reduce((sum, page) => sum + page.steps.length, 0));
	const reviewStep = (name: string): StepResult => {
		const found = steps.find((step) => step.page === "review" && step.name === name);
		if (found) return found;
		const added: StepResult = { page: "review", name, verb: "check", result: "not-reached" };
		steps.push(added);
		return added;
	};
	for (const entry of recipe.review.ready ?? []) reviewStep(entry.name);
	if (recipe.review.quantity) reviewStep("quantity");
	if (recipe.review.item) reviewStep("item");
	const shopPay = deps.shopPay ?? SHOP_PAY_ORIGIN;
	const onShopPay = reviewsOnShopPay(recipe, shopPay);
	/** The name to look for on a list page. With a product address the run stays on that page, and the name is only a check of the order. */
	const listed = productHandle(options.item) === undefined ? options.find : undefined;
	const findStep: StepResult | undefined = listed === undefined ? undefined : { page: "find", name: listed, verb: "click", result: "not-reached" };
	if (findStep) steps.push(findStep);
	const directStep: StepResult = { page: "direct", name: "checkout link", verb: "open", result: "not-reached" };
	if (recipe.direct) steps.push(directStep);
	let directOn = recipe.direct !== undefined;
	let checkout: CheckoutLink = "closed";
	let checkoutReport: CheckoutReport | null = null;
	let linkOrigin: string | undefined;
	let reloads = 0;

	const first = recipe.pages[0] as Recipe["pages"][number];
	let where: Where = { page: null, step: null };
	let total: string | null = null;
	let firedAt: Date | null = null;
	const random = deps.random ?? Math.random;
	const firedAtText = (): string | null => (firedAt as Date | null)?.toISOString() ?? null;
	const granted = new Set<string>();
	const buying = options.mode === "buy" && options.maxTotal !== undefined;
	let itemKey = options.orderKey;

	let pageChanges = 0;
	const stopFor = (reply: DriverReply): Stop => {
		const reason = STOP_REASON[reply.class as Exclude<ReplyClass, "ok">];
		if (reason === "no-tab") return new NoTab();
		if (reason === "browser-error") deps.log(`snipe: the browser answered: ${reply.text.replace(/\s+/g, " ").slice(0, 200)}`);
		return new Stop(reason);
	};
	const lastClick = recipe.pages.flatMap((page) => page.steps).findLast((step) => step.verb === "click");
	let pastCheckout = false;
	let buySent = false;
	/** The address of the tab from the tab list, the one read that raises no site question. */
	const tabAddress = async (): Promise<string | undefined> => {
		const reply = await deps.driver.send("tabs", []);
		if (ENDS_RUN.has(reply.class)) throw stopFor(reply);
		return reply.class === "ok" ? selectedAddress(reply.text) : undefined;
	};
	/** True on the Shop Pay page that the checkout link of this run opened, when its review is proven. */
	const paysAt = (origin: string): boolean => onShopPay && options.payByHand !== true && checkout === "opened" && origin === shopPay;
	const stopAtPayment = (address: string | undefined): void => {
		if (address === undefined) return;
		const origin = originOf(address);
		if (paysAt(origin)) return;
		if (isPaymentOrigin(origin) || (buySent && !recipe.origins.includes(origin))) throw new AtPayment();
		if (!recipe.origins.includes(origin)) throw new Stop("off-site");
	};
	/** After the last checkout click, looks at the address before each read, so that no read reaches a payment page. An unknown address stops the run. */
	const paymentCheck = async (): Promise<void> => {
		if (!pastCheckout) return;
		const deadline = deps.now().getTime() + PAGE_CHANGE_MS;
		for (;;) {
			const address = await tabAddress();
			if (address !== undefined) return stopAtPayment(address);
			if (deps.now().getTime() >= deadline) throw new Stop("browser-error");
			await deps.sleep(POLL_MS);
		}
	};
	/** Waits for the tab to leave an address and reads only the tab list. */
	const leaves = async (from: string | undefined, ms: number): Promise<boolean> => {
		if (from === undefined) return false;
		const deadline = deps.now().getTime() + ms;
		for (;;) {
			const address = await tabAddress();
			stopAtPayment(address);
			if (address !== undefined && address !== from) return true;
			if (deps.now().getTime() >= deadline) return false;
			await deps.sleep(POLL_MS);
		}
	};
	/** Sends the action that opens the checkout, once. A lost reply counts as done when the tab goes to another address. */
	const sendCheckout = async (verb: DriverVerb, args: string[], from: string | undefined): Promise<DriverReply> => {
		const reply = await deps.driver.send(verb, args);
		if (reply.class === "ok") {
			pastCheckout = true;
			await leaves(from, CHECKOUT_LEAVE_MS);
			return reply;
		}
		if (reply.class === "reply-lost" && (await leaves(from, TARGET_WAIT_MS))) {
			pastCheckout = true;
			return { class: "ok", text: "" };
		}
		if (reply.class === "timeout" || reply.class === "browser-error") {
			const address = await tabAddress();
			if (address !== undefined && paysAt(originOf(address))) {
				pastCheckout = true;
				return { class: "ok", text: "" };
			}
			if (address !== undefined && isPaymentOrigin(originOf(address))) throw new AtPayment();
		}
		return reply;
	};
	/** Sends a verb and repeats it for up to 5 s while the page changes: a request that ran nothing, or a read that lost its answer. */
	const send = async (verb: DriverVerb, args: string[]): Promise<DriverReply> => {
		const deadline = deps.now().getTime() + PAGE_CHANGE_MS;
		for (;;) {
			await paymentCheck();
			const reply = await deps.driver.send(verb, args);
			if (reply.class === "ok") return reply;
			if (!ENDS_RUN.has(reply.class) || reply.class === "site-not-allowed") await paymentCheck();
			const again = reply.class === "page-changed" || (reply.class === "reply-lost" && READS.has(verb));
			if (!again || deps.now().getTime() >= deadline) throw stopFor(reply);
			pageChanges += 1;
			await deps.sleep(POLL_MS);
		}
	};
	const read = <T>(parse: (text: string) => T, reply: DriverReply): T => {
		try {
			return parse(reply.text);
		} catch {
			throw new Stop("browser-error");
		}
	};
	let lastUrl: string | undefined;
	const current = async (): Promise<{ url: string; title: string }> => {
		const here = read(parseCurrent, await send("current", []));
		lastUrl = here.url;
		return here;
	};
	const count = async (target: string): Promise<{ matches: number; label: string | undefined }> => read(parseCount, await send("count", [target]));
	const probe = async (target: string): Promise<"found" | "missing" | "ambiguous"> => {
		const { matches } = await count(target);
		return matches === 1 ? "found" : matches === 0 ? "missing" : "ambiguous";
	};

	let itemLanded: string | undefined;
	let itemPage: string | undefined;
	/** Waits after an open until the tab shows the new page, since the extension answers open before the page changes. Gives `undefined` when the page never changed. */
	const settle = async (url: string, before: string | undefined): Promise<string | undefined> => {
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		let from = before;
		for (;;) {
			const here = await current();
			from ??= here.url;
			if (here.url !== from || addressOf(here.url) === addressOf(url)) return here.url;
			if (url === options.item && here.url === itemLanded) return here.url;
			if (CHALLENGE_TITLE.test(here.title) || CHALLENGE_PATH.test(pathOf(here.url))) return here.url;
			if (deps.now().getTime() >= deadline) return undefined;
			await deps.sleep(POLL_MS);
		}
	};
	/** Marks the document of the tab with up to three snapshot refs, which only that document holds. Undefined when it cannot be marked. */
	const mark = async (limitMs?: number): Promise<string[] | undefined> => {
		await paymentCheck();
		const reply = await deps.driver.send("snapshot", [], limitMs);
		if (SESSION_ENDED.has(reply.class) || reply.class === "no-tab") throw stopFor(reply);
		const refs = reply.class === "ok" ? markerRefs(reply.text) : [];
		if (refs.length > 0) return refs;
		deps.log("snipe: the page cannot be marked, so the run cannot tell when its next load is done");
		return undefined;
	};
	/** True when no ref of the mark is left. */
	const markGone = async (marker: string[], until = Number.POSITIVE_INFINITY): Promise<boolean> => {
		for (const ref of marker) {
			await paymentCheck();
			const left = until - deps.now().getTime();
			if (left <= 0) return false;
			const reply = await deps.driver.send("count", [ref], Math.min(DEADLINE_MS.count, left));
			if (ENDS_RUN.has(reply.class) || reply.class === "no-tab") throw stopFor(reply);
			if (!isRefGone(reply, ref)) return false;
		}
		return true;
	};
	/** Waits until the marked document is gone, so that no later request reaches the old page. */
	const newDocument = async (marker: string[] | undefined): Promise<void> => {
		if (!marker) return;
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			if (await markGone(marker, deadline)) return;
			const left = deadline - deps.now().getTime();
			if (left <= 0) return deps.log("snipe: the new page did not show within 15 s");
			await deps.sleep(Math.min(POLL_MS, left));
		}
	};
	/** Marks the page before an open of the address that the tab shows already, because the address then does not change. */
	const markSame = async (url: string): Promise<string[] | undefined> => {
		if (options.mode === "dry-run" || new URL(url).hash !== "") return undefined;
		const shown = await tabAddress();
		if (shown === undefined || (addressOf(shown) !== addressOf(url) && !(url === options.item && shown === itemLanded))) return undefined;
		return mark();
	};
	/** Opens an address, in a new tab when the tab of the run is gone. */
	const openPage = async (url: string): Promise<void> => {
		try {
			await send("open", [url]);
		} catch (error) {
			if (!(error instanceof NoTab)) throw error;
			deps.log("snipe: the agent tab is gone, so the run opens its own tab");
			await send("new", [url]);
		}
	};
	const visit = async (url: string): Promise<string | undefined> => {
		const before = lastUrl;
		const marker = await markSame(url);
		await openPage(url);
		await newDocument(marker);
		return settle(url, before);
	};
	const useItemKey = (url: string): void => {
		itemKey = orderKey(recipe.shop, new URL(url));
		if (buying && options.allowRepeat !== true && deps.standingOrder?.(itemKey)) throw new Stop("already-ordered");
	};
	/** Opens the item. A tab that already shows the page of a redirected item gives no change, so the run then goes through the start page of the shop. */
	const visitItem = async (): Promise<void> => {
		arriveAt((await visit(options.item)) ?? ((await visit(`${originOf(options.item)}/`)) === undefined ? undefined : await visit(options.item)));
	};
	const arriveAt = (landed: string | undefined): void => {
		if (!recipe.origins.includes(originOf(landed ?? lastUrl ?? ""))) throw new Stop("off-site");
		if (landed === undefined) throw new Stop("stuck");
		itemLanded = landed;
		itemPage = landed;
		if (listed === undefined) useItemKey(landed);
	};

	const challenged = async (known?: { url: string; title: string }): Promise<boolean> => {
		const here = known ?? await current();
		if (CHALLENGE_TITLE.test(here.title) || CHALLENGE_PATH.test(pathOf(here.url))) return true;
		return (await count(CHALLENGE_SELECTORS)).matches > 0;
	};
	const noChallenge = async (): Promise<void> => {
		deps.log("snipe: checking the page for a bot check");
		if (await challenged()) throw new Stop("challenge");
	};
	const originCheck = async (): Promise<{ url: string }> => {
		const here = await current();
		if (!recipe.origins.includes(originOf(here.url))) throw new Stop("off-site");
		return here;
	};
	const phiProbed = new Set<string>();
	const probePhi = async (url: string): Promise<void> => {
		const seen = pageChanges;
		await send("selection", []);
		if (pageChanges === seen) phiProbed.add(originOf(url));
	};
	let guarded: { url: string; changes: number } | undefined;
	/** Runs the checks again from the start until the page stays the same during all of them. */
	const steady = async (checks: () => Promise<void>): Promise<void> => {
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			const seen = pageChanges;
			await checks();
			if (pageChanges === seen) return;
			if (deps.now().getTime() >= deadline) return stuck();
		}
	};
	const guardOnce = async (): Promise<void> => {
		deps.log("snipe: checking the page for a bot check");
		const here = await current();
		if (CHALLENGE_TITLE.test(here.title) || CHALLENGE_PATH.test(pathOf(here.url))) throw new Stop("challenge");
		if (!recipe.origins.includes(originOf(here.url))) throw new Stop("off-site");
		if ((await count(CHALLENGE_SELECTORS)).matches > 0) throw new Stop("challenge");
		if (!phiProbed.has(originOf(here.url))) await probePhi(here.url);
		guarded = { url: here.url, changes: pageChanges };
	};
	const guard = (): Promise<void> => steady(guardOnce);
	const openItem = async (): Promise<void> => {
		deps.log("snipe: opening the item page");
		await visitItem();
		await probePhi(lastUrl ?? options.item);
		await noChallenge();
	};
	const stuck = async (): Promise<never> => {
		if (await challenged()) throw new Stop("challenge");
		await originCheck();
		throw new Stop("stuck");
	};

	const targetWait = async (target: string): Promise<void> => {
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			if ((await count(target)).matches === 1) return;
			if (deps.now().getTime() >= deadline) return stuck();
			await deps.sleep(POLL_MS);
		}
	};
	const stopIfCheck = async (): Promise<void> => {
		for (const entry of recipe.stopIf ?? []) {
			if ((await count(entry.target)).matches < 1) continue;
			where = { page: where.page, step: entry.name };
			throw new Stop("blocked");
		}
	};

	const ensureGrant = async (): Promise<void> => {
		const origin = originOf((await current()).url);
		if (granted.has(origin)) return;
		const reply = await deps.driver.send("unmask", [], undefined, { minutes: UNMASK_MINUTES });
		if (reply.class !== "ok") throw new Stop(GRANT_REASON[reply.class] ?? STOP_REASON[reply.class]);
		granted.add(origin);
	};
	const endUnmask = async (): Promise<void> => {
		const reply = await deps.driver.send("unmask", [], undefined, { off: true });
		if (reply.class === "ok") return void granted.clear();
		if (SESSION_ENDED.has(STOP_REASON[reply.class as Exclude<ReplyClass, "ok">])) {
			granted.clear();
			throw new Stop(STOP_REASON[reply.class as Exclude<ReplyClass, "ok">]);
		}
		throw new Stop("unmask-not-ended");
	};

	/** Stops the run when a click step could hit the buy control, which only `sendBuyClick` may click. Two CSS selectors are compared in the page; any other pair cannot be, so the buy control must not be there. */
	const refuseBuyControl = async (target: string): Promise<void> => {
		const { buy } = recipe.review;
		const css = !target.startsWith("getBy") && !buy.startsWith("getBy") && !/:has\(/i.test(buy);
		if ((await count(css ? `:is(${target}):is(${buy}, :is(${buy}) *, :has(${buy}))` : buy)).matches > 0) throw new Stop("buy-target");
	};

	const recheck = (phase: Phase): Promise<void> => (phase === "signIn" ? guard() : preAct());

	const stillGuarded = (url: string): boolean => guarded !== undefined && guarded.changes === pageChanges && url === guarded.url;

	/** Gives the address the action goes to, and checks the page again until it is the one that passed the last guard. */
	const readyToAct = async (phase: Phase, step: Step): Promise<string> => {
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			if (step.verb === "click") await refuseBuyControl(step.target);
			const { url } = await current();
			if (phase === "item" && itemPage !== undefined && !sameItem(itemPage, url)) throw new Stop("page-changed");
			if (stillGuarded(url)) return url;
			if (deps.now().getTime() >= deadline) return stuck();
			await recheck(phase);
		}
	};

	const act = async (phase: Phase, page: string, step: Step, slot: StepResult | undefined, lastCredential: boolean, until?: number): Promise<boolean> => {
		where = { page, step: step.name };
		const [verb, args, extra] = sendArgs(step);
		if (isCredential(step)) await ensureGrant();
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		let before: string | undefined;
		const last = step === lastClick && phase !== "signIn";
		for (;;) {
			const from = last ? await tabAddress() : undefined;
			const marker = step.verb === "open" ? await markSame(step.url) : undefined;
			before = hasTarget(step) ? await readyToAct(phase, step) : lastUrl;
			if (until !== undefined && deps.now().getTime() >= until) throw new Stop("not-released");
			if (last && slot) slot.result = "done";
			const reply = last ? await sendCheckout(verb, args, from) : await deps.driver.send(verb, args, undefined, extra);
			if (last && slot && reply.class !== "ok") slot.result = "not-reached";
			if (reply.class === "ok") {
				await newDocument(marker);
				break;
			}
			if (until !== undefined && WAITS.has(reply.class)) return false;
			if (slot) slot.result = "failed";
			if (!WAITS.has(reply.class)) throw stopFor(reply);
			if (deps.now().getTime() >= deadline) return stuck();
			await deps.sleep(POLL_MS);
			await recheck(phase);
		}
		if (step.verb === "open") {
			const landed = await settle(step.url, before);
			if (landed === undefined) return stuck();
			if (phase === "item") itemPage = landed;
		}
		if (slot) slot.result = "done";
		if (lastCredential && granted.size > 0) await endUnmask();
		if (ACTS_ON_PAGE.has(step.verb)) await guard();
		return true;
	};

	const signIn = async (): Promise<void> => {
		const list = recipe.signIn;
		if (!list) throw new Stop("sign-in-needed");
		deps.log("snipe: signing in");
		const lastCredential = list.findLastIndex(isCredential);
		if (lastCredential >= 0) await ensureGrant();
		for (const [index, step] of list.entries()) await act("signIn", "signIn", step, undefined, index === lastCredential);
		await visitItem();
		await noChallenge();
	};

	const directOff = (why: string): false => {
		directOn = false;
		deps.log(`snipe: the checkout link is not used: ${why}`);
		return false;
	};
	const directRead = async (args: string[], timeoutMs: number | undefined, extra: SendOptions): Promise<DriverReply> => {
		const deadline = deps.now().getTime() + PAGE_CHANGE_MS;
		for (;;) {
			const reply = await deps.driver.send("fetch", args, timeoutMs, extra);
			if (ENDS_RUN.has(reply.class) || reply.class === "no-tab") throw stopFor(reply);
			if ((reply.class !== "page-changed" && reply.class !== "reply-lost") || deps.now().getTime() >= deadline) return reply;
			pageChanges += 1;
			await deps.sleep(POLL_MS);
		}
	};
	let fromApi = false;
	let productTested = false;
	/** Reads the variants from the product file, or from the Storefront API when the list in the file cannot be read. A later read uses the source that worked. */
	const readProduct = async (handle: string, addresses: readonly string[]): Promise<ProductRead | undefined> => {
		if (!fromApi) {
			const reply = await directRead([`/products/${handle}.js`], undefined, { values: true });
			if (reply.class !== "ok") return undefined;
			const product = parseProduct(reply.text, addresses);
			if (product.kind === "rate-limited") throw new Stop("challenge");
			if (product.kind !== "unreadable") return product;
			deps.log("snipe: the product file cannot be read, so the run asks the shop API");
		}
		const reply = await directRead([STOREFRONT_PATH], undefined, { values: true, variantsOf: decodeURIComponent(handle) });
		if (reply.class !== "ok") return undefined;
		const product = parseStorefront(reply.text, addresses);
		if (product.kind === "rate-limited") throw new Stop("challenge");
		fromApi = product.kind !== "unreadable";
		return product;
	};
	/** Stops when the cart holds an item, because the checkout link adds one more. It never empties the cart. A buy also needs a cart that can be read. */
	const cartCheck = async (): Promise<void> => {
		where = { page: first.name, step: "cart" };
		const reply = directOn ? await directRead([CART_PATH], undefined, { values: true }) : undefined;
		const cart = reply?.class === "ok" ? parseCart(reply.text) : undefined;
		if (cart?.kind === "rate-limited") throw new Stop("challenge");
		if (cart?.kind === "count") {
			if (cart.items > 0) throw new Stop("cart-not-empty");
			return deps.log("snipe: the cart is empty");
		}
		if (buying) throw new Stop("cart-not-known");
		deps.log("snipe: the cart cannot be read. Check that it is empty.");
	};
	/** Asks for the values approval of the browser before the drop, so the question does not cost time at the drop. */
	const prepareDirect = async (): Promise<void> => {
		if (recipe.direct === undefined) return;
		await askValues();
		await cartCheck();
	};
	const askValues = async (): Promise<void> => {
		if (!directOn) return;
		const reply = await directRead([pathOf(lastUrl ?? options.item)], VALUES_ASK_MS, { values: true, head: true });
		if (reply.class !== "ok") return void directOff("the browser did not allow the product data");
		if (["429", "430"].includes(fetchStatus(reply.text) ?? "")) throw new Stop("challenge");
		const handle = productHandle(lastUrl ?? options.item);
		if (!options.at || handle === undefined || productTested) return;
		productTested = true;
		await readProduct(handle, [options.item, lastUrl ?? options.item]);
	};
	const onShopPage = (url: string): boolean => isCheckoutPage(url) && !paysAt(originOf(url));
	const shopTargets = recipe.checkout ?? (onShopPay ? undefined : recipe.review);
	const shopMarks = [CHECKOUT_FORM, ...(shopTargets ? [shopTargets.total.target] : []), ...(onShopPay || !recipe.checkout ? [] : [recipe.review.total.target])];
	/** True when the checkout page of the shop shows its own form or a total, so no hand-over to Shop Pay comes. */
	const shopFormShown = async (): Promise<boolean> => {
		for (const mark of shopMarks) if ((await count(mark)).matches > 0) return true;
		return false;
	};
	/** Stops when the confirmation shows already, so that the human is not asked to pay again. */
	const notOrdered = async (): Promise<void> => {
		if ((await count(recipe.review.confirmation)).matches >= 1) throw new Stop("already-ordered");
	};
	/** A test drive saves which checkout the shop has. With `direct`, only the page behind the checkout link counts. */
	const keepCheckout = async ({ type, methods }: Pick<CheckoutReport, "type" | "methods">): Promise<void> => {
		if (options.mode !== "stop-at-review") return;
		if (recipe.direct && linkOrigin === undefined) return deps.log("snipe: the checkout link was not used, so this run does not prove the checkout of the shop");
		try {
			await deps.saveCheckout?.(linkOrigin ?? originOf(options.item), { type, methods: [...methods], provenAt: deps.now().toISOString(), run });
		} catch {
			throw new Stop("state-error");
		}
	};
	/** Reads the order and the payment methods on the checkout page of the shop. dg never pays there. False when the tab went on to Shop Pay. */
	const readShopPage = async (): Promise<boolean> => {
		deps.log("snipe: the checkout stays on the page of the shop, so the run reads the order there and does not pay");
		await stopIfCheck();
		const page = { count, now: deps.now, sleep: deps.sleep };
		const quick = options.mode === "buy";
		const started = deps.now().getTime();
		const words = [...(options.find === undefined ? [] : [options.find]), ...(shopTargets?.item?.words ?? [])];
		const maxMinor = options.maxTotal === undefined ? undefined : amountToMinor(options.maxTotal);
		const want = { words, maxMinor };
		const early = shopTargets && (await checkShopOrder(page, shopTargets, want, { ms: quick ? SHOP_PAGE_BUY_MS : SHOP_PAGE_READ_MS, endOnPending: quick }));
		const methods = await readMethods(page, quick ? 0 : Math.max(0, started + SHOP_PAGE_READ_MS - deps.now().getTime()));
		const settled = early?.order.totalFinal === true;
		const read = shopTargets && (await checkShopOrder(page, shopTargets, want, { ms: settled && !quick ? SHOP_PAGE_BUY_MS : 0, ...(settled && early?.minor !== undefined ? { known: early.minor } : {}) }));
		await notOrdered();
		const address = await tabAddress();
		stopAtPayment(address);
		if (address !== undefined && !onShopPage(address)) return false;
		checkoutReport = { type: "shop-page", ...(read?.order ?? { item: null, quantity: null, total: null, totalFinal: false }), ...methods, fault: read ? read.fault : "no-checkout-targets" };
		await keepCheckout(checkoutReport);
		return true;
	};
	/** Hands the checkout page of the shop to the human once it shows its form, or at once with `now`. False means that the run goes on. */
	const shopPageEnds = async (now = false): Promise<boolean> => {
		await notOrdered();
		if (!now && !(await shopFormShown())) return false;
		await noChallenge();
		return readShopPage();
	};
	/** Opens the checkout link of the one available variant. False means that nothing was opened and the click flow can go on. */
	const goDirect = async (until?: number): Promise<boolean> => {
		if (!directOn) return false;
		if (until !== undefined) firedAt ??= deps.now();
		where = { page: directStep.page, step: directStep.name };
		const { url } = await current();
		const handle = productHandle(url);
		if (handle === undefined) return directOff("the item address has no product name");
		const intended = productHandle((listed === undefined ? itemLanded : itemPage) ?? url);
		if (onShopPay && intended !== handle) return directOff("the page shows another product than the item");
		if (stillGuarded(url)) await stopIfCheck();
		else await preAct();
		let variant: number | undefined;
		const lead = first.steps.find(hasTarget);
		for (let reads = 1; ; reads++) {
			const started = deps.now().getTime();
			if (until !== undefined && started >= until) throw new Stop("not-released");
			const product = await readProduct(handle, [options.item, itemPage ?? url, url]);
			if (product === undefined) return directOff("the browser did not read the product data");
			if (product.kind === "unusable" || product.kind === "unreadable") return directOff(product.why);
			if (product.kind === "variant") {
				deps.log(`snipe: the variant comes from the ${fromApi ? "shop API" : "product file"}`);
				variant = product.id;
				break;
			}
			if (until === undefined) return directOff(product.kind === "missing" ? "the shop has no product file" : "no variant is available");
			if (product.kind === "missing") {
				if (listed !== undefined) return directOff("the shop has no product file");
				if (recipe.drop.reload && reads > 1 && reloads < MAX_RELOADS) {
					const marker = await mark();
					reloads += 1;
					await send("reload", []);
					await newDocument(marker);
				}
				if (lead && (await count(lead.target)).matches === 1) return directOff("the shop has no product file");
			}
			const next = listed === undefined ? reloadAfter(until - WATCH_WINDOW_MS, started, reads) : started + RELOAD_GAP_MS + (2 * random() - 1) * RELOAD_JITTER_MS;
			await deps.sleep(Math.max(0, Math.min(next, until) - deps.now().getTime()));
			await preAct();
		}
		await preAct();
		const from = await tabAddress();
		const before = await readyToAct("item", { name: directStep.name, verb: "open", url });
		if (!fitsVariant(before, variant)) return directOff("the page changed to another variant");
		if (onShopPay && originOf(before) !== originOf(options.item)) return directOff("the item is on another site than its address, so use the address of that site");
		if (until !== undefined && deps.now().getTime() >= until) throw new Stop("not-released");
		deps.log("snipe: opening the checkout link");
		checkout = "opened";
		linkOrigin = originOf(before);
		directStep.result = "done";
		const reply = await sendCheckout("open", [checkoutLink(recipe.direct as Direct, originOf(before), variant)], from);
		if (reply.class !== "ok") {
			checkout = "closed";
			directStep.result = "failed";
			if (LINK_UNCERTAIN.has(reply.class)) checkout = "uncertain";
			throw stopFor(reply);
		}
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			const last = deps.now().getTime() >= deadline;
			const here = await current();
			if (addressOf(here.url) !== addressOf(before)) {
				if (!recipe.origins.includes(originOf(here.url))) throw new Stop("off-site");
				if (await challenged(here)) throw new Stop("challenge");
				const there = paysAt(originOf(here.url));
				if (there && last) {
					await stopIfCheck();
					throw new AtPayment();
				}
				if (onShopPage(here.url)) {
					if (await shopPageEnds(recipe.direct === "shopify-cart-link-any-payment" || last)) throw new AtPayment();
				} else if ((!onShopPay || there) && (await count(recipe.review.total.target)).matches >= 1) {
					if (there) {
						checkoutReport = { type: "shop-pay", item: null, quantity: null, total: null, totalFinal: false, methods: ["shop-pay"], notKnown: [], fault: null };
						await keepCheckout(checkoutReport);
					}
					return true;
				}
			}
			if (last) return stuck();
			await deps.sleep(POLL_MS);
		}
	};

	/** Leaves another site for the item. It reads only the tab list until the shop shows, since any other read raises a site question there. */
	const backToShop = async (): Promise<void> => {
		await openPage(options.item);
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			const address = await tabAddress();
			if (address !== undefined && originOf(address) === originOf(options.item)) {
				lastUrl = address;
				return arriveAt(await settle(options.item, undefined));
			}
			if (deps.now().getTime() >= deadline) throw new Stop("stuck");
			await deps.sleep(POLL_MS);
		}
	};

	/** Opens the start page of Shop Pay, so that its site question comes before the drop, and goes back to the item. A tab that ends on another site is only left again. */
	const visitShopPay = async (): Promise<void> => {
		await openPage(`${shopPay}/`);
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		let seen: string | undefined;
		for (;;) {
			const address = await tabAddress();
			if (address !== undefined && address === seen && originOf(address) !== originOf(options.item)) break;
			if (deps.now().getTime() >= deadline) return stuck();
			seen = address;
			await deps.sleep(PAY_VISIT_POLL_MS);
		}
		lastUrl = seen;
		if (originOf(seen as string) === shopPay) {
			await guard();
			return visitItem();
		}
		deps.log("snipe: the start page of Shop Pay went to another site");
		await backToShop();
	};

	const prepare = async (): Promise<void> => {
		deps.log("snipe: preparing");
		await openItem();
		const others = recipe.origins.filter((origin) => origin !== originOf(options.item) && !(onShopPay && origin === shopPay));
		for (const origin of others) {
			if ((await visit(`${origin}/`)) === undefined) return stuck();
			await guard();
		}
		if (onShopPay) await visitShopPay();
		else if (others.length > 0) await visitItem();
		if (onShopPay || others.length > 0) await noChallenge();
		where = { page: first.name, step: "signedIn" };
		deps.log("snipe: checking the sign-in");
		if ((await count(recipe.signedIn)).matches === 1) return prepareDirect();
		await signIn();
		where = { page: first.name, step: "signedIn" };
		if ((await count(recipe.signedIn)).matches !== 1) throw new Stop("sign-in-needed");
		await prepareDirect();
	};

	const preAct = (): Promise<void> =>
		steady(async () => {
			await stopIfCheck();
			await guardOnce();
		});

	const tryFind = async (target: string, until?: number): Promise<boolean> => {
		const exact = linkTarget(listed as string, true);
		const link = (await count(exact)).matches >= 1 ? exact : target;
		await refuseBuyControl(LINKS);
		const before = await current();
		if (until !== undefined && deps.now().getTime() >= until) throw new Stop("not-released");
		if (!stillGuarded(before.url)) {
			await preAct();
			return false;
		}
		const reply = await deps.driver.send("click", [`${link}.first()`]);
		if (reply.class === "ok") {
			const deadline = deps.now().getTime() + TARGET_WAIT_MS;
			const listed = addressOf(before.url);
			let here = await current();
			for (;;) {
				if (originOf(here.url) !== originOf(options.item)) throw new Stop("origin-changed");
				if (addressOf(here.url) !== listed) break;
				if (await challenged(here)) throw new Stop("challenge");
				if (deps.now().getTime() >= deadline) return stuck();
				await deps.sleep(POLL_MS);
				here = await current();
			}
			await guard();
			const landed = guarded?.url ?? here.url;
			if (originOf(landed) !== originOf(options.item)) throw new Stop("origin-changed");
			if (findStep) findStep.result = "done";
			useItemKey(landed);
			itemPage = landed;
			return true;
		}
		if (!WAITS.has(reply.class)) throw stopFor(reply);
		return false;
	};

	const findNow = async (): Promise<void> => {
		const find = listed as string;
		const target = linkTarget(find);
		where = { page: "find", step: find };
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			if ((await count(target)).matches >= 1) {
				await preAct();
				if (await tryFind(target)) return;
			}
			if (deps.now().getTime() >= deadline) return stuck();
			await deps.sleep(POLL_MS);
		}
	};

	const leadingOpens = async (): Promise<void> => {
		if (listed !== undefined) return;
		const lead = first.steps.findIndex(hasTarget);
		for (let index = 0; index < (lead < 0 ? first.steps.length : lead); index++) await act("item", first.name, first.steps[index] as Step, steps[index], false);
	};

	const pages = async (skipFirst = 0): Promise<void> => {
		for (const [pageIndex, page] of recipe.pages.entries()) {
			deps.log(`snipe: page ${page.name}`);
			const run = (index: number) => act(pageIndex === 0 ? "item" : "checkout", page.name, page.steps[index] as Step, steps[(offsets[pageIndex] as number) + index], false);
			let from = pageIndex === 0 ? skipFirst : 0;
			while (page.steps[from]?.verb === "open") await run(from++);
			const lead = page.steps[from];
			where = { page: page.name, step: lead?.name ?? null };
			if (lead && hasTarget(lead)) await targetWait(lead.target);
			await preAct();
			for (let index = from; index < page.steps.length; index++) await run(index);
		}
	};

	const promptShown = async (): Promise<boolean> => onShopPay && (await count(PROMPT_SELECTORS)).matches > 0;

	type OrderFault = { step: string; reason: string };
	/** Checks the ready targets, the item and the quantity of the order; gives the first one that is wrong. */
	const orderFault = async (): Promise<OrderFault | undefined> => {
		const { ready = [], item, quantity } = recipe.review;
		const missing: string[] = [];
		for (const entry of ready) {
			const found = (await count(entry.target)).matches >= 1;
			reviewStep(entry.name).result = found ? "done" : "failed";
			if (!found) missing.push(entry.name);
		}
		if (await promptShown()) missing.unshift("sign-in or code");
		let itemOk = true;
		if (item) {
			const line = await count(item.target);
			const shown = plainWord(line.label ?? "");
			const wanted = [...(options.find === undefined ? [] : [options.find]), ...(item.words ?? [])];
			itemOk = line.matches === 1 && wanted.every((word) => shown.includes(plainWord(word)));
			reviewStep("item").result = itemOk ? "done" : "failed";
		}
		const quantityOk = quantity === undefined || (await count(quantity)).matches === 1;
		if (quantity !== undefined) reviewStep("quantity").result = quantityOk ? "done" : "failed";
		if (missing[0] !== undefined) return { step: missing[0], reason: "checkout-not-ready" };
		if (!itemOk) return { step: "item", reason: "item-not-confirmed" };
		return quantityOk ? undefined : { step: "quantity", reason: "quantity-not-one" };
	};
	const atFault = ({ step, reason }: OrderFault): Outcome => {
		where = { page: "review", step };
		return { status: "at-review", reason };
	};

	/** Shop Pay draws its page in parts, so this waits until each target of the review shows, or a sign-in or code field does. */
	const shopPayDrawn = async (): Promise<void> => {
		const { ready = [], quantity, item, buy } = recipe.review;
		const targets = [...ready.map((entry) => entry.target), quantity, item?.target, buy].filter((target) => target !== undefined);
		const deadline = deps.now().getTime() + PAY_DRAW_MS;
		while (targets.length > 0 && deps.now().getTime() < deadline) {
			if ((await count(targets[0] as string)).matches >= 1) {
				targets.shift();
				continue;
			}
			if (await promptShown()) return;
			await deps.sleep(POLL_MS);
		}
	};

	const reviewAgain = async (tries: number): Promise<Outcome> => (tries < REVIEW_TRIES ? review(tries + 1) : { status: "at-review", reason: "page-changed" });

	/** Waits for the total of the review. The click flow can also end on the checkout page of the shop, which is then read at once. */
	const reviewOpens = async (): Promise<void> => {
		const deadline = deps.now().getTime() + TARGET_WAIT_MS;
		for (;;) {
			const url = await tabAddress();
			stopAtPayment(url);
			if (url !== undefined && onShopPage(url)) {
				if (await shopPageEnds()) throw new AtPayment();
			} else if ((await count(recipe.review.total.target)).matches === 1) return;
			if (deps.now().getTime() >= deadline) return stuck();
			await deps.sleep(POLL_MS);
		}
	};

	const review = async (tries = 0): Promise<Outcome> => {
		const seen = pageChanges;
		deps.log("snipe: reading the review page");
		where = { page: "review", step: null };
		await reviewOpens();
		if (onShopPay) {
			if (!paysAt(originOf((await originCheck()).url))) {
				await notOrdered();
				throw new AtPayment();
			}
			await shopPayDrawn();
		}
		await noChallenge();
		await stopIfCheck();
		const reviewed = (await originCheck()).url;
		if (onShopPay && !paysAt(originOf(reviewed))) throw new AtPayment();
		if (buying) await notOrdered();

		const fault = await orderFault();
		if (pageChanges !== seen) return reviewAgain(tries);
		if (fault) return atFault(fault);

		const shown = await count(recipe.review.total.target);
		const minor = shown.matches === 1 && shown.label !== undefined ? parseTotal(shown.label, recipe.review.total) : undefined;
		const buy = await count(recipe.review.buy);
		if (pageChanges !== seen) return reviewAgain(tries);
		if (minor === undefined) return { status: "at-review", reason: "total-unreadable" };
		total = formatAmount(minor);
		if (onShopPage(reviewed)) {
			await readShopPage();
			throw new AtPayment();
		}
		if (buy.matches === 1 && !buying) {
			try {
				await deps.saveProof?.({ hash: recipeHash(recipe), provenAt: deps.now().toISOString(), run });
			} catch {
				throw new Stop("state-error");
			}
		}
		if (!buying) return { status: "at-review", reason: options.mode === "stop-at-review" ? "stop-at-review" : "no-max-total" };
		if (minor > (amountToMinor(options.maxTotal as string) as number)) return { status: "at-review", reason: "over-max-total" };
		if (buy.matches !== 1) return stuck();
		return placeOrder(minor, seen, reviewed);
	};

	/** Looks once for the confirmation. A tab on a payment page or on another site is only waited on. */
	const confirmation = async (): Promise<Outcome | undefined> => {
		try {
			const here = await current();
			const plain = !CHALLENGE_TITLE.test(here.title) && !CHALLENGE_PATH.test(pathOf(here.url)) && recipe.origins.includes(originOf(here.url));
			const seen = pageChanges;
			if (plain && (await count(recipe.review.confirmation)).matches >= 1 && pageChanges === seen) return { status: "bought", reason: null };
			return (await challenged(here)) ? { status: "unknown", reason: "challenge-after-buy" } : undefined;
		} catch (error) {
			if (error instanceof AtPayment) return undefined;
			throw error;
		}
	};
	const awaitConfirmation = async (): Promise<Outcome> => {
		const deadline = deps.now().getTime() + CONFIRM_WAIT_MS;
		try {
			for (;;) {
				const started = deps.now().getTime();
				const found = await confirmation();
				if (found) return found;
				if (deps.now().getTime() >= deadline) return { status: "unknown", reason: "no-confirmation" };
				const rest = started + CONFIRM_POLL_MS - deps.now().getTime();
				if (rest > 0) await deps.sleep(rest);
			}
		} catch {
			return { status: "unknown", reason: "no-confirmation" };
		}
	};

	const placeOrder = async (minor: number, seen: number, reviewed: string): Promise<Outcome> => {
		if (!deps.saveOrder || itemKey === undefined) throw new Stop("state-error");
		await paymentCheck();
		const entry: OrderRecord = { key: itemKey, run, state: "buy-sent", at: deps.now().toISOString() };
		const keys = [...new Set([itemKey, ...(listed === undefined && options.orderKey !== undefined ? [options.orderKey] : [])])];
		try {
			await deps.saveOrder(...keys.map((key) => ({ ...entry, key })));
		} catch {
			throw new Stop("state-error");
		}
		const settle = async (state: OrderRecord["state"]): Promise<void> => {
			try {
				await deps.saveOrder?.(...keys.map((key) => ({ ...entry, key, state })));
			} catch {
				deps.log("snipe: the order record was not updated");
			}
		};
		let last: number | undefined;
		let samePage = false;
		let fault: OrderFault | undefined;
		try {
			await guard();
			if (onShopPay) await stopIfCheck();
			if (onShopPay) fault = await orderFault();
			const shown = await count(recipe.review.total.target);
			last = shown.matches === 1 ? parseTotal(shown.label ?? "", recipe.review.total) : undefined;
			samePage = (await current()).url === reviewed;
		} catch (error) {
			await settle("not-sent");
			throw error;
		}
		if (fault) {
			await settle("not-sent");
			return atFault(fault);
		}
		if (last !== minor) {
			await settle("not-sent");
			return { status: "at-review", reason: "total-changed" };
		}
		if (!samePage || pageChanges !== seen) {
			await settle("not-sent");
			return { status: "at-review", reason: "page-changed" };
		}
		buySent = true;
		pastCheckout = true;
		deps.log("snipe: sending the buy click");
		const reply = await sendBuyClick(deps.driver, recipe.review.buy);
		if (reply.class !== "ok" && reply.class !== "reply-lost") {
			if (WAITS.has(reply.class)) {
				await settle("not-sent");
				throw new Stop("buy-not-ready");
			}
			await settle("unknown");
			return { status: "unknown", reason: "buy-reply-lost" };
		}
		deps.log("snipe: waiting for the confirmation");
		const outcome = await awaitConfirmation();
		await settle(outcome.status === "bought" ? "bought" : "unknown");
		return outcome;
	};

	const dryRun = async (): Promise<Outcome> => {
		await withTab(openItem);
		deps.log("snipe: checking the sign-in and the steps of the first page");
		where = { page: first.name, step: "signedIn" };
		const signedIn = await probe(recipe.signedIn);
		if (findStep && listed !== undefined) {
			where = { page: "find", step: listed };
			findStep.result = (await count(linkTarget(listed))).matches >= 1 ? "found" : "missing";
			where = { page: first.name, step: "signedIn" };
			if (signedIn !== "found") return { status: "dry-run-failed", reason: "sign-in-needed" };
			where = { page: null, step: null };
			return { status: "dry-run-passed", reason: null };
		}
		for (const [index, step] of first.steps.entries()) {
			if (!hasTarget(step)) continue;
			where = { page: first.name, step: step.name };
			(steps[index] as StepResult).result = await probe(step.target);
		}
		const missing = first.steps.findIndex((step, index) => hasTarget(step) && steps[index]?.result !== "found");
		if (missing >= 0) {
			where = { page: first.name, step: (first.steps[missing] as Step).name };
			return { status: "dry-run-failed", reason: "missing-target" };
		}
		where = { page: first.name, step: "signedIn" };
		if (signedIn !== "found") return { status: "dry-run-failed", reason: "sign-in-needed" };
		where = { page: null, step: null };
		return { status: "dry-run-passed", reason: null };
	};

	/** A recipe with direct reloads sooner at the start of the watch, then at the normal pace. */
	const reloadAfter = (at: number, sentAt: number, reloads: number): number => {
		const early = recipe.direct ? EARLY_RELOADS_MS[reloads - 1] : undefined;
		if (early === undefined) return sentAt + RELOAD_GAP_MS + (2 * random() - 1) * RELOAD_JITTER_MS;
		return Math.max(sentAt + EARLY_GAP_MS, at + early + (2 * random() - 1) * EARLY_JITTER_MS);
	};

	/** Marks the page in the last seconds before the time, and again when the page drew its controls new. Each request has a limit, so the first reload is not late. */
	const markBefore = async (at: Date, clockDeps: { now: () => Date; sleep: Sleep }): Promise<Mark | undefined> => {
		const left = () => at.getTime() - deps.now().getTime() - MARK_SPARE_MS;
		if (!recipe.drop.reload || left() < MARK_MIN_MS) return undefined;
		const refs = await mark(Math.min(MARK_MAX_MS, left()));
		if (refs === undefined || left() < MARK_MIN_MS) return { refs };
		await sleepUntil(new Date(at.getTime() - MARK_CHECK_MS), clockDeps);
		if (left() < MARK_MIN_MS || !(await markGone(refs.slice(0, 1), at.getTime() - MARK_SPARE_MS))) return { refs };
		return left() < MARK_MIN_MS ? undefined : { refs: await mark(left()) };
	};

	const watch = async (at: Date, firstMark: Mark | undefined): Promise<number> => {
		const watchedIndex = listed === undefined ? first.steps.findIndex(hasTarget) : -1;
		const watched = watchedIndex >= 0 ? (first.steps[watchedIndex] as Exclude<Step, { verb: "open" }>) : undefined;
		if (listed === undefined && !watched) {
			firedAt = deps.now();
			return first.steps.length;
		}
		const name = listed ?? (watched as Step).name;
		const target = listed === undefined ? (watched as Exclude<Step, { verb: "open" }>).target : linkTarget(listed);
		const end = at.getTime() + WATCH_WINDOW_MS;
		let marked = firstMark;
		let nextReload = at.getTime();
		let nextGuard = at.getTime() + WATCH_GUARD_MS;
		deps.log("snipe: watching");
		where = { page: first.name, step: name };
		for (;;) {
			const started = deps.now().getTime();
			if (started >= end) throw new Stop("not-released");
			firedAt ??= new Date(started);
			if (recipe.drop.reload && reloads < MAX_RELOADS && started >= nextReload) {
				if (marked === undefined || (reloads > 0 && marked.refs !== undefined && (await markGone(marked.refs)))) marked = { refs: await mark() };
				const sentAt = deps.now().getTime();
				if (sentAt >= end) throw new Stop("not-released");
				await send("reload", []);
				await newDocument(marked.refs);
				marked = undefined;
				reloads += 1;
				if (reloads < MAX_RELOADS) nextReload = reloadAfter(at.getTime(), sentAt, reloads);
				await guard();
				nextGuard = deps.now().getTime() + WATCH_GUARD_MS;
			}
			const { matches } = await count(target);
			const ready = listed !== undefined ? matches >= 1 : watched !== undefined && matches === 1;
			if (ready) {
				await preAct();
				if (deps.now().getTime() >= end) throw new Stop("not-released");
				if (listed !== undefined) {
					if (await tryFind(target, end)) return 0;
				} else if (watched) {
					const slot = steps[watchedIndex];
					if (await act("item", first.name, watched, slot, false, end)) return watchedIndex + 1;
				}
			} else if (deps.now().getTime() >= nextGuard) {
				await guard();
				nextGuard = deps.now().getTime() + WATCH_GUARD_MS;
			}
			if (!ready && marked === undefined && recipe.drop.reload && reloads < MAX_RELOADS) marked = { refs: await mark() };
			const rest = started + WATCH_POLL_MS - deps.now().getTime();
			if (rest > 0) await deps.sleep(rest);
		}
	};

	/** Ends each grant that a lost tab left. A grant can end only from a page of its own site. */
	const endGrants = async (): Promise<void> => {
		for (const origin of [...granted]) {
			const landed = await visit(`${origin}/`);
			if (landed === undefined || originOf(landed) !== origin) throw new Stop("unmask-not-ended");
			await endUnmask();
		}
	};

	/** Runs a step before the time. When the tab goes away during it, the run opens its own tab one time and does the step again. */
	const withTab = async (step: () => Promise<void>, reopen: () => Promise<void> = visitItem): Promise<void> => {
		try {
			await step();
		} catch (error) {
			if (!(error instanceof NoTab)) throw error;
			lastUrl = undefined;
			await endGrants();
			await reopen();
			await step();
		}
	};

	const itemAgain = async (): Promise<void> => {
		await visitItem();
		await leadingOpens();
	};

	const timed = async (at: Date): Promise<Outcome> => {
		const clockDeps = { now: deps.now, sleep: deps.sleep };
		await withTab(prepare);
		const second = at.getTime() - deps.now().getTime() > LEAD_MS;
		const armed = (await deps.alert?.(`snipe ${recipe.shop}: armed for ${options.atText ?? at.toISOString()}`)) ?? { alert: "off", notice: "off" };
		if (armed.alert !== "sent" && !(armed.alert === "off" && armed.notice === "sent")) throw new Stop("alert-failed");
		deps.log("snipe: armed");
		if (second) {
			deps.log(`snipe: waiting until ${new Date(at.getTime() - LEAD_MS).toISOString()}`);
			await sleepUntil(new Date(at.getTime() - LEAD_MS), clockDeps);
			await withTab(prepare);
		}
		await withTab(leadingOpens);
		deps.log(`snipe: waiting until ${at.toISOString()}`);
		if (at.getTime() - deps.now().getTime() > LAST_GUARD_MS) {
			await sleepUntil(new Date(at.getTime() - LAST_GUARD_MS), clockDeps);
			await withTab(guard, itemAgain);
		}
		let marked: Mark | undefined;
		await withTab(async () => {
			marked = await markBefore(at, clockDeps);
		}, itemAgain);
		await sleepUntil(at, clockDeps);
		if (deps.now().getTime() - at.getTime() > WATCH_WINDOW_MS) throw new Stop("not-released");
		const end = at.getTime() + WATCH_WINDOW_MS;
		if (listed === undefined && (await goDirect(end))) return review();
		const skip = await watch(at, marked);
		if (listed !== undefined && (await goDirect(end))) return review();
		await pages(skip);
		return review();
	};

	const live = async (): Promise<Outcome> => {
		if (options.at) return timed(options.at);
		await withTab(prepare);
		if (listed !== undefined) await findNow();
		if (await goDirect()) return review();
		await pages();
		return review();
	};

	let outcome: Outcome;
	try {
		outcome = await (options.mode === "dry-run" ? dryRun() : live());
	} catch (error) {
		if (error instanceof AtPayment) {
			where = { page: "payment", step: null };
			outcome = { status: "at-review", reason: "payment-page" };
		} else if (!(error instanceof Stop)) {
			if (granted.size > 0) await endUnmask().catch(() => undefined);
			if (options.mode !== "dry-run") await deps.alert?.(alertText(recipe.shop, { status: "stopped", reason: "browser-error" }, total, where.step, checkout));
			throw error;
		} else {
			let reason = error.reason;
			if (granted.size > 0 && !SESSION_ENDED.has(reason)) {
				try {
					await endUnmask();
				} catch (cleanup) {
					if (!(cleanup instanceof Stop)) throw cleanup;
					reason = cleanup.reason;
				}
			}
			outcome = options.mode === "dry-run" ? { status: "dry-run-failed", reason } : { status: "stopped", reason };
		}
	}
	deps.log(options.mode === "dry-run" ? `snipe: dry run ${outcome.reason === null ? "passed" : `failed (${outcome.reason})`}` : `snipe: ${outcome.status} (${outcome.reason})`);

	let sent: AlertResult | null = null;
	if (options.mode !== "dry-run") {
		sent = (await deps.alert?.(alertText(recipe.shop, outcome, total, where.step, checkout))) ?? { alert: "off", notice: "off" };
		if (sent.alert === "failed") deps.log("snipe: the alert was not sent");
		if (sent.notice === "failed") deps.log("snipe: the desktop notice was not sent");
	}

	return {
		run,
		shop: recipe.shop,
		item: options.shown,
		mode: options.mode,
		status: outcome.status,
		reason: outcome.reason,
		page: where.page,
		step: where.step,
		steps,
		total,
		maxTotal: options.maxTotal ?? null,
		checkout: checkoutReport,
		at: options.at?.toISOString() ?? null,
		startsIn,
		leadOk: startsIn === null ? null : startsIn >= LEAD_MS / 1000,
		startedAt: startedAt.toISOString(),
		firedAt: firedAtText(),
		endedAt: deps.now().toISOString(),
		alert: sent?.alert ?? null,
		notice: sent?.notice ?? null,
	};
}
