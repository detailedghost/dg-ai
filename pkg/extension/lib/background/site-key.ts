import { withoutFinalDots } from "@dg/common";
import { getDomain } from "tldts";

/** One allowlist entry: a scheme and registrable domain, plus any non-default port, or an exact origin when the host has no domain. */
export type Site = { key: string; name: string; grouped: boolean };

/** Keys a web URL by scheme, registrable domain and non-default port, with private Public Suffix List entries as their own suffixes. */
export function siteOf(url: string): Site {
	const { protocol, hostname, origin, port } = new URL(url);
	const domain = hostname.endsWith(".")
		? null
		: getDomain(hostname, {
				allowPrivateDomains: true,
				extractHostname: false,
			});
	const key = domain
		? `${protocol}//${domain}${port ? `:${port}` : ""}`
		: origin;
	return {
		key,
		name: protocol === "https:" ? key.slice("https://".length) : key,
		grouped: domain !== null,
	};
}

const PROXY_SUFFIX = ".mcas.ms";

/** The site a Web MCP grant is keyed by: the full host behind the Defender proxy, so one grant never covers another proxied app; else siteOf. */
export function grantSiteOf(url: string): Site {
	const { protocol, hostname, host, origin } = new URL(url);
	if (!hostname.endsWith(PROXY_SUFFIX)) return siteOf(url);
	return {
		key: origin,
		name: protocol === "https:" ? host : origin,
		grouped: false,
	};
}

/** The site of an address as every PHI decision sees it: a host with a final dot is the host without it. */
export function phiSiteOf(url: string): Site {
	const parsed = new URL(url);
	parsed.hostname = withoutFinalDots(parsed.hostname);
	return siteOf(parsed.href);
}

/** The keys that a PHI flag or grant for this address can have: the host without a final dot, the host as given, and the host with one final dot. */
export function phiKeysOf(url: string): string[] {
	const dotted = new URL(url);
	dotted.hostname = `${withoutFinalDots(dotted.hostname)}.`;
	return [...new Set([phiSiteOf(url).key, siteOf(url).key, siteOf(dotted.href).key])];
}

/** The key that PHI marks use for a site key, so a flag set on a dotted host holds for the host without the dot. */
export function phiSiteKey(siteKey: string): string {
	try {
		return phiSiteOf(siteKey).key;
	} catch {
		return siteKey;
	}
}
