import { randomUUID } from "node:crypto";
import { PW_EXT_RELAY } from "@dg/common";
import { type Fault, LINK_CHECKS, type LinkFacts, ORDER_CHECKS, type OrderFacts, faultOf, isOneUnit } from "./checks";
import { sleepUntil } from "./clock";
import { SHOP_PAY_ORIGIN, type VariantState, checkoutId, checkoutLink, productHandle, readCart, readVariant, shopRoot } from "./direct";
import { type DirectVerb, type Driver, type DriverReply, type ReplyClass, type SendOptions, countId, openedTab, pageOf, parseCount, parseCurrent, tabAddress, tabTitle } from "./driver";
import { type Field, type Identity, type Stage, strangeField } from "./identity";
import { type DirectRecipe, PROMPT_CHECK, fitsText, isWhole, labelsFor, ownText, recipeHash, withId } from "./recipe";
import {
	CHALLENGE_PATH, CHALLENGE_SELECTORS, CHALLENGE_TITLE, LEAD_MS, MAX_ALERT_CHARS, type Outcome, PAGE_CHANGE_MS, POLL_MS, type RunDeps, type RunOptions, type RunResult,
	STOP_REASON, type StepResult, Stop, TARGET_WAIT_MS, WATCH_WINDOW_MS, type Where, originOf, pathOf,
} from "./run";
import type { OrderRecord } from "./store";
import { amountToMinor, formatAmount, parseTotal } from "./total";

/** How long the answer of one look at the tab list serves the page reads after it. */
export const TAB_CHECK_MS = 100;
/** All agents share the requests that the relay takes. A run uses half of them: these reads and one look at the tab list. */
const MAX_READS = PW_EXT_RELAY.caps.pending / 2 - 1;
const APPROVAL_MS = 75_000;
const DRAW_MS = 8_000;
const ORDER_POLL_MS = 500;
const ORDER_READS = 10;
const HOME_POLL_MS = 500;
const EARLY_READS_MS = [1_500, 3_000, 5_000];
const READ_GAP_MS = 5_000;
const READ_JITTER_MS = 1_000;
const NO_START_PAGE = "snipe: the start page of Shop Pay did not show, so its site question can come later";
const PROMPTS = 'input[type="password"], input[autocomplete~="one-time-code" i], input[name*="otp" i], input[id*="otp" i]';

/** The order that the Shop Pay page showed. `item` is null for another text than the one of the recipe, because it can be a private one. `variant` is the one that `--item` names. */
export type OrderReport = { item: string | null; quantity: number | null; variant: string };
export type ShopPayResult = RunResult & { checkout: OrderReport | null; message: string };
export type ShopPayOptions = Omit<RunOptions, "find" | "allowRepeat"> & { variant: string; orderKey: string };
export type ShopPayDeps = Omit<RunDeps, "driver" | "saveOrder" | "standingOrder"> & {
	driver: Driver<DirectVerb>;
	saveOrder: (record: OrderRecord) => Promise<void>;
};

/** The tab shows a page that does not belong to the run. */
class Elsewhere extends Error {
	constructor(readonly field: Field) {
		super(field);
	}
}

/** The page is not there to read: a new tab did not load it yet, or the redirect left the page of the shop. */
class Redirected extends Error {}
/** The browser refuses a read of a tab with no web page. The tab list already names the address of a tab that still loads. */
const NO_PAGE = /^pw --ext does not read or change browser settings pages/;

