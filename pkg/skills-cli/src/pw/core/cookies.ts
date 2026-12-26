import { phiCookieDomainListed, phiHostListed } from "@dg/common";
import type { BrowserContext, Cookie } from "playwright-core";

export const formatCookie = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path})`;

export const formatCookieDetail = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path}, ` +
	`httpOnly: ${cookie.httpOnly}, secure: ${cookie.secure}, sameSite: ${cookie.sameSite}, expires: ${cookie.expires})`;

/** The cookies minus those a listed site sends or sets, so a listed session token never reaches the agent. */
export const visibleCookies = <T extends Pick<Cookie, "domain">>(
	cookies: readonly T[],
	sites: readonly string[],
): T[] => cookies.filter((cookie) => !phiCookieDomainListed(cookie.domain, sites));

/** True for a parent-domain cookie of a listed host: the browser sends it to unlisted siblings and `document.cookie` shows it there. A host-only cookie of a parent host never goes to the listed host. */
export const sharedLogin = (cookie: Pick<Cookie, "domain">, sites: readonly string[]): boolean =>
	cookie.domain.startsWith(".") && phiCookieDomainListed(cookie.domain, sites) && !phiHostListed(cookie.domain, sites);

const HELD_MAX = 64;
const cookieKey = ({ name, domain, path }: Pick<Cookie, "name" | "domain" | "path">): string => `${name}\n${domain}\n${path}`;
const reaches = (domain: string, host: string): boolean => {
	const name = domain.replace(/^\.+/, "").toLowerCase();
	const target = host.toLowerCase().replace(/\.+$/, "");
	return name !== "" && (target === name || target.endsWith(`.${name}`));
};

/** The shared logins that dg cleared and holds in memory only, and the entries whose shared logins the person let the browser use. Nothing here is written to disk, a log, a reply or a trace. */
export function createSharedLogins() {
	const held = new Map<string, Cookie>();
	const approved = new Set<string>();
	const related = (cookie: Cookie, entry: string): boolean => sharedLogin(cookie, [entry]);
	return {
		hold(cookies: readonly Cookie[]): void {
			for (const cookie of cookies) {
				if (held.size >= HELD_MAX && !held.has(cookieKey(cookie))) break;
				held.set(cookieKey(cookie), cookie);
			}
		},
		approved: (entry: string): boolean => approved.has(entry),
		pending(sites: readonly string[], host: string): string[] {
			return sites.filter((entry) => !approved.has(entry) && [...held.values()].some((cookie) => related(cookie, entry) && reaches(cookie.domain, host)));
		},
		drop(entry: string): void {
			for (const [key, cookie] of held) if (related(cookie, entry)) held.delete(key);
		},
		revoke(entry: string): void {
			approved.delete(entry);
		},
		async approve(context: BrowserContext, entry: string, sites: readonly string[]): Promise<void> {
			const rest = sites.filter((site) => site !== entry && !approved.has(site));
			approved.add(entry);
			const back = [...held].filter(([, cookie]) => cookie.httpOnly && related(cookie, entry) && !sharedLogin(cookie, rest));
			if (back.length > 0) await context.addCookies(back.map(([, cookie]) => cookie));
			for (const [key] of back) held.delete(key);
		},
	};
}

export type SharedLogins = ReturnType<typeof createSharedLogins>;

/** Clears every shared login from the browser and returns the domains it cleared. A copy goes into memory first, for the question that the person may answer later; an entry that the person approved is left alone. */
export async function clearSharedLogins(context: BrowserContext, sites: readonly string[], logins?: SharedLogins): Promise<string[]> {
	if (sites.length === 0) return [];
	const open = logins ? sites.filter((site) => !logins.approved(site)) : sites;
	const shared = (await context.cookies()).filter((cookie) => sharedLogin(cookie, open));
	logins?.hold(shared);
	await Promise.all(shared.map(({ name, domain, path }) => context.clearCookies({ name, domain, path })));
	return shared.map(({ domain }) => domain);
}
