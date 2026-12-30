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

/** True for a parent-domain cookie of a listed host: the browser sends it to unlisted siblings and `document.cookie` shows it there. A host-only cookie of a parent host never goes to the listed host. */
export const sharedLogin = (cookie: { domain: string }, sites: readonly string[]): boolean =>
	cookie.domain.startsWith(".") && phiCookieDomainListed(cookie.domain, sites) && !phiHostListed(cookie.domain, sites);
