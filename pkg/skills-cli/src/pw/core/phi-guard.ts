import { readDgToml } from "@dg/common/node";
import type { BrowserContext, Frame, Page } from "playwright-core";
import type { Events } from "./events";
import { BROWSER_PAGE_LABEL, blockedAddress, phiOrigin } from "./phi";

const READ_TTL_MS = 1_000;

export type PhiList = {
	get(): readonly string[];
	refresh(): readonly string[];
};

/** The list from config.toml. A read that fails keeps the last list, so a broken file never opens a site. */
export function configPhiList(
	read: () => readonly string[] = () => readDgToml(process.env).pw.phi_sites,
	now: () => number = Date.now,
): PhiList {
	let sites = read();
	let readAt = now();
	const refresh = (): readonly string[] => {
		try {
			sites = read();
		} catch {}
		readAt = now();
		return sites;
	};
	return { get: () => (now() - readAt >= READ_TTL_MS ? refresh() : sites), refresh };
}

export const blockedNotice = (what: string): string =>
	what === BROWSER_PAGE_LABEL
		? "- [Blocked: a page of the browser itself; it stays closed while [pw] phi_sites is not empty]"
		: `- [Blocked: ${what} is on the PHI site list in [pw] phi_sites; dg's own browser does not open it. The person can allow it]`;

export const BLOCKED_ERROR = (what: string): string =>
	what === BROWSER_PAGE_LABEL
		? "Pages of the browser itself stay closed while [pw] phi_sites is not empty, because they can list the pages of a listed site."
		: `${what} is on the PHI site list in [pw] phi_sites, so dg's own browser does not open it. The person can allow it. Next: ask the person to allow this site.`;

export const UNGUARDED_ERROR =
	"This browser cannot be kept off the sites in [pw] phi_sites (it is attached, or it is Firefox or WebKit), so pw runs nothing in it while the list is not empty. Next: ask the person to empty the list, or open a Chromium browser with dg.";

export const RUN_CODE_ERROR =
	"pw run-code is refused while [pw] phi_sites is not empty: code gets the real page and context, which hold the cookies of a listed site and can send requests from dg itself. Next: use the pw verbs, or ask the person to empty the list.";

export type PhiGuard = { enforce(): Promise<void> };

const ignore = (): undefined => undefined;

/** Aborts every request to a listed host and cuts every tab or frame that shows a listed or browser-internal page. */
export async function installPhiGuard(context: BrowserContext, events: Events, list: PhiList): Promise<PhiGuard> {
	const note = (page: Page | undefined, what: string): void => {
		const target = page && !page.isClosed() ? page : context.pages()[0];
		if (target) events.note(target, blockedNotice(what));
	};

	let routed = false;
	const route = async (): Promise<void> => {
		if (routed || list.get().length === 0) return;
		routed = true;
		const listed = (url: URL) => phiOrigin(url.href, list.get()) !== undefined;
		await context.route(listed, async (route) => {
			const request = route.request();
			let page: Page | undefined;
			try {
				page = request.frame().page();
			} catch {}
			note(page, phiOrigin(request.url(), list.get()) ?? "an address");
			await route.abort("blockedbyclient").catch(ignore);
		});
		await context.routeWebSocket(listed, (socket) => void socket.close().catch(ignore));
	};

	const cut = async (page: Page, frame: Frame, what: string): Promise<void> => {
		events.clearConsole(page);
		events.clearRequests(page);
		events.drainNotices(page);
		events.takeDialog(page);
		events.takeChooser(page);
		if (frame !== page.mainFrame()) await frame.goto("about:blank").catch(ignore);
		else if (context.pages().length > 1) await page.close().catch(ignore);
		else await page.goto("about:blank").catch(ignore);
		note(page, what);
	};

	const inspect = (page: Page, frame: Frame): Promise<void> => {
		const what = blockedAddress(frame.url(), list.get());
		return what === undefined ? Promise.resolve() : cut(page, frame, what);
	};

	const watch = (page: Page): void => {
		page.on("framenavigated", (frame) => void inspect(page, frame));
	};

	for (const page of context.pages()) watch(page);
	context.on("page", (page) => {
		watch(page);
		void Promise.all(page.frames().map((frame) => inspect(page, frame)));
	});

	const enforce = async (): Promise<void> => {
		await route();
		await Promise.all(context.pages().flatMap((page) => page.frames().map((frame) => inspect(page, frame))));
	};
	await enforce();
	return { enforce };
}
