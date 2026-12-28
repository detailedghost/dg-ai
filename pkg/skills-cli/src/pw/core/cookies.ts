import { phiCookieDomainListed, phiHostListed } from "@dg/common";
import type { BrowserContext, Cookie } from "playwright-core";
import { phiCookieListed } from "../../utils/phi-cookie";

export const formatCookie = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path})`;

export const formatCookieDetail = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path}, ` +
	`httpOnly: ${cookie.httpOnly}, secure: ${cookie.secure}, sameSite: ${cookie.sameSite}, expires: ${cookie.expires})`;

/** The cookies minus those a listed site sends or sets, so a listed session token never reaches the agent. */
export const visibleCookies = <T extends Pick<Cookie, "domain">>(
	cookies: readonly T[],
	sites: readonly string[],
): T[] => cookies.filter((cookie) => !phiCookieListed(cookie, sites));

/** True for a parent-domain cookie of a listed host: the browser sends it to unlisted siblings and `document.cookie` shows it there. A host-only cookie of a parent host never goes to the listed host. */
export const sharedLogin = (cookie: Pick<Cookie, "domain">, sites: readonly string[]): boolean =>
	cookie.domain.startsWith(".") && phiCookieDomainListed(cookie.domain, sites) && !phiHostListed(cookie.domain, sites);

/** Clears every shared login from the browser and returns the domains it cleared. A person's answer to keep one belongs here later; today the default is to clear. */
export async function clearSharedLogins(context: BrowserContext, sites: readonly string[]): Promise<string[]> {
	if (sites.length === 0) return [];
	const shared = (await context.cookies()).filter((cookie) => sharedLogin(cookie, sites));
	await Promise.all(shared.map(({ name, domain, path }) => context.clearCookies({ name, domain, path })));
	return shared.map(({ domain }) => domain);
}