/** Answers that say that the link did not open. After any other one it can be open. */
const NOT_OPENED: ReadonlySet<ReplyClass> = new Set(["page-changed", "phi-site", "site-not-allowed", "no-session", "no-tab"]);
/** Refusals that the relay sends in place of the request, and the one of a full tab group. No tab opened after them. */
const NOT_SENT = /^(?:This agent's tab group is full|Multiple extension peers|No extension peer on session|pw --ext (?:requires|requestId was already used|request capacity reached|has too many pending requests|[a-z-]+ needs a newer))/;
const ANSWER_LOST: ReadonlySet<ReplyClass> = new Set(["reply-lost", "timeout", "browser-error"]);

/** Throws the failure of a group of requests. A stop comes first, because a move of the page must not hide it. */
function failOn(found: readonly PromiseSettledResult<unknown>[]): void {
	const failures = found.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
	if (failures.length > 0) throw failures.find((failure) => failure instanceof Stop) ?? failures[0];
}

/** Waits for each of the requests, also when one of them fails. */
async function all<T extends unknown[]>(reads: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
	const found = await Promise.allSettled(reads);
	failOn(found);
	return found.map((one) => (one as PromiseFulfilledResult<unknown>).value) as T;
}

/** Opens the checkout link of one variant once, checks the order on Shop Pay and stops there. The person clicks Pay. */
export async function runShopPay(recipe: DirectRecipe, options: ShopPayOptions, deps: ShopPayDeps): Promise<ShopPayResult> {
	const startedAt = deps.now();
	const run = randomUUID();
	const time = () => deps.now().getTime();
	const startsIn = options.at ? Math.floor((options.at.getTime() - startedAt.getTime()) / 1000) : null;
	const { review } = recipe;
	const buying = options.mode === "buy" && options.maxTotal !== undefined;
	const identity: Identity = { item: options.item, variant: options.variant, payOrigin: SHOP_PAY_ORIGIN };
	const linkStep: StepResult = { page: "direct", name: "checkout link", verb: "open", result: "not-reached" };
	const orderSteps = [...review.ready.map(({ name }) => name), "item", "quantity"].map((name): StepResult => ({ page: "review", name, verb: "check", result: "not-reached" }));
	let stage: Stage | "home" = "item";
	/** The start page of Shop Pay, once it shows. After that no other page there is read in the preparation. */
	let homePage: string | undefined;
	let where: Where = { page: null, step: null };
	let firedAt: Date | null = null;
	let report: OrderReport | null = null;
	let total: string | null = null;
	let linkOpen = false;

	const stopFor = (reply: DriverReply): Stop => {
		if (reply.class === "no-tab") return new Stop("no-tab");
		const reason = STOP_REASON[reply.class as Exclude<ReplyClass, "ok">];
		if (reason === "browser-error") deps.log(`snipe: the browser answered: ${reply.text.replace(/\s+/g, " ").slice(0, 200)}`);
		return new Stop(reason);
	};
	const read = <T>(parse: (text: string) => T, text: string): T => {
		try {
			return parse(text);
		} catch {
			throw new Stop("browser-error");
		}
	};

	/** Each address that a look or a page read gave since the last clear. */
	const looks = new Set<string>();
	/** True from the first address or title of a challenge page on, also when the tab went on after it. */
	let challenged = false;
	/** True while a page that the run opened loads. Each page in the tab then comes from the run, also one of another site. */
	let arriving = false;
	/** True from the opening of a tab to the first answer of its page. */
	let loading = false;
	const noChallenge = (): void => {
		if (challenged) throw new Stop("challenge");
	};
	const note = (address: string | undefined, title: string): void => {
		looks.add(address ?? "");
		if (address !== undefined && (CHALLENGE_PATH.test(pathOf(address)) || CHALLENGE_TITLE.test(title)) && (stage === "link" || arriving || [originOf(options.item), identity.payOrigin].includes(originOf(address)))) challenged = true;
	};
	let pageChanges = 0;
	let checkedAt: number | undefined;
	let shownAt: string | undefined;
	let looking: Promise<string | undefined> | undefined;
	const strangeNow = (address: string | undefined): Field | undefined => {
		if (stage !== "home") return strangeField(identity, stage, address);
		return (homePage === undefined ? originOf(address ?? "") === identity.payOrigin : address === homePage) ? undefined : "shop";
	};
	/** Reads the address of the tab of the run from the tab list, the one read that raises no site question. */
	const look = (): Promise<string | undefined> => {
		looking ??= (async () => {
			const { tab } = identity;
			if (tab === undefined) throw new Stop("no-tab");
			const reply = await deps.driver.send("tabs", []);
			if (reply.class !== "ok") throw stopFor(reply);
			const address = read((text) => tabAddress(text, tab), reply.text);
			if (address === null) throw new Stop("no-tab");
			shownAt = address;
			note(address, tabTitle(reply.text, tab).replace(address ?? "", ""));
			noChallenge();
			const field = strangeNow(address);
			checkedAt = field === undefined ? time() : undefined;
			strange = field;
			return address;
		})().finally(() => {
			looking = undefined;
		});
		return looking;
	};
	let strange: Field | undefined;
	/** Makes a tab the one that the run reads. */
	const turnTo = (tab: string | undefined, next: typeof stage): void => {
		identity.tab = tab;
		stage = next;
		checkedAt = undefined;
		arriving = false;
		loading = false;
	};
	let freeReads = MAX_READS;
	const queue: (() => void)[] = [];
	const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
		if (freeReads > 0) freeReads -= 1;
		else await new Promise<void>((start) => queue.push(start));
		try {
			return await work();
		} finally {
			const next = queue.shift();
			if (next) next();
			else freeReads += 1;
		}
	};
	/** The only way to read a page: the tab list must show a page of the run just before it, and no answer before it a challenge page. A read is repeated for up to 5 s while the page changes. In the redirect only a page of the shop is read. On Shop Pay, one answer from another checkout ends the run. An answer from another page than the last look saw makes a new look. */
	const toPage = async (verb: "current" | "count" | "selection" | "fetch", args: string[] = [], timeoutMs?: number, extra: SendOptions = {}): Promise<DriverReply> => inTurn(async () => {
		const deadline = time() + PAGE_CHANGE_MS;
		for (;;) {
			if (checkedAt === undefined || time() - checkedAt > TAB_CHECK_MS) await look();
			noChallenge();
			if (stage === "link" && (shownAt === undefined || originOf(shownAt) === identity.payOrigin)) throw new Redirected();
			if (strange !== undefined) throw new Elsewhere(strange);
			const reply = await deps.driver.send(verb, args, timeoutMs, { ...extra, tab: identity.tab as string });
			if (reply.class === "ok") {
				loading = false;
				const { address = "", title } = pageOf(reply.text);
				note(address, title);
				if (address !== shownAt) checkedAt = undefined;
				const other = stage === "pay" || stage === "home" ? strangeNow(address) : undefined;
				if (other !== undefined) throw new Elsewhere(other);
				return reply;
			}
			checkedAt = undefined;
			const noPage = NO_PAGE.test(reply.text);
			if (noPage && loading) throw new Redirected();
			if ((!noPage && reply.class !== "page-changed" && reply.class !== "reply-lost") || time() >= deadline) return reply;
			pageChanges += 1;
			await deps.sleep(POLL_MS);
		}
	});
	const pageText = async (verb: "current" | "count" | "selection", args: string[] = []): Promise<string> => {
		const reply = await toPage(verb, args);
		if (reply.class !== "ok") throw stopFor(reply);
		return reply.text;
	};
	const count = async (target: string) => {
		const text = await pageText("count", [target]);
		return { ...read(parseCount, text), id: countId(text), address: pageOf(text).address };
	};
	/** Stops the run on a PHI site. Each pass over a page starts with it, because the person can flag a site at any time. */
	const clearSite = async (): Promise<void> => {
		const field = strangeNow(pageOf(await pageText("selection")).address);
		if (field !== undefined) throw new Elsewhere(field);
	};
	/** Stops the run on a bot check and on a `stopIf` target. What one read found counts, also when another one failed. */
	const clearStops = async (): Promise<void> => {
		const found = (reply: PromiseSettledResult<{ matches: number }>) => reply.status === "fulfilled" && reply.value.matches > 0;
		const [here, frame, shown] = await Promise.allSettled([
			pageText("current").then((text) => read(parseCurrent, text)),
			count(CHALLENGE_SELECTORS),
			Promise.allSettled((recipe.stopIf ?? []).map(({ target }) => count(target))),
		]);
		const stops = shown.status === "fulfilled" ? shown.value : [];
		if (challenged || found(frame)) throw new Stop("challenge");
		const blocked = stops.findIndex(found);
		if (blocked >= 0) {
			where = { ...where, step: recipe.stopIf?.[blocked]?.name ?? null };
			throw new Stop("blocked");
		}
		failOn([here, frame, ...stops]);
	};
	const clearPage = async (): Promise<void> => {
		await clearSite();
		await clearStops();
	};

	/** Clears the page of a new tab. False while the tab did not load it yet. */
	const clearLoaded = async (): Promise<boolean> => {
		try {
			await clearPage();
			return true;
		} catch (error) {
			if (error instanceof Redirected) return false;
			throw error;
		}
	};

	const fetchText = async (path: string, timeoutMs?: number): Promise<string | undefined> => {
		const reply = await toPage("fetch", [`${originOf(options.item)}${shopRoot(options.item)}${path}?_=${time()}`], timeoutMs, { values: true });
		if (reply.class === "ok") return reply.text;
		if (reply.class === "timeout" && timeoutMs === undefined) return undefined;
		throw stopFor(reply);
	};
	const cartState = async (timeoutMs?: number) => {
		const text = await fetchText("/cart.js", timeoutMs);
		return text === undefined ? undefined : readCart(text);
	};
	const variantState = async (): Promise<VariantState> => {
		const text = await fetchText(`/products/${productHandle(options.item)}.js`);
		return text === undefined ? "no-answer" : readVariant(text, identity.variant);
	};
	/** Adds to the facts if each read of the pass came from one page of the run. */
	const onePage = async (pass: () => Promise<Pick<LinkFacts, "variant" | "cart">>): Promise<LinkFacts> => {
		looks.clear();
		const seen = pageChanges;
		const facts = await pass();
		await look();
		return { ...facts, strange: strange ?? null, steady: pageChanges === seen && looks.size === 1 };
	};
	const linkFacts = () => onePage(async () => {
		await clearPage();
		const [variant, cart] = await all<[VariantState, LinkFacts["cart"]]>([variantState(), cartState()]);
		return { variant, cart };
	});
	/** The last pass before the link, for a variant that is available. The page and the cart can change while the product is read and the record is saved, and the page also while the cart is read. */
	const lastFacts = () => onePage(async () => {
		await clearPage();
		const cart = await cartState();
		await clearPage();
		return { variant: "available", cart };
	});

	/** Opens each page in a new tab, so it never replaces a page of the person. */
	const openTab = (url: string): Promise<DriverReply> => deps.driver.send("new", [url]);
	const readTab = (reply: DriverReply, next: typeof stage): void => {
		const tab = openedTab(reply.text);
		if (tab === undefined) throw new Stop("browser-error");
		turnTo(tab, next);
		loading = true;
	};
	const openPage = async (url: string, next: typeof stage): Promise<void> => {
		const reply = await openTab(url);
		if (reply.class !== "ok") throw stopFor(reply);
		readTab(reply, next);
		arriving = true;
	};
	const openItem = async (): Promise<void> => {
		deps.log("snipe: opening the item page");
		where = { page: "item", step: null };
		await openPage(options.item, "item");
		const deadline = time() + TARGET_WAIT_MS;
		for (;;) {
			await look();
			if (strange === undefined && (await clearLoaded())) break;
			if (time() >= deadline) throw new Stop(strange === undefined ? "browser-timeout" : strange === "shop" ? "off-site" : "page-changed");
			await deps.sleep(POLL_MS);
		}
		arriving = false;
	};
	/** Opens the start page of Shop Pay, so that its site question comes before the checkout link. Another page of Shop Pay can be one that the person opened, so it is not read. */
	const visitShopPay = async (): Promise<void> => {
		homePage = undefined;
		await openPage(`${identity.payOrigin}/`, "home");
		const deadline = time() + TARGET_WAIT_MS;
		for (let before: string | undefined; ; ) {
			const address = await look();
			if (address !== undefined && strange === undefined && address === before) {
				if (pathOf(address) !== "/") return deps.log(NO_START_PAGE);
				homePage = address;
				const cleared = await clearLoaded().catch((error: unknown) => {
					if (error instanceof Elsewhere) return undefined;
					throw error;
				});
				if (cleared === undefined) return deps.log(NO_START_PAGE);
				if (cleared) return;
				homePage = undefined;
			}
			if (time() >= deadline) return deps.log(NO_START_PAGE);
			before = address;
			await deps.sleep(HOME_POLL_MS);
		}
	};
	/** Checks the item page and the cart, and asks for each approval of the browser early. An item that is not in stock yet is no fault here, and in an armed run a product file with no answer is none, because the watch reads it again. */
	const prepare = async (armed = false): Promise<void> => {
		deps.log("snipe: preparing");
		await openItem();
		where = { page: "item", step: "cart" };
		if ((await cartState(APPROVAL_MS)) === "limited") throw new Stop("challenge");
		const facts = await linkFacts();
		const fault = faultOf(LINK_CHECKS, facts);
		if (fault && fault.name !== "stock" && !(armed && fault.name === "product")) throw new Stop(fault.reason);
		deps.log(`snipe: the variant is ${facts.variant}`);
		if (options.mode === "dry-run") return;
		const { tab } = identity;
		where = { page: "item", step: null };
		await visitShopPay();
		turnTo(tab, "item");
		await clearPage();
	};

	/** Saves that the person can pay for the item in the checkout of this run, so a later run does not open one more. Only a run with a limit saves it. */
	const record = async (state: OrderRecord["state"]): Promise<void> => {
		if (!buying) return;
		try {
			await deps.saveOrder({ key: options.orderKey, run, state, at: deps.now().toISOString(), variant: identity.variant });
		} catch {
			throw new Stop("state-error");
		}
	};
	/** Opens the checkout link once. A timed run waits for the variant until the watch ends. False when the answer was lost, because no later page then proves that it came from the link. */
	const openLink = async (at: Date | undefined): Promise<boolean> => {
		const end = at && at.getTime() + WATCH_WINDOW_MS;
		const isOver = (): boolean => end !== undefined && time() >= end;
		const lift = async (error: unknown): Promise<never> => {
			await record("not-sent");
			throw error;
		};
		where = { page: linkStep.page, step: linkStep.name };
		let late = "not-released";
		for (let reads = 0; ; reads++) {
			const started = time();
			if (isOver()) throw new Stop(late);
			firedAt ??= deps.now();
			let fault = faultOf(LINK_CHECKS, await linkFacts());
			if (!fault) {
				if (isOver()) throw new Stop("not-released");
				await record("handed-off");
				fault = faultOf(LINK_CHECKS, await lastFacts().catch((error: unknown) => lift(error instanceof Elsewhere ? new Stop("page-changed") : error)));
				if (fault) await record("not-sent");
			}
			if (!fault) {
				if (isOver()) await lift(new Stop("not-released"));
				deps.log("snipe: opening the checkout link");
				linkOpen = true;
				linkStep.result = "done";
				const reply = await openTab(checkoutLink(options.item, identity.variant));
				if (reply.class === "ok") {
					readTab(reply, "link");
					return true;
				}
				if (!NOT_OPENED.has(reply.class) && !NOT_SENT.test(reply.text)) {
					if (ANSWER_LOST.has(reply.class)) return false;
					throw stopFor(reply);
				}
				linkOpen = false;
				linkStep.result = "failed";
				return lift(stopFor(reply));
			}
			if (at === undefined || !["stock", "product", "page"].includes(fault.name)) throw new Stop(fault.reason);
			late = fault.name === "stock" ? "not-released" : fault.reason;
			const early = EARLY_READS_MS[reads];
			const next = early === undefined ? started + READ_GAP_MS + (2 * (deps.random ?? Math.random)() - 1) * READ_JITTER_MS : Math.max(started + 1_000, at.getTime() + early);
			await deps.sleep(Math.max(0, Math.min(next, end ?? next) - time()));
		}
	};
	/** Stops the run on a confirmation on each page but the one of the item, and then on all that `clearStops` stops. The PHI check comes before it. */
	const clearDone = async (): Promise<void> => {
		const [page, shown] = await Promise.allSettled([clearStops(), count(review.confirmation)]);
		if (shown.status === "fulfilled" && shown.value.matches > 0 && strangeField(identity, "item", shown.value.address) !== undefined) throw new Stop("already-ordered");
		failOn([page, shown]);
		noChallenge();
	};
	const clearCheckout = async (): Promise<void> => {
		await clearSite();
		await clearDone();
	};
	/** Waits until the tab shows the Shop Pay page of the checkout that the link opened. False when the shop keeps the checkout. */
	const reachShopPay = async (): Promise<boolean> => {
		where = { page: "payment", step: null };
		const deadline = time() + TARGET_WAIT_MS;
		for (;;) {
			const address = await look();
			const id = address === undefined || strange !== undefined ? undefined : checkoutId(address);
			if (strange === "checkout") throw new Elsewhere(strange);
			if (strange === "shop" && address !== undefined) return false;
			if (id !== undefined) identity.checkout ??= id;
			const seen = [...looks].filter((shown) => shown !== "").map((shown) => strangeField(identity, "link", shown));
			if (seen.includes("checkout")) throw new Elsewhere("checkout");
			if (seen.includes("shop")) return false;
			if (id !== undefined && originOf(address as string) === identity.payOrigin) {
				stage = "pay";
				return true;
			}
			if (address !== undefined && originOf(address) !== identity.payOrigin) {
				await clearCheckout().catch((error: unknown) => {
					if (!(error instanceof Redirected)) throw error;
				});
			}
			if (time() >= deadline) {
				if (id !== undefined || address === undefined || originOf(address) === identity.payOrigin) return false;
				throw new Stop("stuck");
			}
			await deps.sleep(POLL_MS);
		}
	};

	/** Shop Pay draws its page in parts, so this waits until each target of the review shows, or a sign-in or code field does. */
	const drawn = async (): Promise<void> => {
		const targets = [...review.ready.map(({ target }) => target), review.quantity, review.item.target, review.total.target];
		const deadline = time() + DRAW_MS;
		await clearCheckout();
		while (targets.length > 0 && time() < deadline) {
			if ((await count(targets[0] as string)).matches > 0) targets.shift();
			else if ((await count(PROMPTS)).matches > 0) return;
			else {
				await clearCheckout();
				await deps.sleep(POLL_MS);
			}
		}
	};
	const nameOf = async (target: string): Promise<string | undefined> => {
		const { matches, label } = await count(target);
		return matches === 1 && isWhole(label) ? label : undefined;
	};
	/** The text of the one element of a target. Undefined when a label can name it, because its text can then be another one. */
	const textOf = async (target: string): Promise<string | undefined> => {
		const [every, own] = await all<Awaited<ReturnType<typeof count>>[]>([count(target), count(ownText(target))]);
		if (every?.matches !== 1 || own?.matches !== 1 || !isWhole(own.label)) return undefined;
		if (own.id === undefined) return own.label;
		const exact = (await count(withId(target, own.id))).matches === 1;
		return (await count(labelsFor(exact ? own.id : undefined))).matches > 0 ? undefined : own.label;
	};
	/** Reads the order once. */
	const orderFacts = async (): Promise<OrderFacts> => {
		await clearCheckout();
		const texts = all<(string | undefined)[]>([...review.ready.map(({ target }) => nameOf(target)), ...[review.item.target, review.quantity, review.total.target].map(textOf)]);
		const [prompts, seen] = await all<[Awaited<ReturnType<typeof count>>, (string | undefined)[]]>([count(PROMPTS), texts]);
		const ready = seen.slice(0, review.ready.length);
		const [item, quantity, sum] = seen.slice(review.ready.length);
		await look();
		if (strange !== undefined) throw new Elsewhere(strange);
		return {
			ready,
			missing: [...(prompts.matches ? [PROMPT_CHECK] : []), ...review.ready.flatMap(({ name }, index) => (ready[index] === undefined ? [name] : []))],
			item,
			quantity: isOneUnit(quantity ?? "") ? 1 : undefined,
			total: sum === undefined ? undefined : parseTotal(sum, review.total),
			wanted: review.item.text,
		};
	};
	/** Reads the order until two whole reads after each other show the same at one address and pass each check, and no confirmation, sign-in field or code field shows after them. The last look at the tab comes after all reads, because a reply has the address from before its read. A fault counts when it is still there at the last read. */
	const steadyOrder = async (): Promise<OrderFacts | undefined> => {
		let before: string | undefined;
		let steady: OrderFacts | undefined;
		for (let reads = 0; reads < ORDER_READS; reads++) {
			looks.clear();
			const seen = pageChanges;
			const calm = () => pageChanges === seen && looks.size === 1;
			const facts = await orderFacts();
			const shown = calm() ? JSON.stringify([...looks, facts]) : undefined;
			steady = shown !== undefined && shown === before ? facts : undefined;
			if (steady && !faultOf(ORDER_CHECKS, steady)) {
				await clearSite();
				const [, prompts] = await all<[void, Awaited<ReturnType<typeof count>>]>([clearDone(), count(PROMPTS)]);
				await look();
				if (strange !== undefined) throw new Elsewhere(strange);
				if (calm() && prompts.matches === 0) return steady;
				steady = undefined;
				before = undefined;
			} else before = shown;
			await deps.sleep(ORDER_POLL_MS);
		}
		return steady;
	};
	const stopAt = (fault: Fault, facts: OrderFacts): Outcome => {
		where = { page: "review", step: fault.name === "ready" ? (facts.missing?.[0] ?? null) : fault.name === "item" || fault.name === "quantity" ? fault.name : null };
		return { status: "at-review", reason: fault.reason };
	};
	const reviewOrder = async (): Promise<Outcome> => {
		deps.log("snipe: reading the Shop Pay page");
		where = { page: "review", step: null };
		await drawn();
		const facts = await steadyOrder();
		if (!facts) return { status: "at-review", reason: "page-changed" };
		report = { item: fitsText(facts.item, facts.wanted) ? (facts.item as string) : null, quantity: facts.quantity ?? null, variant: identity.variant };
		for (const step of orderSteps) {
			const ok = step.name === "item" ? fitsText(facts.item, facts.wanted) : step.name === "quantity" ? facts.quantity === 1 : !facts.missing?.includes(step.name);
			step.result = ok ? "done" : "failed";
		}
		const fault = faultOf(ORDER_CHECKS, facts);
		if (fault) return stopAt(fault, facts);
		const minor = facts.total as number;
		total = formatAmount(minor);
		if (!buying) {
			try {
				await deps.saveProof?.({ hash: recipeHash(recipe), provenAt: deps.now().toISOString(), run });
			} catch {
				throw new Stop("state-error");
			}
		}
		if (options.maxTotal !== undefined && minor > (amountToMinor(options.maxTotal) as number)) return { status: "at-review", reason: "over-max-total" };
		if (buying) return { status: "at-review", reason: "pay-by-hand" };
		return { status: "at-review", reason: options.mode === "stop-at-review" ? "stop-at-review" : "no-max-total" };
	};

	const closing = ({ status, reason }: Outcome): string => {
		const head = `snipe ${recipe.shop}:`;
		if (reason === "already-ordered") return `${head} ${status} (${reason}). The page shows a confirmation, and dg did not click Pay. Check your orders in the shop.`;
		if (reason === "pay-by-hand") return `${head} the order is NOT placed. Total ${total}. Check the item and the total on the page in your browser, then click Pay yourself.`;
		const checked = status === "at-review" && where.step !== null ? ` Check: ${where.step}.` : "";
		const order = linkOpen ? `dg does not know if the order is placed. The checkout can be open in your browser and can be paid: check your orders, the item and the total first.${buying ? "" : " dg saved no order record."}` : "The order is NOT placed.";
		return `${head} ${status}${reason === null ? "" : ` (${reason})`}.${total === null ? "" : ` Total ${total}.`} ${order}${checked}`.slice(0, MAX_ALERT_CHARS);
	};

	const waitFor = async (at: Date): Promise<void> => {
		const clock = { now: deps.now, sleep: deps.sleep };
		const second = at.getTime() - time() > LEAD_MS;
		const armed = (await deps.alert?.(`snipe ${recipe.shop}: armed for ${options.atText ?? at.toISOString()}`)) ?? { alert: "off", notice: "off" };
		if (armed.alert !== "sent" && !(armed.alert === "off" && armed.notice === "sent")) throw new Stop("alert-failed");
		deps.log("snipe: armed");
		if (second) {
			await sleepUntil(new Date(at.getTime() - LEAD_MS), clock);
			await prepare(true);
		}
		deps.log(`snipe: waiting until ${at.toISOString()}`);
		await sleepUntil(at, clock);
	};
	const live = async (): Promise<Outcome> => {
		await prepare();
		if (options.mode === "dry-run") return { status: "dry-run-passed", reason: null };
		if (options.at) await waitFor(options.at);
		return (await openLink(options.at)) && (await reachShopPay()) ? reviewOrder() : { status: "at-review", reason: "payment-page" };
	};

	let outcome: Outcome;
	let failure: unknown;
	try {
		outcome = await live();
	} catch (error) {
		if (error instanceof Elsewhere) outcome = linkOpen ? { status: "at-review", reason: "page-changed" } : { status: "stopped", reason: error.field === "shop" ? "off-site" : "page-changed" };
		else outcome = { status: "stopped", reason: error instanceof Stop ? error.reason : "browser-error" };
		if (!(error instanceof Stop) && !(error instanceof Elsewhere)) failure = error;
		if (options.mode === "dry-run") outcome = { status: "dry-run-failed", reason: outcome.reason };
	}
	const message = closing(outcome);
	deps.log(message);
	const sent = options.mode === "dry-run" ? null : ((await deps.alert?.(message)) ?? { alert: "off" as const, notice: "off" as const });
	if (failure !== undefined) throw failure;

	return {
		run,
		shop: recipe.shop,
		item: options.shown,
		mode: options.mode,
		status: outcome.status,
		reason: outcome.reason,
		page: where.page,
		step: where.step,
		steps: [linkStep, ...orderSteps],
		total,
		maxTotal: options.maxTotal ?? null,
		checkout: report,
		message,
		at: options.at?.toISOString() ?? null,
		startsIn,
		leadOk: startsIn === null ? null : startsIn >= LEAD_MS / 1000,
		startedAt: startedAt.toISOString(),
		firedAt: (firedAt as Date | null)?.toISOString() ?? null,
		endedAt: deps.now().toISOString(),
		alert: sent?.alert ?? null,
		notice: sent?.notice ?? null,
	};
}
