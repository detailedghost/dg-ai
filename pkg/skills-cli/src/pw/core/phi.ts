import { isPhiSafeTarget, isPhiSite, PHI_HIDDEN, phiAddress, phiLookupRefusal, phiPageAddress } from "@dg/common";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { type PageHeader, render } from "./response";
import type { CommandSpec, Ctx, ParsedArgs } from "./spec";

export const PHI_BROWSER_FAILED = `pw failed in the browser (details ${PHI_HIDDEN}).`;

const PHI_SELECT_REFUSED = `pw select finds an option by its text, so a PHI site (${PHI_HIDDEN}) refuses it. Nothing ran.`;

/** The one reply of a text or value target when the page turned listed during the wait, so it does not say if the target was found. */
export const PHI_MOVED_LOOKUP = `The page moved to a PHI site while the command ran (details ${PHI_HIDDEN}). The target searches by text or value, so this reply does not say if it was found.`;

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

/** The origin of a page on a listed site, or undefined. A blank page counts by the page that opened it, when learnOpener ran for it. */
export function phiOrigin(page: Page | undefined, sites: readonly string[] | undefined): string | undefined {
	if (!page || !sites?.length) return undefined;
	const listed = addressesOf(page).find((address) => isPhiSite(address, sites));
	return listed === undefined ? undefined : phiAddress(listed);
}

/** Records a listed address that the page loads, so a page that comes and goes during one command is seen. */
export function watchListed(page: Page | undefined, sites: readonly string[] | undefined): { origin(): string | undefined; stop(): void } {
	let seen: string | undefined;
	if (!page || !sites?.length) return { origin: () => undefined, stop: () => undefined };
	const listener = (frame: Frame) => {
		if (frame === page.mainFrame()) seen ??= phiOrigin(page, sites);
	};
	page.on("framenavigated", listener);
	return { origin: () => seen, stop: () => void page.off("framenavigated", listener) };
}

/** Watches each tab for one command. The answer covers the tab that was current at the start and each one that the command took or that was current at a check, or every tab for a command that reads across tabs. */
export function watchTabs(ctx: Ctx, sites: readonly string[] | undefined, acrossTabs = false): { page(): Page; origin(): string | undefined; stop(): void } {
	if (!sites?.length) return { page: () => ctx.page(), origin: () => undefined, stop: () => undefined };
	const first = currentPage(ctx);
	const used = new Set(first ? [first] : []);
	const watches = new Map<Page, ReturnType<typeof watchListed>>();
	const add = (page: Page) => {
		let before = page === first ? undefined : phiOrigin(page, sites);
		const watch = watchListed(page, sites);
		void learnOpener(page).then(
			() => void (page !== first && (before ??= phiOrigin(page, sites))),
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

/** The listed origin of the page, which is the current one by default, or of a page that the command used since it began, or undefined. */
export function listedNow(ctx: Ctx, page: Page | undefined = currentPage(ctx)): string | undefined {
	const passed = ctx.listedSince?.();
	return phiOrigin(page, ctx.phiSites) ?? passed;
}

export class PageTurnedListedError extends Error {
	constructor() {
		super(PHI_BROWSER_FAILED);
	}
}

/** Throws when the page is or was on a listed site, so what was read from it is not written to a file. */
export function assertUnlisted(ctx: Ctx, page?: Page): void {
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
	sites: readonly string[] | undefined,
	{ readTitle = true }: { readTitle?: boolean } = {},
): Promise<{ url: string; title: string; listed: boolean }> {
	const before = page.url();
	if (sites?.length) await learnOpener(page);
	const watch = watchListed(page, sites);
	const read = readTitle && !phiOrigin(page, sites) ? await page.title().catch(() => "") : "";
	watch.stop();
	const title = watch.origin() ? "" : read;
	const after = page.url();
	const origin = phiOrigin(page, sites);
	if (origin) return { url: origin, title: "", listed: true };
	return { url: after, title: before === after || !sites?.length ? title : "", listed: false };
}

export async function pageHeader(
	page: Page,
	totals: { errors: number; warnings: number },
	sites: readonly string[] | undefined,
): Promise<PageHeader> {
	const { url, title, listed } = await shownPage(page, sites);
	return { url, title, ...(listed ? { errors: 0, warnings: 0 } : totals) };
}

export async function pingText(page: Page, totals: { errors: number; warnings: number }, sites: readonly string[] | undefined): Promise<string> {
	return render({ page: await pageHeader(page, totals, sites) }, { raw: false, codegen: false });
}
