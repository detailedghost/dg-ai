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
/** A host-only copy that dg wrote. `doomed` means that its approval ended and the browser may still hold it. */
type Copy = { entry: string; name: string; value: string; domain: string; path: string; expires: number; state: "written" | "doomed" };
/** The approved pairs of a list entry and a host. The object is the approval, so a new Yes for the same pair is another one. */
type Grants = ReadonlyMap<string, object>;
const expired = ({ expires }: Pick<Cookie, "expires">): boolean => expires >= 0 && expires * 1_000 <= Date.now();
const cookieKey = ({ name, domain, path }: Pick<Cookie, "name" | "domain" | "path">): string => `${name}\n${domain}\n${path}`;
const reaches = (domain: string, host: string): boolean => {
	const name = domain.replace(/^\.+/, "").toLowerCase();
	const target = host.toLowerCase().replace(/\.+$/, "");
	return name !== "" && (target === name || target.endsWith(`.${name}`));
};
const hostOf = (entry: string): string => new URL(entry).hostname;

const inBrowser = async (context: BrowserContext): Promise<Map<string, string>> => new Map((await context.cookies()).map((cookie) => [cookieKey(cookie), cookie.value]));

/** Clears every shared login from the browser. `keep` gets each one before the clear. */
async function takeOut(context: BrowserContext, sites: readonly string[], keep: (cookies: readonly Cookie[]) => void = () => undefined): Promise<Cookie[]> {
	const shared = (await context.cookies()).filter((cookie) => sharedLogin(cookie, sites));
	keep(shared);
	await Promise.all([...new Set(shared.map(({ domain }) => domain))].map((domain) => context.clearCookies({ domain })));
	return shared;
}

