import { isBrowserPage, isPhiSafeTarget, PHI_HIDDEN, phiAddress, phiHostListed, phiLookupRefusal, phiPageAddress } from "@dg/common";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { type PageHeader, render } from "./response";
import type { CommandSpec, Ctx, ParsedArgs } from "./spec";

export const PHI_BROWSER_FAILED = `pw failed in the browser (details ${PHI_HIDDEN}).`;

const PHI_SELECT_REFUSED = `pw select finds an option by its text, so a PHI site (${PHI_HIDDEN}) refuses it. Nothing ran.`;

/** The one reply of a text or value target when the page turned listed during the wait, so it does not say if the target was found. */
export const PHI_MOVED_LOOKUP = `The page moved to a PHI site while the command ran (details ${PHI_HIDDEN}). The target searches by text or value, so this reply does not say if it was found.`;

/** The origin of an address on a listed host, on any scheme and port, or undefined. A blob:, view-source: or blank page counts as its source. */
export function phiOrigin(url: string | undefined, sites: readonly string[] | undefined, opener?: string): string | undefined {
	if (!url || !sites?.length) return undefined;
	const address = phiPageAddress(url, opener);
	try {
		return phiHostListed(new URL(address).hostname, sites) ? phiAddress(address) : undefined;
	} catch {
		return undefined;
	}
}

const openers = new WeakMap<Page, { page: Page; addresses: string[] }>();

/** Keeps the page that opened this one and its addresses at that time, because a blank page keeps the origin of its opener when that page moves or closes. */
export async function learnOpener(page: Page): Promise<void> {
	if (openers.has(page)) return;
	const opener = await page.opener();
	if (opener && !openers.has(page)) openers.set(page, { page: opener, addresses: addressesOf(opener) });
}

/** Learns the opener of each tab when the tab opens. */
export function trackOpeners(context: BrowserContext): void {
	const learn = (page: Page) => void learnOpener(page).catch(() => undefined);
	for (const page of context.pages()) learn(page);
	context.on("page", learn);
}

function addressesOf(page: Page): string[] {
	const opener = openers.get(page);
	if (!opener) return [phiPageAddress(page.url())];
	return [...new Set([...opener.addresses, ...addressesOf(opener.page)].map((address) => phiPageAddress(page.url(), address)))];
}

type Hides = (url: string, sites: readonly string[], listedSites: readonly string[]) => string | undefined;

const hidesSite: Hides = (url, sites) => phiOrigin(url, sites);

/** What `hides` names in the address of a tab. A blank tab counts by the page that opened it, when learnOpener ran for it. */
function hiddenIn(page: Page | undefined, sites: readonly string[], listedSites: readonly string[], hides: Hides): string | undefined {
	if (!page || listedSites.length === 0) return undefined;
	for (const address of addressesOf(page)) {
		const hidden = hides(address, sites, listedSites);
		if (hidden !== undefined) return hidden;
	}
	return undefined;
}

/** The origin of a tab on a listed site, or undefined. */
export const pageOrigin = (page: Page, sites: readonly string[]): string | undefined => hiddenIn(page, sites, sites, hidesSite);

const ESCAPE = /(?:%(?:25)*|\\u00|\\x)([2-7][0-9a-f])/gi;

const unescaped = (text: string): string => text.replace(ESCAPE, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)));

