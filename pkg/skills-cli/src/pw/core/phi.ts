import { isBrowserPage, PHI_HIDDEN, phiAddress, phiHostListed, phiLookupRefusal, phiPageAddress } from "@dg/common";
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

/** True for a page of the browser itself, such as its history, which can list the addresses and titles of listed pages. */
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

/** The origin of a listed page, or the label of the new tab page, whose title, address and content stay hidden from the agent. */
export function hiddenPage(url: string | undefined, sites: readonly string[], listedSites: readonly string[]): string | undefined {
	return phiOrigin(url, sites) ?? (listedSites.length > 0 && isNewTab(url) ? BROWSER_PAGE_LABEL : undefined);
}

/** The refusal for a verb whose targets could search a listed page by text or value, or undefined. */
export function lookupRefusal(spec: CommandSpec, args: ParsedArgs): string | undefined {
	const targets = (spec.targets ?? []).map((index) => args.positionals[index]);
	return phiLookupRefusal(targets, { byValue: spec.looksUpValue === true });
}

export function listedHeader(header: PageHeader, sites: readonly string[], listedSites: readonly string[]): PageHeader {
	const hidden = hiddenPage(header.url, sites, listedSites);
	return hidden ? { ...header, url: hidden, title: "" } : header;
}

export async function pingText(page: Page, totals: { errors: number; warnings: number }, sites: readonly string[], listedSites: readonly string[]): Promise<string> {
	return render({ page: listedHeader(await pageHeader(page, totals), sites, listedSites) }, { raw: false, codegen: false });
}
