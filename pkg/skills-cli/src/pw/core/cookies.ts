import type { BrowserContext, Cookie } from "playwright-core";
import { phiHostListed } from "@dg/common";
import { phiCookieListed, sharedLogin } from "../../utils/phi-cookie";

export const formatCookie = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path})`;

export const formatCookieDetail = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path}, ` +
	`httpOnly: ${cookie.httpOnly}, secure: ${cookie.secure}, sameSite: ${cookie.sameSite}, expires: ${cookie.expires})`;

export type CookieHider = (cookie: Pick<Cookie, "name" | "domain" | "path">) => boolean;

/** The cookies minus those a listed site sends or sets and those that dg restored for the person's Yes, so a login value never reaches the agent. */
export const visibleCookies = <T extends Pick<Cookie, "name" | "domain" | "path">>(
	cookies: readonly T[],
	sites: readonly string[],
	hidden?: CookieHider,
): T[] => cookies.filter((cookie) => !phiCookieListed(cookie, sites) && !hidden?.(cookie));

const HELD_MAX = 64;
/** A copy that dg put back. `written` is true from its write until its end. */
type Tracked = { entry: string; name: string; value: string; written: boolean; domain: string; path: string; expires: number };
const expired = ({ expires }: Pick<Cookie, "expires">): boolean => expires >= 0 && expires * 1_000 <= Date.now();
const cookieKey = ({ name, domain, path }: Pick<Cookie, "name" | "domain" | "path">): string => `${name}\n${domain}\n${path}`;
const reaches = (domain: string, host: string): boolean => {
	const name = domain.replace(/^\.+/, "").toLowerCase();
	const target = host.toLowerCase().replace(/\.+$/, "");
	return name !== "" && (target === name || target.endsWith(`.${name}`));
};
const hostOf = (entry: string): string => new URL(entry).hostname;

/** The shared logins that dg cleared and holds in memory only, the pairs of a list entry and a host that the person let use one, and the host-only copies that dg put back for those pairs. Nothing here is written to a file, a log, a reply or a trace. */
export function createSharedLogins() {
	const held = new Map<string, Cookie>();
	const pairs = new Set<string>();
	const restored = new Map<string, Tracked>();
	const spent = new Map<string, string>();
	let doomed: Tracked[] = [];
	let ended = 0;
	const pairKey = (entry: string, host: string): string => `${entry}\n${host}`;
	const related = (cookie: Cookie, entry: string): boolean => sharedLogin(cookie, [entry]);
	const copyKey = (cookie: Cookie, host: string): string => cookieKey({ ...cookie, domain: host });
	const offered = (cookie: Cookie, entry: string, host: string): boolean =>
		!expired(cookie) && related(cookie, entry) && reaches(cookie.domain, host) && spent.get(copyKey(cookie, host)) !== cookie.value;

	async function restore(context: BrowserContext, candidates: readonly Cookie[], sites: readonly string[], chosen: Iterable<string>): Promise<void> {
		const back = new Map<string, { cookie: Cookie; tracked: Tracked }>();
		for (const pair of chosen) {
			const [entry, host] = pair.split("\n") as [string, string];
			const rest = sites.filter((site) => site !== entry);
			for (const cookie of candidates) {
				if (!cookie.httpOnly || !offered(cookie, entry, host) || phiCookieListed(cookie, rest)) continue;
				const { name, value, path, expires } = cookie;
				back.set(copyKey(cookie, host), { cookie: { ...cookie, domain: host, expires: -1 }, tracked: { entry, name, value, domain: host, path, expires, written: false } });
			}
		}
		if (back.size === 0) return;
		const replaced = new Set(restored.keys());
		for (const [key, { tracked }] of back) restored.set(key, tracked);
		const inBrowser = new Set((await context.cookies()).map(cookieKey));
		for (const [key, { tracked }] of [...back]) {
			if (restored.get(key) !== tracked) back.delete(key);
			else if (inBrowser.has(key) && !replaced.has(key)) {
				back.delete(key);
				restored.delete(key);
			}
		}
		if (back.size === 0) return;
		await context.addCookies([...back.values()].map(({ cookie }) => cookie));
		for (const { tracked } of back.values()) tracked.written = true;
		const late = [...back].filter(([key]) => !restored.has(key));
		if (late.length === 0) return;
		doomed.push(...late.map(([, { tracked }]) => tracked));
		await flush(context);
	}

	/** Remembers each copy that its host changed or deleted, so the old value never goes back there. */
	async function learn(context: BrowserContext, ending: readonly Tracked[]): Promise<void> {
		const written = ending.filter((tracked) => tracked.written);
		if (written.length === 0) return;
		for (const tracked of written) tracked.written = false;
		const now = new Map((await context.cookies().catch(() => [])).map((cookie) => [cookieKey(cookie), cookie.value]));
		for (const tracked of written) if (now.get(cookieKey(tracked)) !== tracked.value) spent.set(cookieKey(tracked), tracked.value);
	}

	async function flush(context: BrowserContext): Promise<void> {
		for (const [key, tracked] of [...restored]) {
			if (!expired(tracked)) continue;
			doomed.push(tracked);
			restored.delete(key);
		}
		const ending = [...doomed];
		await learn(context, ending);
		const cleared = await Promise.all(
			ending.map((tracked) =>
				context.clearCookies({ name: tracked.name, domain: tracked.domain, path: tracked.path }).then(
					() => {
						doomed = doomed.filter((other) => other !== tracked);
						return true;
					},
					() => false,
				),
			),
		);
		if (cleared.includes(false)) throw new Error("a restored login could not be removed");
	}

	const end = (matches: (entry: string, host: string) => boolean): void => {
		for (const pair of [...pairs]) if (matches(...(pair.split("\n") as [string, string]))) pairs.delete(pair);
		for (const [key, tracked] of [...restored]) {
			if (!matches(tracked.entry, tracked.domain)) continue;
			doomed.push(tracked);
			restored.delete(key);
		}
		ended += 1;
	};

	return {
		hold(cookies: readonly Cookie[]): void {
			for (const cookie of cookies) {
				if (held.size >= HELD_MAX && !held.has(cookieKey(cookie))) break;
				held.set(cookieKey(cookie), cookie);
				for (const key of spent.keys()) {
					const [name, host, path] = key.split("\n") as [string, string, string];
					if (name === cookie.name && path === cookie.path && reaches(cookie.domain, host)) spent.delete(key);
				}
			}
		},
		approved: (entry: string, host: string): boolean => pairs.has(pairKey(entry, host)),
		ended: (): number => ended,
		isRestored: (cookie: Pick<Cookie, "name" | "domain" | "path">): boolean => restored.has(cookieKey(cookie)) || doomed.some((tracked) => cookieKey(tracked) === cookieKey(cookie)),
		pending(sites: readonly string[], host: string): string[] {
			return sites.filter((entry) => !pairs.has(pairKey(entry, host)) && !phiHostListed(host, [entry]) && [...held.values()].some((cookie) => offered(cookie, entry, host)));
		},
		drop(entry: string): void {
			for (const [key, cookie] of held) if (related(cookie, entry)) held.delete(key);
		},
		revoke: (entry: string): void => end((other) => other === entry),
		revokePair: (entry: string, host: string): void => end((other, at) => other === entry && at === host),
		endAll: (): void => end(() => true),
		async approve(context: BrowserContext, entry: string, host: string, sites: readonly string[]): Promise<void> {
			const pair = pairKey(entry, host);
			if (pairs.has(pair)) return;
			pairs.add(pair);
			if (doomed.length > 0) await flush(context);
			if (pairs.has(pair)) await restore(context, [...held.values()], sites, [pair]);
		},
		reapply: (context: BrowserContext, cookies: readonly Cookie[], sites: readonly string[]): Promise<void> => restore(context, cookies, sites, pairs),
		flush,
	};
}