const HOST_NAME = /\[[0-9a-f:.]+\]|[^\s/\\?#&;,=@:'"<>(){}|!$*+^`~[\]]+/gi;
const DOTTED = /[.%\u0080-\uffff]|^\[/;
const AUTHORITY_END = /[/\\?#\s"<>]/;

/** True when a text, such as an address or a console line, holds the name of a host that `listed` names, anywhere and also escaped. A name without a dot counts only behind `//`, because it can be a plain word. */
export function namesListed(text: string, listed: (url: string) => boolean): boolean {
	if (listed(text)) return true;
	let plain = text;
	for (let depth = 0; depth < 3; depth++) plain = unescaped(plain);
	const names = (plain.match(HOST_NAME) ?? []).filter((name) => DOTTED.test(name));
	const hosts = plain
		.replaceAll("\\/", "/")
		.split("//")
		.slice(1)
		.flatMap((rest) => (rest.split(AUTHORITY_END, 1)[0] ?? "").split("@"))
		.map((part) => part.match(HOST_NAME)?.[0] ?? "");
	return [...names, ...hosts].some((host) => host !== "" && listed(`https://${host}`));
}

/** The text, or a fixed one when it names a listed host. It hides the whole text, because nothing in a text says where an address ends. */
export const redactListed = (text: string, listed: (url: string) => boolean): string => (namesListed(text, listed) ? `(${PHI_HIDDEN})` : text);

/** The same for a text that a reply shows. An empty list reads nothing in the text. */
export const hideListed = (text: string, sites: readonly string[]): string => (sites.length === 0 ? text : redactListed(text, (url) => phiOrigin(url, sites) !== undefined));

/** Names an address in an error text. A listed address gives no part of itself. */
export const addressText = (url: string, sites: readonly string[]): string => (phiOrigin(url, sites) === undefined ? hideListed(url, sites) : "a site in [pw] phi_sites");

/** Runs work whose error a command prints, and hides the text of an error that names a listed host. */
export async function hidingListed<T>(sites: readonly string[], work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		const text = error instanceof Error ? error.message : String(error);
		const shown = hideListed(text, sites);
		throw shown === text ? error : new Error(shown);
	}
}

/** Stands in for the address of a page of the browser itself. */
export const BROWSER_PAGE_LABEL = "a browser page";

const NEW_TAB = /^(?:(?:chrome|edge|brave|vivaldi|opera):\/\/(?:newtab|new-tab-page)|chrome-untrusted:\/\/new-tab-page)(?:[/?#]|$)/i;

const EDGE_NEW_TAB_HOST = "ntp.msn.com";

function isEdgeNewTab(address: string): boolean {
	try {
		const page = new URL(address);
		return page.protocol === "https:" && page.hostname === EDGE_NEW_TAB_HOST;
	} catch {
		return false;
	}
}

/** True for the new tab page, which the person may open but whose tiles can name sites that this profile visited. Edge serves it from https://ntp.msn.com. */
export const isNewTab = (url: string | undefined): boolean => {
	if (url === undefined) return false;
	const address = phiPageAddress(url);
	return NEW_TAB.test(address) || isEdgeNewTab(address);
};

export function browserInternal(url: string): boolean {
	return isBrowserPage(phiPageAddress(url)) && !isNewTab(url);
}

/** The address a guarded browser must not hold: an origin in `sites`, or a page of the browser itself while the whole list, `listedSites`, is not empty. */
export function blockedAddress(url: string, sites: readonly string[], listedSites: readonly string[]): string | undefined {
	return phiOrigin(url, sites) ?? (listedSites.length > 0 && browserInternal(url) ? BROWSER_PAGE_LABEL : undefined);
}

/** The address `goto` and `tab-new` refuse: what the guard cuts, and the new tab page, which the person may open by hand but an agent may not. */
export function refusedAddress(url: string, sites: readonly string[], listedSites: readonly string[]): string | undefined {
	return blockedAddress(url, sites, listedSites) ?? (listedSites.length > 0 && isNewTab(url) ? BROWSER_PAGE_LABEL : undefined);
}

/** The origin of a page in `sites`, or the label of a page of the browser itself while the whole list, `listedSites`, is not empty. Its title, address and content stay hidden from the agent. */
export function hiddenPage(url: string | undefined, sites: readonly string[], listedSites: readonly string[]): string | undefined {
	return phiOrigin(url, sites) ?? (listedSites.length > 0 && url !== undefined && isHiddenBrowserPage(url) ? BROWSER_PAGE_LABEL : undefined);
}

/** True for an address that holds a page of the browser itself, which can name the sites that this profile visited. */
export const isHiddenBrowserPage = (url: string): boolean => isBrowserPage(url) || isNewTab(url);

/** The addresses of a tab and its frames. A blank tab counts by the page that opened it. */
export const shownAddresses = (page: Page): string[] => [...addressesOf(page), ...page.frames().map((frame) => frame.url())];

/** The addresses of the page that opened this one, at that time. */
export async function openerAddresses(page: Page): Promise<readonly string[]> {
	await learnOpener(page).catch(() => undefined);
	return openers.get(page)?.addresses ?? [];
}

/** True when a tab or one of its frames shows a listed page or a page of the browser itself. A blank tab counts by the page that opened it. */
export const showsHidden = (page: Page, listed: (url: string) => boolean): boolean =>
	shownAddresses(page).some((url) => listed(url) || isHiddenBrowserPage(url));

/** Records a listed address or a page of the browser itself that the page or one of its frames loads, so a page that comes and goes during one command is seen. A frame that is open at the start counts too; the caller checks the address of the page. */
export function watchListed(page: Page | undefined, sites: readonly string[], listedSites: readonly string[], hides: Hides = hiddenPage): { origin(): string | undefined; stop(): void } {
	if (!page || listedSites.length === 0) return { origin: () => undefined, stop: () => undefined };
	let seen: string | undefined;
	const listener = (frame: Frame) => void (seen ??= hides(frame.url(), sites, listedSites) ?? (frame === page.mainFrame() ? hiddenIn(page, sites, listedSites, hides) : undefined));
	for (const frame of page.frames()) if (frame !== page.mainFrame()) listener(frame);
	page.on("framenavigated", listener);
	return { origin: () => seen, stop: () => void page.off("framenavigated", listener) };
}

/** Watches each tab for one command. The answer covers the tab that was current at the start and each one that the command took or that was current at a check, or every tab for a command that reads across tabs. */
export function watchTabs(ctx: Ctx, sites: readonly string[], listedSites: readonly string[], acrossTabs = false): { page(): Page; origin(): string | undefined; stop(): void } {
	if (listedSites.length === 0) return { page: () => ctx.page(), origin: () => undefined, stop: () => undefined };
	const hides = acrossTabs ? hidesSite : hiddenPage;
	const first = currentPage(ctx);
	const used = new Set(first ? [first] : []);
	const watches = new Map<Page, ReturnType<typeof watchListed>>();
	const add = (page: Page) => {
		let before = page === first ? undefined : hiddenIn(page, sites, listedSites, hides);
		const watch = watchListed(page, sites, listedSites, hides);
		void learnOpener(page).then(
			() => void (page !== first && (before ??= hiddenIn(page, sites, listedSites, hides))),
			() => undefined,
		);
		watches.set(page, { ...watch, origin: () => before ?? watch.origin() });
	};
	for (const page of ctx.context.pages()) add(page);
	ctx.context.on("page", add);
	return {
		page: () => {
			const taken = ctx.page();
			used.add(taken);
			return taken;
		},
		origin: () => {
			const current = currentPage(ctx);
			if (current) used.add(current);
			return [...(acrossTabs ? watches.keys() : used)].map((page) => watches.get(page)?.origin()).find((origin) => origin !== undefined);
		},
		stop: () => {
			ctx.context.off("page", add);
			for (const watch of watches.values()) watch.stop();
		},
	};
}

/** The current page, or undefined when no tab is open. */
export function currentPage(ctx: Ctx): Page | undefined {
	try {
		return ctx.page();
	} catch {
		return undefined;
	}
}

/** The listed origin or the browser page label of the page, which is the current one by default, or of a page that the command used since it began, or undefined. */
export function listedNow(ctx: Ctx, page: Page | undefined = currentPage(ctx)): string | undefined {
	const passed = ctx.listedSince?.();
	return hiddenIn(page, ctx.phiSites, ctx.listedSites, hiddenPage) ?? passed;
}

export class PageTurnedListedError extends Error {
	constructor() {
		super(PHI_BROWSER_FAILED);
	}
}

/** Throws when the list changed since the verb began. A verb goes on after its reply when a dialog opened, so it checks this itself before it writes a file. */
export function assertListKept(ctx: Ctx): void {
	if (ctx.listMoved?.()) throw new PageTurnedListedError();
}

/** Throws when the page is or was on a listed site, or the list changed, so what was read from it is not written to a file. */
export function assertUnlisted(ctx: Ctx, page?: Page): void {
	assertListKept(ctx);
	if (listedNow(ctx, page)) throw new PageTurnedListedError();
}

/** False when a second look for the target would search a listed page, that the command moved to, by text or value. */
export function mayLookAgain(ctx: Ctx, target: string): boolean {
	return listedNow(ctx) === undefined || isPhiSafeTarget(target);
}

/** The refusal for a verb whose targets could search a listed page by text or value, or undefined. */
export function lookupRefusal(spec: CommandSpec, args: ParsedArgs): string | undefined {
	if (spec.looksUpValue) return PHI_SELECT_REFUSED;
	const targets = (spec.targets ?? []).map((index) => args.positionals[index]);
	return phiLookupRefusal(targets);
}

/** The address and title a reply may show; the title is dropped when the page moved, or was on a listed site, while it was read. */
export async function shownPage(
	page: Page,
	sites: readonly string[],
	listedSites: readonly string[],
	{ readTitle = true }: { readTitle?: boolean } = {},
): Promise<{ url: string; title: string; listed: boolean }> {
	const before = page.url();
	if (listedSites.length > 0) await learnOpener(page);
	const watch = watchListed(page, sites, listedSites);
	const read = readTitle && !hiddenIn(page, sites, listedSites, hiddenPage) ? await page.title().catch(() => "") : "";
	watch.stop();
	const title = watch.origin() ? "" : read;
	const after = page.url();
	const origin = hiddenIn(page, sites, listedSites, hiddenPage);
	if (origin) return { url: origin, title: "", listed: true };
	const url = hideListed(after, sites) === after ? after : phiAddress(after);
	return { url, title: before === after || listedSites.length === 0 ? hideListed(title, sites) : "", listed: false };
}

export async function pageHeader(
	page: Page,
	totals: { errors: number; warnings: number },
	sites: readonly string[],
	listedSites: readonly string[],
): Promise<PageHeader> {
	const { url, title, listed } = await shownPage(page, sites, listedSites);
	return { url, title, ...(listed ? { errors: 0, warnings: 0 } : totals) };
}

export async function pingText(page: Page, totals: { errors: number; warnings: number }, sites: readonly string[], listedSites: readonly string[]): Promise<string> {
	return render({ page: await pageHeader(page, totals, sites, listedSites) }, { raw: false, codegen: false });
}

/** The Playwright code of a verb that leaves out what belongs to a listed site. The code has no such filter, so it shows only while the list is empty. */
export const unfilteredCode = ({ listedSites }: Pick<Ctx, "listedSites">, code: string): { code?: string } => (listedSites.length > 0 ? {} : { code });
