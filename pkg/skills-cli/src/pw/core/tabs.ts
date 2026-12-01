import type { BrowserContext, Page } from "playwright-core";
import { isProtectedSession } from "./protected-session";
import type { Ctx } from "./spec";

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
		const title = ctx.events.hasDialog(page)
			? ""
			: await page.title().catch(() => "");
		lines.push(
			`- ${index}:${page === current ? " (current)" : ""} [${title}](${page.url()})`,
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
	await Promise.all(
		pages
			.filter((page) => page !== kept)
			.map((page) => page.close().catch(() => undefined)),
	);
	await kept.bringToFront().catch(() => undefined);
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
