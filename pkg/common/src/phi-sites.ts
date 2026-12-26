const SITE_KEY = /^https?:\/\/[a-z0-9.:[\]-]+$/;

export const PHI_SITES_MAX = 256;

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
	const host = page.hostname.endsWith(".") ? page.hostname.slice(0, -1) : page.hostname;
	return sites.some((site) => {
		const key = parseKey(site);
		return (
			key !== undefined &&
			key.protocol === page.protocol &&
			key.port === page.port &&
			(host === key.hostname || host.endsWith(`.${key.hostname}`))
		);
	});
}

/** The listed sites that `after` no longer covers, because they are gone or narrowed to a smaller host, scheme or port. */
export function phiSitesDropped(before: readonly string[], after: readonly string[]): string[] {
	return before.filter((site) => !isPhiSite(site, after));
}

/** The address with its text fragment directive (`:~:` and all after it) cut off; the browser scrolls to a matching text and that tells the agent the text is on the page. */
export function withoutTextDirective(url: string): string {
	const hash = url.indexOf("#");
	if (hash < 0) return url;
	const directive = url.indexOf(":~:", hash);
	if (directive < 0) return url;
	return directive === hash + 1 ? url.slice(0, hash) : url.slice(0, directive);
}

const BLANK_PAGES = new Set(["", "about:blank", "about:srcdoc"]);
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
	if (!BLANK_PAGES.has(url)) return innerAddress(url);
	return opener !== undefined && !BLANK_PAGES.has(opener) ? innerAddress(opener) : url;
}

function listedHostnames(sites: readonly string[]): string[] {
	return sites.flatMap((site) => {
		const key = parseKey(site);
		return key ? [key.hostname] : [];
	});
}

const withoutDots = (host: string): string => host.replace(/^\.+/, "").replace(/\.+$/, "");

/** True when `host` is a listed host or a subdomain of one, on any scheme and port. */
export function phiHostListed(host: string, sites: readonly string[]): boolean {
	const name = withoutDots(host).toLowerCase();
	return name !== "" && listedHostnames(sites).some((listed) => name === listed || name.endsWith(`.${listed}`));
}

/** True when a cookie of `domain` is sent to a listed host or was set by one, so it can carry a listed session. */
export function phiCookieDomainListed(domain: string, sites: readonly string[]): boolean {
	const name = withoutDots(domain).toLowerCase();
	return name !== "" && listedHostnames(sites).some((listed) => listed === name || listed.endsWith(`.${name}`) || name.endsWith(`.${listed}`));
}

/** Chromium `--host-resolver-rules` values that make each listed host and its subdomains unresolvable; the flag ignores scheme and port. */
export function phiHostRules(sites: readonly string[]): string[] {
	const hosts = [...new Set(listedHostnames(sites))];
	return hosts.flatMap((host) => {
		const rules = [`MAP ${host} ~NOTFOUND`];
		if (!host.startsWith("[") && !/^\d+(?:\.\d+){3}$/.test(host)) rules.push(`MAP *.${host} ~NOTFOUND`);
		return rules;
	});
}
