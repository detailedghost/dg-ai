import { phiCookieDomainListed } from "@dg/common";
import type { Cookie } from "playwright-core";

export const formatCookie = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path})`;

export const formatCookieDetail = (cookie: Cookie): string =>
	`${cookie.name}=${cookie.value} (domain: ${cookie.domain}, path: ${cookie.path}, ` +
	`httpOnly: ${cookie.httpOnly}, secure: ${cookie.secure}, sameSite: ${cookie.sameSite}, expires: ${cookie.expires})`;

/** The cookies minus those a listed site sends or sets, so a listed session token never reaches the agent. */
export const visibleCookies = <T extends Pick<Cookie, "domain">>(
	cookies: readonly T[],
	sites: readonly string[] | undefined,
): T[] =>
	sites?.length
		? cookies.filter((cookie) => !phiCookieDomainListed(cookie.domain, sites))
		: [...cookies];
