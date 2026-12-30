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

/** The keys that a PHI flag for this address can have. A host with a dot at the end is the same server, so its key without the dot counts too, and the other way around. */
export function phiKeysOf(url: string): string[] {
	const other = new URL(url);
	other.hostname = other.hostname.endsWith(".") ? other.hostname.slice(0, -1) : `${other.hostname}.`;
	return [siteOf(url).key, siteOf(other.href).key];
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
