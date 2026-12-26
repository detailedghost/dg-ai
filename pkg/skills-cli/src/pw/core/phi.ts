import { PHI_HIDDEN, phiAddress, phiHostListed, phiLookupRefusal, phiPageAddress } from "@dg/common";
import type { Page } from "playwright-core";
import { type PageHeader, pageHeader, render } from "./response";
import type { CommandSpec, ParsedArgs } from "./spec";

export const PHI_BROWSER_FAILED = `pw failed in the browser (details ${PHI_HIDDEN}).`;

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

const BROWSER_PAGE = /^(?:chrome|edge|brave|opera|vivaldi|devtools|chrome-untrusted|chrome-search):|^about:(?!blank$|srcdoc$)/i;

/** True for a page of the browser itself, such as its history, which can list the addresses and titles of listed pages. */
export const BROWSER_PAGE_LABEL = "a browser page";

const NEW_TAB = /^(?:chrome:\/\/(?:newtab|new-tab-page)|chrome-untrusted:\/\/new-tab-page)(?:[/?#]|$)/i;

/** True for the new tab page, which the person may open but whose tiles can name sites that this profile visited. */
export const isNewTab = (url: string | undefined): boolean => url !== undefined && NEW_TAB.test(url);

export function browserInternal(url: string): boolean {
	return BROWSER_PAGE.test(url) && !NEW_TAB.test(url);
}

/** The address a guarded browser must not hold: a listed origin, or a page of the browser itself. */
export function blockedAddress(url: string, sites: readonly string[] | undefined, opener?: string): string | undefined {
	if (!sites?.length) return undefined;
	return phiOrigin(url, sites, opener) ?? (browserInternal(url) ? BROWSER_PAGE_LABEL : undefined);
}

/** The refusal for a verb whose targets could search a listed page by text or value, or undefined. */
export function lookupRefusal(spec: CommandSpec, args: ParsedArgs): string | undefined {
	const targets = (spec.targets ?? []).map((index) => args.positionals[index]);
	return phiLookupRefusal(targets, { byValue: spec.looksUpValue === true });
}

export function listedHeader(header: PageHeader, sites: readonly string[] | undefined): PageHeader {
	const origin = phiOrigin(header.url, sites);
	return origin ? { ...header, url: origin, title: "" } : header;
}

export async function pingText(page: Page, totals: { errors: number; warnings: number }, sites: readonly string[] | undefined): Promise<string> {
	return render({ page: listedHeader(await pageHeader(page, totals), sites) }, { raw: false, codegen: false });
}
