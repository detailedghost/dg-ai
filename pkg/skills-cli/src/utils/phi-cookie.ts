import { phiCookieDomainListed, phiHostListed } from "@dg/common";

/** True when a listed host sends or sets a cookie, by its domain or, without one, by its url. A domain without a leading dot is a host-only cookie, which goes to that host alone. A cookie whose host cannot be told counts as listed. */
export function phiCookieListed({ domain, url }: { domain?: string; url?: string }, sites: readonly string[]): boolean {
	if (sites.length === 0) return false;
	if (domain) return domain.startsWith(".") ? phiCookieDomainListed(domain, sites) : phiHostListed(domain, sites);
	try {
		return phiHostListed(new URL(url ?? "").hostname, sites);
	} catch {
		return true;
	}
}
