import { PHI_HIDDEN } from "@dg/common";
import type { BrowserContext, Page } from "playwright-core";
import { BROWSER_PAGE_LABEL, hiddenPage } from "./phi";
import { isProtectedSession } from "./protected-session";
import type { Ctx } from "./spec";

/** The daemon's error when every tab of a running browser was closed. */
export const NO_OPEN_TABS_ERROR = "No open tabs. Run: pw goto <url>";

export async function listTabs(ctx: Ctx): Promise<string> {
	const pages = ctx.context.pages();
	if (pages.length === 0)
		return "No open tabs. Navigate to a URL to create one.";
	let current: Page | undefined;
	try {
		current = ctx.page();
	} catch {
		current = undefined;
	}
	const lines: string[] = [];
	for (const [index, page] of pages.entries()) {
		const listed = hiddenPage(page.url(), ctx.phiSites, ctx.listedSites);
		const title = listed
			? `(${listed === BROWSER_PAGE_LABEL ? `hidden: ${BROWSER_PAGE_LABEL}` : PHI_HIDDEN})`
			: ctx.events.hasDialog(page)
				? ""
				: await page.title().catch(() => "");
		lines.push(
			`- ${index}:${page === current ? " (current)" : ""} [${title}](${listed ?? page.url()})`,
		);
	}
	return lines.join("\n");
}

export function tabIndex(value: string, count: number): number {
	if (!/^\d+$/.test(value) || Number(value) >= count) {
		throw new Error(`Tab ${value} does not exist. Run: pw tab-list`);
	}
	return Number(value);
}

/**
 * Closes every tab but one and brings that tab to the front. Chrome can
 * restore the last session's tabs next to Playwright's startup tab (a
 * RestoreOnStartup policy does this), so without this a profile gains a tab on
 * every launch, every restored tab reloads its site at once, and goto lands in
 * a background tab while the window shows about:blank. Keeps the last
 * about:blank tab, which is the startup tab, or else the first tab.
 */
export async function keepOneTab(
	context: Pick<BrowserContext, "pages">,
): Promise<Page | undefined> {
	const pages = context.pages();
	const kept =
		pages.findLast((page) => page.url() === "about:blank") ?? pages[0];
	if (!kept) return undefined;
	// Best effort, but logged: the tab URL is left out because it can name a mailbox.
	const logFailure = (action: string) => (error: unknown) =>
		console.error(
			`keepOneTab: could not ${action}: ${error instanceof Error ? error.message : String(error)}`,
		);
	await Promise.all(
		pages
			.filter((page) => page !== kept)
			.map((page) => page.close().catch(logFailure("close a restored tab"))),
	);
	await kept.bringToFront().catch(logFailure("bring the kept tab to the front"));
	return kept;
}

/**
 * The tab a new session starts on. The protected Proton profile keeps one
 * tab, because every restored tab would start the Proton app and refresh its
 * one-time token at the same moment. Other sessions keep every tab.
 */
export async function startupPage(
	spec: { name: string; profileDir: string | null },
	context: Pick<BrowserContext, "pages">,
): Promise<Page | undefined> {
	if (isProtectedSession(spec.name) && spec.profileDir)
		return keepOneTab(context);
	return context.pages()[0];
}
