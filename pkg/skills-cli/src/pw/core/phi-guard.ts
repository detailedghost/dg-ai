import type { BrowserContext, Dialog, Frame, Page } from "playwright-core";
import type { PhiList } from "../../utils/phi-config";
export { configPhiList, type PhiList } from "../../utils/phi-config";
import type { Events } from "./events";
import { clearSharedLogins, type SharedLogins } from "./cookies";
import { sisterOrigin } from "../../utils/phi-block";
import { BROWSER_PAGE_LABEL, blockedAddress, isNewTab, phiOrigin } from "./phi";

const MOVE_MS = 3_000;
const ENFORCE_MS = 15_000;

export const blockedNotice = (what: string): string =>
	what === BROWSER_PAGE_LABEL
		? "- [Blocked: a page of the browser itself; it stays closed while [pw] phi_sites is not empty]"
		: `- [Blocked: ${what} is on the PHI site list in [pw] phi_sites; dg's own browser does not open it]`;

export const sisterNotice = (what: string): string =>
	`- [Blocked: ${what} can share a login with a site that the person allowed in this browser, so it stays closed here until that access ends. Only pw goto and pw tab-new ask the person to open it]`;

export const SHARED_LOGIN_NOTICE =
	"- [A shared login was withheld: a login that a site in [pw] phi_sites shares with other sites through a parent domain was removed from this browser. A sign-in that uses the parent domain does not stay in this browser while that site is listed]";

export const CLEAR_ERROR = (failure: string): string =>
	`${failure}. A login that a site in [pw] phi_sites shares with other sites may still be in this browser, so pw runs nothing here but close. Next: close this browser and open it again.`;

export const BLOCKED_ERROR = (what: string): string =>
	what === BROWSER_PAGE_LABEL
		? "Pages of the browser itself stay closed while [pw] phi_sites is not empty, because they can list the pages of a listed site."
		: `${what} is on the PHI site list in [pw] phi_sites, so dg's own browser does not open it. Next: open a page that is not on the list, or use pw --ext.`;

export const CONFIG_ERROR = (failure: string): string =>
	`${failure}. pw cannot tell which sites [pw] phi_sites lists now, so it runs nothing here but close. Next: ask the person to fix config.toml, or close this browser.`;

export const RECORDING_NEW_TAB_ERROR =
	"The new tab page of the browser is open and can name sites that this profile opened before, so pw does not start a recording while [pw] phi_sites is not empty. Next: close the new tab page, then start the recording.";

export const TRACE_REFUSED_ERROR =
	"pw does not start a trace while [pw] phi_sites is not empty: a trace can hold a login that a listed site shares with other sites. Next: ask the person whether a trace is needed.";

export const TRACE_DISCARDED_ERROR =
	"A shared login was cleared from this browser, so the trace was discarded and no trace file was saved. Next: ask the person whether a trace is needed.";

export const STALE_ERROR =
	"A host in [pw] phi_sites is new since this browser started, so this browser has no block for it and pw runs nothing here but close. Next: close this browser and open it again.";

export const NEW_TAB_ERROR =
	"The new tab page of the browser can name sites that this profile opened before, so pw does not read it while [pw] phi_sites is not empty. Next: open a page with pw goto.";

export const UNGUARDED_ERROR =
	"This browser cannot be kept off the sites in [pw] phi_sites (it is attached, or it is Firefox or WebKit), so pw runs nothing in it while the list is not empty. Next: open a Chromium browser with dg.";

export const RUN_CODE_ERROR =
	"pw run-code is refused while [pw] phi_sites is not empty: code gets the real page and context, which hold the cookies of a listed site and can send requests from dg itself. Next: use the pw verbs.";

export type PhiGuard = { enforce(): Promise<void>; clearFailure(): string | undefined };

const ignore = (): undefined => undefined;

const within = async <T>(work: Promise<T>, ms: number): Promise<T | "timeout"> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([work, new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), ms)))]);
	} finally {
		clearTimeout(timer);
	}
};

const release = (dialog: Dialog): Promise<void> => (dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss()).catch(ignore);

