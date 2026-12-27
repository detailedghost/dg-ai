import { isPhiSite, PHI_HIDDEN, phiAddress, phiLookupRefusal } from "@dg/common";
import type { Page } from "playwright-core";
import { type PageHeader, render } from "./response";
import type { CommandSpec, ParsedArgs } from "./spec";

export const PHI_BROWSER_FAILED = `pw failed in the browser (details ${PHI_HIDDEN}).`;

const PHI_SELECT_REFUSED = `pw select finds an option by its text, so a PHI site (${PHI_HIDDEN}) refuses it. Nothing ran.`;

/** The one reply of a text or value target when the page turned listed during the wait, so it does not say if the target was found. */
export const PHI_MOVED_LOOKUP = `The page moved to a PHI site while the command ran (details ${PHI_HIDDEN}). The target searches by text or value, so this reply does not say if it was found.`;

/** The origin of a page on a listed site, or undefined. */
export function phiOrigin(url: string | undefined, sites: readonly string[] | undefined): string | undefined {
	return url && sites?.length && isPhiSite(url, sites) ? phiAddress(url) : undefined;
}

/** The refusal for a verb whose targets could search a listed page by text or value, or undefined. */
export function lookupRefusal(spec: CommandSpec, args: ParsedArgs): string | undefined {
	if (spec.looksUpValue) return PHI_SELECT_REFUSED;
	const targets = (spec.targets ?? []).map((index) => args.positionals[index]);
	return phiLookupRefusal(targets);
}

/** The address and title a reply may show; the title is dropped when the page moved while it was read. */
export async function shownPage(
	page: Pick<Page, "url" | "title">,
	sites: readonly string[] | undefined,
): Promise<{ url: string; title: string; listed: boolean }> {
	const before = page.url();
	const title = phiOrigin(before, sites) ? "" : await page.title().catch(() => "");
	const after = page.url();
	const origin = phiOrigin(after, sites);
	if (origin) return { url: origin, title: "", listed: true };
	return { url: after, title: before === after || !sites?.length ? title : "", listed: false };
}

export async function pageHeader(
	page: Page,
	totals: { errors: number; warnings: number },
	sites: readonly string[] | undefined,
): Promise<PageHeader> {
	const { url, title } = await shownPage(page, sites);
	return { url, title, ...totals };
}

export async function pingText(page: Page, totals: { errors: number; warnings: number }, sites: readonly string[] | undefined): Promise<string> {
	return render({ page: await pageHeader(page, totals, sites) }, { raw: false, codegen: false });
}
