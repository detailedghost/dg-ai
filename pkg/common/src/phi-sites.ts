const SITE_KEY = /^https?:\/\/[a-z0-9.:[\]-]+$/;

export const PHI_SITES_MAX = 256;

/** The most bytes of `phiHostRules` in one launch flag. */
export const PHI_RULES_MAX_BYTES = 130_944;

const withoutDots = (host: string): string => host.replace(/^\.+/, "").replace(/\.+$/, "");

const MAPPED_V4 = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/;

function canonicalHost(host: string): string {
	const name = withoutDots(host).toLowerCase();
	const mapped = MAPPED_V4.exec(name);
	if (!mapped) return name;
	const high = Number.parseInt(mapped[1] as string, 16);
	const low = Number.parseInt(mapped[2] as string, 16);
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

const isIpv4 = (host: string): boolean => /^\d+(?:\.\d+){3}$/.test(host);

/** The fixed text that stands in for a title, a dialog message or an element name that a PHI site hides from the agent. */
export const PHI_HIDDEN = "hidden: PHI site";

/** A PHI page's address cut to its origin, so no path, query, fragment or user part reaches the agent. */
export function phiAddress(url: string | undefined): string {
	try {
		return new URL(url as string).origin;
	} catch {
		return `(${PHI_HIDDEN})`;
	}
}

/** The host without its final dots, so `site.test.` and `site.test` are one site. */
export function withoutFinalDots(hostname: string): string {
	return hostname.replace(/\.+$/, "");
}

function hasValidLabels(hostname: string): boolean {
	return hostname.startsWith("[") || hostname.split(".").every((label) => label !== "" && !label.startsWith("-") && !label.endsWith("-"));
}

function parseKey(value: string): URL | undefined {
	if (!SITE_KEY.test(value)) return undefined;
	try {
		const url = new URL(value);
		return hasValidLabels(url.hostname) && url.port !== "0" && url.origin === value ? url : undefined;
	} catch {
		return undefined;
	}
}

export function isSiteKey(value: string): boolean {
	return parseKey(value) !== undefined;
}

/** True when `url` is on a listed site or any subdomain of it, on the same scheme and port. */
export function isPhiSite(url: string, sites: readonly string[]): boolean {
	if (sites.length === 0) return false;
	let page: URL;
	try {
		page = new URL(url);
	} catch {
		return false;
	}
	const host = canonicalHost(page.hostname);
	return sites.some((site) => {
		const key = parseKey(site);
		const keyHost = key && canonicalHost(key.hostname);
		return (
			key !== undefined &&
			keyHost !== undefined &&
			key.protocol === page.protocol &&
			key.port === page.port &&
			(host === keyHost || host.endsWith(`.${keyHost}`))
		);
	});
}

/** The listed sites that `after` no longer covers, because they are gone or narrowed to a smaller host, scheme or port. */
export function phiSitesDropped(before: readonly string[], after: readonly string[]): string[] {
	return before.filter((site) => !isPhiSite(site, after));
}

/** The address with its text fragment directive cut off, after tab, newline and carriage return are removed as the URL parser removes them. */
export function withoutTextDirective(input: string): string {
	const url = input.replace(/[\t\n\r]/g, "");
	const hash = url.indexOf("#");
	if (hash < 0) return url;
	const directive = url.indexOf(":~:", hash);
	if (directive < 0) return url;
	return directive === hash + 1 ? url.slice(0, hash) : url.slice(0, directive);
}

const BROWSER_PAGE = /^(?:chrome|edge|brave|opera|vivaldi|devtools|chrome-untrusted|chrome-search):|^about:(?!(?:blank|srcdoc)(?:[?#]|$))/i;

/** True for a page of the browser itself, such as its history, which can list the addresses and titles of listed pages. */
export const isBrowserPage = (url: string): boolean => BROWSER_PAGE.test(innerAddress(url));

const BLANK_PAGE = /^(?:about:(?:blank|srcdoc)(?:[?#]|$)|$)/;
const INNER_ORIGIN = /^(?:blob|filesystem):/i;
const VIEW_SOURCE = /^view-source:/i;

function innerAddress(url: string): string {
	let address = url;
	for (let depth = 0; depth < 4; depth++) {
		const next = address.replace(VIEW_SOURCE, "").replace(INNER_ORIGIN, "");
		if (next === address) return address;
		address = next;
	}
	return address;
}

/** The address to test against the listed sites: the inner origin of a blob: or filesystem: page, the target of view-source:, and for a blank page the opener's address when it is known. */
export function phiPageAddress(url: string, opener?: string): string {
	if (!BLANK_PAGE.test(url)) return innerAddress(url);
	return opener !== undefined && !BLANK_PAGE.test(opener) ? innerAddress(opener) : url;
}

let parsed: { sites: readonly string[]; hosts: readonly string[] } = { sites: [], hosts: [] };

function listedHostnames(sites: readonly string[]): readonly string[] {
	if (sites.length === parsed.sites.length && sites.every((site, index) => site === parsed.sites[index])) return parsed.hosts;
	const hosts = sites.flatMap((site) => {
		const key = parseKey(site);
		return key ? [canonicalHost(key.hostname)] : [];
	});
	parsed = { sites: [...sites], hosts };
	return hosts;
}

const covers = (hosts: readonly string[], name: string): boolean => name !== "" && hosts.some((listed) => name === listed || name.endsWith(`.${listed}`));

/** True when `host` is a listed host or a subdomain of one, on any scheme and port. */
export function phiHostListed(host: string, sites: readonly string[]): boolean {
	return covers(listedHostnames(sites), canonicalHost(host));
}

/** True when a cookie of `domain` is sent to a listed host or was set by one, so it can carry a listed session. */
export function phiCookieDomainListed(domain: string, sites: readonly string[]): boolean {
	const name = canonicalHost(domain);
	return name !== "" && listedHostnames(sites).some((listed) => listed === name || listed.endsWith(`.${name}`) || name.endsWith(`.${listed}`));
}

/** The listed host names, each once, without dots and in lower case. */
export function phiListedHosts(sites: readonly string[]): string[] {
	return [...new Set(listedHostnames(sites))];
}

/** True when `live` lists a host that `launch` does not cover, so a browser that started with `launch` was not given a block for it. */
export function phiHostsMissing(launch: readonly string[], live: readonly string[]): boolean {
	const covered = listedHostnames(launch);
	return listedHostnames(live).some((host) => !covers(covered, host));
}

function mappedV6(host: string): string {
	const [a, b, c, d] = host.split(".").map(Number) as [number, number, number, number];
	return `::ffff:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

/** The host strings a browser can send for a listed host: the name with and without a trailing dot, an IPv4 address with its IPv4-mapped IPv6 form, an IPv6 literal. */
export function phiSpellings(host: string): string[] {
	if (host.startsWith("[")) return [host];
	return isIpv4(host) ? [host, `[${mappedV6(host)}]`] : [host, `${host}.`];
}

/** Chromium `--host-resolver-rules` values that make each listed host and its subdomains unresolvable, also with a trailing dot; the flag ignores scheme and port. */
export function phiHostRules(sites: readonly string[]): string[] {
	return phiListedHosts(sites).flatMap((host) => {
		if (host.startsWith("[")) return [`MAP ${host.slice(1, -1)} ~NOTFOUND`];
		if (isIpv4(host)) return [`MAP ${host} ~NOTFOUND`, `MAP ${host}. ~NOTFOUND`, `MAP ${mappedV6(host)} ~NOTFOUND`];
		return [`MAP ${host} ~NOTFOUND`, `MAP ${host}. ~NOTFOUND`, `MAP *.${host} ~NOTFOUND`, `MAP *.${host}. ~NOTFOUND`];
	});
}

/** Why the block for the listed hosts does not fit in one launch flag, without a host name, or undefined when it fits. */
export function phiRulesTooLong(sites: readonly string[]): string | undefined {
	const bytes = phiHostRules(sites).join(",").length;
	return bytes > PHI_RULES_MAX_BYTES ? `needs ${bytes} bytes of browser rules; the limit is ${PHI_RULES_MAX_BYTES}` : undefined;
}