/** Aborts every request to a listed host and cuts every tab or frame that shows a listed or browser-internal page. */
export async function installPhiGuard(
	context: BrowserContext,
	events: Events,
	list: PhiList,
	onNewTab: () => void = ignore,
	onSharedLogin: () => Promise<void> | void = ignore,
	logins?: SharedLogins,
): Promise<PhiGuard> {
	const wholeList = (): readonly string[] => list.all?.() ?? list.get();
	const closedSister = (address: string): string | undefined => sisterOrigin(address, list.sisters?.());
	const active = (): boolean => list.get().length > 0 || (list.sisters?.().parents.length ?? 0) > 0;
	const listed = (url: URL | string): boolean => {
		const address = typeof url === "string" ? url : url.href;
		return phiOrigin(address, list.get()) !== undefined || closedSister(address) !== undefined;
	};
	const noticeFor = (address: string): string | undefined => {
		const what = blockedAddress(address, list.get(), wholeList());
		if (what !== undefined) return blockedNotice(what);
		const sister = closedSister(address);
		return sister === undefined ? undefined : sisterNotice(sister);
	};
	events.guardDownloads((url) => listed(url));

	const note = (page: Page | undefined, notice: string): void => {
		const target = page && !page.isClosed() ? page : context.pages()[0];
		if (target) events.note(target, notice);
	};

	let routing: Promise<void> | undefined;
	let routedHttp = false;
	let routedSocket = false;
	const installRoutes = async (): Promise<void> => {
		if (!routedHttp) {
			await context.route(listed, async (route) => {
				const request = route.request();
				let page: Page | undefined;
				try {
					page = request.frame().page();
				} catch {}
				note(page, noticeFor(request.url()) ?? blockedNotice("an address"));
				await route.abort("blockedbyclient").catch(ignore);
			});
			routedHttp = true;
		}
		if (!routedSocket) {
			await context.routeWebSocket(listed, (socket) => void socket.close().catch(ignore));
			routedSocket = true;
		}
	};
	const route = async (): Promise<void> => {
		if ((routedHttp && routedSocket) || !active()) return;
		routing ??= installRoutes().finally(() => {
			routing = undefined;
		});
		await routing;
	};

	const leave = async (page: Page): Promise<void> => {
		if (context.pages().length > 1) return void (await page.close().catch(ignore));
		if ((await within(page.goto("about:blank").catch(ignore), MOVE_MS)) !== "timeout") return;
		await context.newPage().catch(ignore);
		await page.close().catch(ignore);
	};

	const cut = async (page: Page, frame: Frame, notice: string): Promise<void> => {
		events.clearConsole(page);
		events.clearRequests(page);
		events.drainNotices(page);
		events.takeChooser(page);
		const open = events.takeDialog(page);
		const onDialog = (dialog: Dialog): void => void release(dialog);
		page.on("dialog", onDialog);
		try {
			if (open) await release(open);
			if (frame !== page.mainFrame()) {
				if ((await within(frame.goto("about:blank").catch(ignore), MOVE_MS)) === "timeout") await leave(page);
			} else await leave(page);
		} finally {
			page.off("dialog", onDialog);
			events.takeDialog(page);
		}
		note(page, notice);
	};

	const inspect = (page: Page, frame: Frame): Promise<void> => {
		if (wholeList().length > 0 && isNewTab(frame.url())) onNewTab();
		const notice = noticeFor(frame.url());
		return notice === undefined ? Promise.resolve() : cut(page, frame, notice);
	};

	const watch = (page: Page): void => {
		page.on("framenavigated", (frame) => void inspect(page, frame));
	};

	for (const page of context.pages()) watch(page);
	context.on("page", watch);

	const openDialogs = (): Promise<unknown> =>
		Promise.all(
			context
				.pages()
				.filter((page) => page.frames().some((frame) => noticeFor(frame.url()) !== undefined))
				.map((page) => {
					const open = events.takeDialog(page);
					return open ? release(open) : undefined;
				}),
		);

	const noticed = new Set<string>();
	let clearFailure: string | undefined;
	const withholdSharedLogins = async (): Promise<void> => {
		try {
			const cleared = await within(clearSharedLogins(context, wholeList(), logins), MOVE_MS);
			if (cleared === "timeout") throw new Error("it took too long");
			clearFailure = undefined;
			if (cleared.length === 0) return;
			for (const page of context.pages()) events.clearRequests(page);
			await onSharedLogin();
			const fresh = cleared.filter((domain) => !noticed.has(domain));
			if (fresh.length === 0) return;
			for (const domain of fresh) noticed.add(domain);
			for (const page of context.pages()) events.note(page, SHARED_LOGIN_NOTICE);
		} catch (error) {
			const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
			clearFailure = `A shared login could not be cleared: ${reason.slice(0, 200)}`;
			await onSharedLogin();
		}
	};

	const enforce = async (): Promise<void> => {
		await openDialogs();
		await withholdSharedLogins();
		await within(route(), MOVE_MS);
		events.purgeDownloads();
		await within(Promise.all(context.pages().flatMap((page) => page.frames().map((frame) => inspect(page, frame)))), ENFORCE_MS);
	};
	const guard: PhiGuard = { enforce, clearFailure: () => clearFailure };
	await enforce();
	if (clearFailure !== undefined) throw new Error(clearFailure);
	return guard;
}