/** The one owner of the shared logins of a browser: the ones that dg cleared and holds in memory, the approvals, and the copies that dg put back for them. An approval starts and ends at once. Each read and write of browser cookies takes its turn, so none works on an old read. Nothing here is written to a file, a log, a reply or a trace. */
export function createSharedLogins() {
	const held = new Map<string, Cookie>();
	const grants = new Map<string, object>();
	const copies = new Map<string, Copy>();
	const spent = new Map<string, string>();
	let ended = 0;
	let last: Promise<unknown> = Promise.resolve();
	const turn = <T>(task: () => Promise<T>): Promise<T> => {
		const result = last.then(task);
		last = result.catch(() => undefined);
		return result;
	};
	const pairKey = (entry: string, host: string): string => `${entry}\n${host}`;
	const related = (cookie: Cookie, entry: string): boolean => sharedLogin(cookie, [entry]);
	const copyKey = (cookie: Cookie, host: string): string => cookieKey({ ...cookie, domain: host });
	const offered = (cookie: Cookie, entry: string, host: string): boolean =>
		!expired(cookie) && related(cookie, entry) && reaches(cookie.domain, host) && spent.get(copyKey(cookie, host)) !== cookie.value;

	/** Writes the copies for approvals that still stand after the look at the browser. It leaves a cookie that the host set itself. */
	async function put(context: BrowserContext, cookies: readonly Cookie[], sites: readonly string[], approved: Grants, replace: boolean): Promise<void> {
		const stands = (pair: string): boolean => approved.has(pair) && grants.get(pair) === approved.get(pair);
		const wanted = [...approved.keys()].filter(stands).flatMap((pair) => {
			const [entry, host] = pair.split("\n") as [string, string];
			const rest = sites.filter((site) => site !== entry);
			return cookies
				.filter((cookie) => cookie.httpOnly && offered(cookie, entry, host) && !phiCookieListed(cookie, rest))
				.map((cookie) => ({ pair, entry, key: copyKey(cookie, host), cookie: { ...cookie, domain: host, expires: -1 }, expires: cookie.expires }))
				.filter(({ key }) => replace || !copies.has(key));
		});
		if (wanted.length === 0) return;
		const present = await inBrowser(context);
		const ready = wanted.filter(({ pair, key }) => stands(pair) && (copies.has(key) || !present.has(key)));
		if (ready.length === 0) return;
		for (const { entry, key, cookie, expires } of ready) copies.set(key, { entry, name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, expires, state: "written" });
		await context.addCookies(ready.map(({ cookie }) => cookie));
	}

	/** Deletes doomed copies until none is left, also one that is doomed meanwhile. A copy that its host changed or deleted never goes back there. */
	async function removeDoomed(context: BrowserContext): Promise<void> {
		for (;;) {
			for (const copy of copies.values()) if (expired(copy)) copy.state = "doomed";
			const doomed = [...copies].filter(([, { state }]) => state === "doomed");
			if (doomed.length === 0) return;
			const present = await inBrowser(context);
			for (const [key, { value }] of doomed) if (present.get(key) !== value) spent.set(key, value);
			const results = await Promise.allSettled(doomed.map(([, { name, domain, path }]) => context.clearCookies({ name, domain, path })));
			for (const [at, [key]] of doomed.entries()) if (results[at]?.status === "fulfilled") copies.delete(key);
			if (results.some(({ status }) => status === "rejected")) throw new Error("a restored login could not be removed");
		}
	}

	const end = (matches: (entry: string, host: string) => boolean): void => {
		for (const pair of [...grants.keys()]) if (matches(...(pair.split("\n") as [string, string]))) grants.delete(pair);
		for (const copy of copies.values()) if (matches(copy.entry, copy.domain)) copy.state = "doomed";
		ended += 1;
	};

	const hold = (cookies: readonly Cookie[]): void => {
		for (const cookie of cookies) {
			if (held.size >= HELD_MAX && !held.has(cookieKey(cookie))) break;
			held.set(cookieKey(cookie), cookie);
			for (const key of spent.keys()) {
				const [name, host, path] = key.split("\n") as [string, string, string];
				if (name === cookie.name && path === cookie.path && reaches(cookie.domain, host)) spent.delete(key);
			}
		}
	};

	return {
		hold,
		approved: (entry: string, host: string): boolean => grants.has(pairKey(entry, host)),
		ended: (): number => ended,
		/** True while the browser may hold a copy whose approval ended. */
		ending: (): boolean => [...copies.values()].some((copy) => copy.state === "doomed" || expired(copy)),
		isRestored: (cookie: Pick<Cookie, "name" | "domain" | "path">): boolean => copies.has(cookieKey(cookie)),
		pending(sites: readonly string[], host: string): string[] {
			return sites.filter((entry) => !grants.has(pairKey(entry, host)) && !phiHostListed(host, [entry]) && [...held.values()].some((cookie) => offered(cookie, entry, host)));
		},
		drop(entry: string): void {
			for (const [key, cookie] of held) if (related(cookie, entry)) held.delete(key);
		},
		revoke: (entry: string): void => end((other) => other === entry),
		revokePair: (entry: string, host: string): void => end((other, at) => other === entry && at === host),
		endAll: (): void => end(() => true),
		approve(context: BrowserContext, entry: string, host: string, sites: readonly string[]): Promise<void> {
			const pair = pairKey(entry, host);
			const grant = grants.get(pair) ?? {};
			grants.set(pair, grant);
			return turn(async () => {
				await removeDoomed(context);
				await put(context, [...held.values()], sites, new Map([[pair, grant]]), false);
			});
		},
		/** Clears the shared logins and gives each approval of now a copy of what the site set again. */
		clear(context: BrowserContext, sites: readonly string[]): Promise<Cookie[]> {
			const approved = new Map(grants);
			return turn(async () => {
				const shared = await takeOut(context, sites, hold);
				await put(context, shared, sites, approved, true);
				return shared;
			});
		},
		flush: (context: BrowserContext): Promise<void> => turn(() => removeDoomed(context)),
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

/** Clears every shared login from the browser and returns the domains that it cleared. With `logins`, a copy stays in memory for the question that the person may answer later. */
export async function clearSharedLogins(context: BrowserContext, sites: readonly string[], logins?: SharedLogins): Promise<string[]> {
	if (sites.length === 0) return [];
	const shared = await (logins ? logins.clear(context, sites) : takeOut(context, sites));
	return [...new Set(shared.map(({ domain }) => domain))];
}
