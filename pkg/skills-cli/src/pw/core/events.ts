import { phiPageAddress } from "@dg/common";
import { chmodSync, existsSync, rmSync, statSync } from "node:fs";
import type {
	BrowserContext,
	ConsoleMessage,
	Dialog,
	Download,
	FileChooser,
	Page,
	Request,
	Response,
} from "playwright-core";
import { discardStaged, publishStaged, stagingPathFor } from "./files";
import { isHiddenBrowserPage, namesListed, openerAddresses, redactListed, shownAddresses, showsHidden } from "./phi";
import { resolveOutput, timestampedName } from "./response";

export type ConsoleEntry = { type: string; text: string };

export type ConsoleLevel = "error" | "warning" | "info" | "debug";

export const CONSOLE_LEVELS: readonly ConsoleLevel[] = [
	"error",
	"warning",
	"info",
	"debug",
];

export type DialogWatch = { opened: Promise<void>; dispose(): void };

export type Events = {
	drain(page: Page): ConsoleEntry[];
	totals(page: Page): { errors: number; warnings: number };
	console(page: Page): ConsoleEntry[];
	clearConsole(page: Page): void;
	requests(page: Page): Request[];
	/** The answer of the last main document, or nothing when it has none, did not answer yet, or another tab opened since. */
	document(page: Page): Response | undefined;
	/** True when a 403 document of this page opened a tab, until another document replaces it. With no page, true when any open page did. */
	refusedOpenedTab(page?: Page): boolean;
	/** True from the first main document of this browser that answered 429. */
	rateLimited(): boolean;
	clearRequests(page: Page): void;
	drainNotices(page: Page): string[];
	note(page: Page, text: string): void;
	/** Keeps a text for the next reply that can show it, on any tab. */
	announce(text: string): void;
	drainAnnouncements(): string[];
	modal(page: Page): string[];
	hasDialog(page: Page): boolean;
	hasChooser(page: Page): boolean;
	takeDialog(page: Page): Dialog | undefined;
	takeChooser(page: Page): FileChooser | undefined;
	/** Hides each file chooser that opens and each download that begins until the returned function is called; it puts back the chooser of now. */
	hideEvents(page: Page): () => void;
	watchDialog(page: Page): DialogWatch;
	purgeDownloads(): void;
	/** The count of downloads that began, to give to `dropDownloads` later. */
	downloadMark(): number;
	/** Deletes each download that began after the mark, in any tab. It returns the files that it could not delete. */
	dropDownloads(mark: number): string[];
	/** The saved downloads of a listed site that the last purge could not delete. */
	undeleted(): readonly string[];
	/** The saved downloads that no purge has condemned yet. */
	kept(): readonly string[];
	/** Resolves when each download that is being saved now is saved or has failed. */
	savesEnded(): Promise<void>;
};

type Tab = {
	pending: ConsoleEntry[];
	retained: ConsoleEntry[];
	requests: Request[];
	notices: string[];
	errors: number;
	warnings: number;
	document?: Response;
	refusedOpenedTab?: boolean;
	/** The request of a main document that answered, and if the page showed its address since. */
	arriving?: { request: Request; shown: boolean };
	dialog?: Dialog;
	chooser?: FileChooser;
	hidden: boolean;
	waiters: Set<() => void>;
};

const MAX_BUFFER = 1000;
const MODAL_TEXT_MAX = 200;

export function levelOf(type: string): ConsoleLevel {
	if (type === "error" || type === "assert") return "error";
	if (type === "warning") return "warning";
	if (type === "debug") return "debug";
	return "info";
}

export const meetsLevel = (
	entry: ConsoleEntry,
	minimum: ConsoleLevel,
): boolean =>
	CONSOLE_LEVELS.indexOf(levelOf(entry.type)) <=
	CONSOLE_LEVELS.indexOf(minimum);

function push<T>(items: T[], item: T): void {
	items.push(item);
	if (items.length > MAX_BUFFER) items.shift();
}

