import { phiCookieDomainListed } from "@dg/common";

/** True when a cookie of a storage state belongs to a listed host, by its domain or, without one, by its url. A cookie whose host cannot be told counts as listed. */
export function phiCookieListed({ domain, url }: { domain?: string; url?: string }, sites: readonly string[]): boolean {
	if (sites.length === 0) return false;
	if (domain) return phiCookieDomainListed(domain, sites);
	try {
		return phiCookieDomainListed(new URL(url ?? "").hostname, sites);
	} catch {
		return true;
	}
}