export type SharedLogins = ReturnType<typeof createSharedLogins>;

/** Removes every session cookie of a kept profile. Chromium writes them to the profile and brings them back after a hard kill, so a login that dg put back for a Yes could outlive it. */
export async function purgeSessionCookies(context: BrowserContext): Promise<void> {
	const session = async () => (await context.cookies()).filter((cookie) => cookie.expires === -1);
	await Promise.all((await session()).map(({ name, domain, path }) => context.clearCookies({ name, domain, path })));
	if ((await session()).length > 0) throw new Error("dg could not remove the session cookies that the last run of this browser left in its profile. Next: run pw delete-data for this browser, then open it again.");
}

const isAddress = (host: string): boolean => host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);

/** The widest parent domain through which a host can share a cookie, or undefined. The browser decides it in an empty throwaway context, so its own public suffix list applies and a whole public suffix is never the answer. */
export async function sharedParent(context: BrowserContext, host: string): Promise<string | undefined> {
	const labels = host.replace(/\.+$/, "").split(".");
	if (isAddress(host) || labels.length < 2) return undefined;
	const cdp = await context.browser()?.newBrowserCDPSession();
	if (!cdp) throw new Error("This browser cannot tell which sites share a login with the site, so the access is not given.");
	try {
		const { browserContextId } = await cdp.send("Target.createBrowserContext");
		try {
			for (let from = labels.length - 1; from > 0; from -= 1) {
				const domain = `.${labels.slice(from).join(".")}`;
				await cdp.send("Storage.setCookies", { browserContextId, cookies: [{ name: "dg-parent", value: "1", url: `http://${host}/`, domain }] });
				const { cookies } = await cdp.send("Storage.getCookies", { browserContextId });
				if (cookies.some((cookie) => cookie.domain === domain)) return domain.slice(1);
			}
			return undefined;
		} finally {
			await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => undefined);
		}
	} finally {
		await cdp.detach().catch(() => undefined);
	}
}

/** Clears every shared login from the browser, keeps a copy in memory for the question that the person may answer later, and puts back a host-only, session-only copy for each approved pair of entry and host. It returns the domains that it cleared. */
export async function clearSharedLogins(context: BrowserContext, sites: readonly string[], logins?: SharedLogins): Promise<string[]> {
	if (sites.length === 0) return [];
	const shared = (await context.cookies()).filter((cookie) => sharedLogin(cookie, sites));
	logins?.hold(shared);
	const domains = [...new Set(shared.map(({ domain }) => domain))];
	await Promise.all(domains.map((domain) => context.clearCookies({ domain })));
	if (logins && shared.length > 0) await logins.reapply(context, shared, sites);
	return domains;
}
