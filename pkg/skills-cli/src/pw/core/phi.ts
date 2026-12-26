import { isPhiSite, PHI_HIDDEN, phiAddress, phiLookupRefusal } from "@dg/common";
import type { Page } from "playwright-core";
import { type PageHeader, pageHeader, render } from "./response";
import type { CommandSpec, ParsedArgs } from "./spec";

export const PHI_BROWSER_FAILED = `pw failed in the browser (details ${PHI_HIDDEN}).`;

/** The origin of a page on a site listed in `[pw] phi_sites`, or undefined. The one place that decides if a local page is PHI. */
export function phiOrigin(url: string | undefined, sites: readonly string[] | undefined): string | undefined {
	return url && sites?.length && isPhiSite(url, sites) ? phiAddress(url) : undefined;
}

/** The refusal text for a verb whose targets could search a listed page by text or value, or undefined. */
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