export function safeExtension(name: string): string {
	const extension = name.includes(".") ? (name.split(".").pop() ?? "") : "";
	return /^[A-Za-z0-9]{1,8}$/.test(extension) ? extension : "bin";
}

function firstLine(text: string): string {
	return (text.split("\n")[0] ?? "").slice(0, MODAL_TEXT_MAX);
}

type FileState = { identity: string; content: string };

function stateOf(file: string): FileState | undefined {
	const stats = statSync(file, { throwIfNoEntry: false });
	return stats && { identity: `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`, content: `${stats.size}:${stats.mtimeMs}` };
}

const namesHost = (url: string): boolean => {
	try {
		return new URL(phiPageAddress(url)).hostname !== "";
	} catch {
		return false;
	}
};

const withoutFragment = (url: string): string => url.split("#")[0] ?? "";

/** A navigation that can become a download: its last address, the tab that asked, and what the tab showed then with each redirect since. */
type Start = { url: string; page: WeakRef<Page> | undefined; sources: readonly string[]; ended: boolean };

function pageOf(request: Request): Page | undefined {
	try {
		return request.frame().page();
	} catch {
		return undefined;
	}
}

/** `condemned` stays true once a check saw the address on the list, also when the address leaves the list later. A `quiet` download gives no notice. */
type Tracked = { at: number; sources: string[]; page: WeakRef<Page>; condemned: boolean; quiet: boolean };

type Incoming = Tracked & { staging?: string; cancel(): Promise<void> };

type SavedDownload = Tracked & { file: string; state: FileState; copy: string | undefined };

const undeletedNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites could not be deleted: ${file}. pw tries again; ask the person to delete it]`;

const changedNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites changed after it was saved, so pw did not delete it but took away all access to it: ${file}. Ask the person to look at it]`;

const readableNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites changed after it was saved, so pw did not delete it. Windows has no mode 000, so it is still readable and may hold the listed page: ${file}. Ask the person to look at it and delete it]`;

export const BLOCKED_DOWNLOAD_NOTICE = "- [Blocked: a download from a site in [pw] phi_sites was canceled]";

/** Playwright has no frame yet for the first document of a new tab, and throws. */
function isMainDocument(request: Request): boolean {
	if (!request.isNavigationRequest()) return false;
	try {
		return request.frame().parentFrame() === null;
	} catch {
		return true;
	}
}

/** Records what each page reports and saves its downloads, but no request to and no download from an address that `listed` names. While `listEmpty` is true it searches no text. */
export function attach(context: BrowserContext, outputDir: string, listed: (url: string) => boolean, listEmpty: () => boolean = () => false): Events {
	const tabs = new WeakMap<Page, Tab>();
	let rateLimited = false;
	let saved: SavedDownload[] = [];
	let begun = 0;
	let undeleted: SavedDownload[] = [];
	const saving = new Set<Promise<void>>();
	const incoming = new Set<Incoming>();
	const announced = new Set<string>();

	let starts: Start[] = [];
	const startOf = new WeakMap<Request, Start>();

	const noteStart = (request: Request): void => {
		if (!request.isNavigationRequest() || !namesHost(request.url())) return;
		const from = request.redirectedFrom();
		const before = from ? startOf.get(from) : undefined;
		const page = pageOf(request);
		const start: Start = {
			url: request.url(),
			page: before?.page ?? (page && new WeakRef(page)),
			sources: [request.url(), ...(before?.sources ?? (page ? shownAddresses(page) : []))],
			ended: false,
		};
		startOf.set(request, start);
		starts.push(start);
	};

	/** Keeps a start that ended for a while, because its download can begin after that. One that still waits is never dropped. */
	const endStart = (request: Request): void => {
		const start = startOf.get(request);
		if (!start) return;
		start.ended = true;
		const ended = starts.filter((other) => other.ended);
		if (ended.length > MAX_BUFFER) starts = starts.filter((other) => other !== ended[0]);
	};

	/** The addresses that a download counts as: its own, and the pages of the tab when it asked for the file, or now when no request tells that. */
	const sourcesOf = (url: string, page: Page): string[] => {
		const at = namesHost(url) ? starts.findLastIndex((start) => start.url === url && (start.page === undefined || start.page.deref() === page)) : -1;
		const [start] = at < 0 ? [] : starts.splice(at, 1);
		return [url, ...(start?.sources ?? []), ...(start?.page ? [] : shownAddresses(page))];
	};

	const tabFor = (page: Page): Tab => {
		let tab = tabs.get(page);
		if (!tab) {
			tab = {
				pending: [],
				retained: [],
				requests: [],
				notices: [],
				errors: 0,
				warnings: 0,
				hidden: false,
				waiters: new Set(),
			};
			tabs.set(page, tab);
		}
		return tab;
	};

	const names = (text: string): boolean => !listEmpty() && namesListed(text, listed);
	const shown = (text: string): string => (listEmpty() ? text : redactListed(text, listed));
	const redacted = ({ type, text }: ConsoleEntry): ConsoleEntry => ({ type, text: shown(text) });

	const hides = (page: Page): boolean => !listEmpty() && showsHidden(page, listed);

	const record = (page: Page, reported: ConsoleEntry, source: string): void => {
		if (hides(page) || names(source) || (!listEmpty() && isHiddenBrowserPage(source))) return;
		const entry = redacted(reported);
		const tab = tabFor(page);
		push(tab.pending, entry);
		push(tab.retained, entry);
		const kind = levelOf(entry.type);
		if (kind === "error") tab.errors++;
		if (kind === "warning") tab.warnings++;
	};

	const discard = ({ file, state, page, quiet, copy }: SavedDownload): boolean => {
		const pages = context.pages();
		const shown = pages.find((open) => open === page.deref()) ?? pages[0];
		const tab = shown ? tabFor(shown) : { notices: [] };
		tab.notices = tab.notices.filter((notice) => !notice.includes(file) && (copy === undefined || !notice.includes(copy)));
		let copyGone = true;
		try {
			if (copy !== undefined) rmSync(copy, { force: true });
		} catch {
			copyGone = false;
			push(tab.notices, undeletedNotice(copy as string));
		}
		try {
			const now = stateOf(file);
			const same = now?.identity === state.identity;
			if (same && now.content !== state.content) {
				const locked = process.platform !== "win32";
				if (locked) chmodSync(file, 0);
				push(tab.notices, locked ? changedNotice(file) : readableNotice(file));
				return false;
			}
			if (same) rmSync(file, { force: true });
			if (!quiet && copyGone) push(tab.notices, BLOCKED_DOWNLOAD_NOTICE);
			return copyGone;
		} catch {
			push(tab.notices, undeletedNotice(file));
			return false;
		}
	};

	const pathsOf = (downloads: readonly SavedDownload[]): string[] =>
		downloads.flatMap(({ file, copy }) => {
			if (copy === undefined || !existsSync(copy)) return [file];
			return existsSync(file) ? [file, copy] : [copy];
		});

	const condemn = (download: Tracked): boolean => (download.condemned ||= download.sources.some(listed));

	const purgeDownloads = (): void => {
		for (const download of incoming) {
			if (!condemn(download)) continue;
			void download.cancel().catch(() => undefined);
			if (download.staging !== undefined) discardStaged(download.staging);
		}
		undeleted = saved.filter(condemn).filter((download) => !discard(download));
		saved = saved.filter((download) => !download.condemned || undeleted.includes(download));
	};

	const saveDownload = async (
		page: Page,
		download: Download,
	): Promise<void> => {
		const name = shown(download.suggestedFilename());
		const { hidden } = tabFor(page);
		const blank = !namesHost(page.url());
		begun += 1;
		const entry: Incoming = { at: begun, sources: sourcesOf(download.url(), page), page: new WeakRef(page), condemned: hidden, quiet: hidden, cancel: () => download.cancel() };
		const copyPath = (): Promise<string | undefined> =>
			Promise.resolve()
				.then(() => download.path())
				.catch(() => undefined);
		const dropCopy = async (): Promise<void> => {
			const copy = await copyPath();
			await Promise.resolve()
				.then(() => download.delete())
				.catch(() => undefined);
			const state = copy === undefined ? undefined : stateOf(copy);
			if (copy === undefined || !state) return;
			const left: SavedDownload = { file: copy, at: entry.at, state, sources: entry.sources, page: entry.page, condemned: entry.condemned, quiet: true, copy: undefined };
			saved.push(left);
			if (left.condemned && !discard(left)) undeleted.push(left);
		};
		const note = (text: string): void => {
			if (!entry.quiet) push(tabFor(page).notices, text);
		};
		if (condemn(entry)) {
			await download.cancel().catch(() => undefined);
			note(BLOCKED_DOWNLOAD_NOTICE);
			await dropCopy();
			return;
		}
		incoming.add(entry);
		let staging: string | undefined;
		let kept = false;
		try {
			const file = resolveOutput(
				outputDir,
				timestampedName("download", safeExtension(download.suggestedFilename())),
			);
			staging = entry.staging = stagingPathFor(file);
			await download.saveAs(staging);
			if (blank) entry.sources.push(...(await openerAddresses(page)));
			const copy = await copyPath();
			const state = stateOf(staging);
			if (!condemn(entry)) {
				if (!state) throw new Error("the browser saved no file");
				publishStaged(staging, file);
				staging = undefined;
				saved.push({ file, at: entry.at, state, sources: entry.sources, page: entry.page, condemned: false, quiet: entry.quiet, copy });
				kept = true;
				note(`- Downloaded ${name} to ${file}`);
			}
		} catch (error) {
			if (!condemn(entry)) note(`- Download of ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
		}
		incoming.delete(entry);
		if (staging !== undefined) discardStaged(staging);
		if (entry.condemned) note(BLOCKED_DOWNLOAD_NOTICE);
		if (!kept) await dropCopy();
	};

	const track = (page: Page): void => {
		const tab = tabFor(page);
		page.on("console", (message: ConsoleMessage) =>
			record(page, { type: message.type(), text: message.text() }, message.location().url),
		);
		page.on("pageerror", (error: Error) =>
			record(page, { type: "error", text: error.message }, error.stack ?? ""),
		);
		page.on("request", (request) => {
			if (request.serviceWorker()) return;
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
				tab.requests = [];
				tab.document = undefined;
				tab.arriving = undefined;
			}
			if (hides(page) || names(request.url())) return;
			push(tab.requests, request);
		});
		page.on("response", (response) => {
			const request = response.request();
			if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
			tab.document = response;
			tab.arriving = { request, shown: false };
		});
		page.on("requestfailed", (request) => {
			if (request === tab.arriving?.request) tab.arriving = undefined;
		});
		page.on("requestfinished", (request) => {
			if (request === tab.arriving?.request && tab.arriving.shown) tab.refusedOpenedTab = false;
		});
		page.on("framenavigated", (frame) => {
			if (frame !== page.mainFrame()) return;
			tab.errors = 0;
			tab.warnings = 0;
			tab.retained = [];
			if (/^https?:/.test(frame.url())) {
				if (tab.arriving && withoutFragment(tab.arriving.request.url()) === withoutFragment(frame.url())) tab.arriving.shown = true;
				return;
			}
			tab.document = undefined;
			tab.arriving = undefined;
			tab.refusedOpenedTab = false;
		});
		page.on("dialog", (dialog) => {
			tab.dialog = dialog;
			for (const wake of tab.waiters) wake();
		});
		page.on("filechooser", (chooser) => {
			tab.chooser = chooser;
		});
		page.on("download", (download) => {
			const save = saveDownload(page, download).finally(() => saving.delete(save));
			saving.add(save);
		});
	};

	for (const page of context.pages()) track(page);
	context.on("page", (page) => {
		for (const open of context.pages()) {
			const tab = tabFor(open);
			if (tab.document?.status() === 403) {
				tab.refusedOpenedTab = true;
				tab.arriving = undefined;
			}
			tab.document = undefined;
		}
		track(page);
	});
	context.on("response", (response) => {
		if (response.status() === 429 && isMainDocument(response.request())) rateLimited = true;
	});
	context.on("request", noteStart);
	context.on("requestfinished", endStart);
	context.on("requestfailed", endStart);

	return {
		drain(page) {
			const tab = tabFor(page);
			const entries = tab.pending;
			tab.pending = [];
			return entries.map(redacted);
		},
		totals(page) {
			const { errors, warnings } = tabFor(page);
			return { errors, warnings };
		},
		console: (page) => tabFor(page).retained.map(redacted),
		clearConsole(page) {
			const tab = tabFor(page);
			tab.retained = [];
			tab.pending = [];
			tab.errors = 0;
			tab.warnings = 0;
		},
		requests: (page) => tabFor(page).requests.filter((request) => !names(request.url())),
		document: (page) => tabFor(page).document,
		refusedOpenedTab: (page) => (page ? [page] : context.pages()).some((open) => tabFor(open).refusedOpenedTab === true),
		rateLimited: () => rateLimited,
		clearRequests(page) {
			tabFor(page).requests = [];
		},
		drainNotices(page) {
			const tab = tabFor(page);
			return tab.notices.splice(0);
		},
		note(page, text) {
			push(tabFor(page).notices, text);
		},
		announce: (text) => void announced.add(text),
		drainAnnouncements() {
			const texts = [...announced];
			announced.clear();
			return texts;
		},
		modal(page) {
			const { dialog, chooser } = tabFor(page);
			const lines: string[] = [];
			if (dialog) {
				lines.push(
					`- ["${dialog.type()}" dialog with message "${firstLine(shown(dialog.message()))}"]: ` +
						'can be handled by the "dialog-accept" or "dialog-dismiss" command',
				);
			}
			if (chooser)
				lines.push('- [File chooser]: can be handled by the "upload" command');
			return lines;
		},
		hasDialog: (page) => tabFor(page).dialog !== undefined,
		hasChooser: (page) => tabFor(page).chooser !== undefined,
		takeDialog(page) {
			const tab = tabFor(page);
			const { dialog } = tab;
			tab.dialog = undefined;
			return dialog;
		},
		takeChooser(page) {
			const tab = tabFor(page);
			const { chooser } = tab;
			tab.chooser = undefined;
			return chooser;
		},
		purgeDownloads,
		undeleted: () => pathsOf(undeleted),
		kept: () => saved.filter(({ condemned }) => !condemned).map(({ file }) => file),
		savesEnded: async () => void (await Promise.all(saving)),
		hideEvents(page) {
			const tab = tabFor(page);
			const { chooser } = tab;
			tab.hidden = true;
			return () => {
				tab.chooser = chooser;
				tab.hidden = false;
			};
		},
		downloadMark: () => begun,
		dropDownloads(mark) {
			for (const download of incoming) if (download.at > mark) download.condemned = true;
			for (const download of saved) if (download.at > mark) Object.assign(download, { condemned: true, quiet: true });
			purgeDownloads();
			return pathsOf(undeleted.filter(({ at }) => at > mark));
		},
		watchDialog(page) {
			const tab = tabFor(page);
			let wake: () => void = () => undefined;
			const opened = new Promise<void>((resolve) => {
				wake = resolve;
				if (tab.dialog) resolve();
				else tab.waiters.add(resolve);
			});
			return { opened, dispose: () => void tab.waiters.delete(wake) };
		},
	};
}
