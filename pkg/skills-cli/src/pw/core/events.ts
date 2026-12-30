import { chmodSync, rmSync, statSync } from "node:fs";
import type {
	BrowserContext,
	ConsoleMessage,
	Dialog,
	Download,
	FileChooser,
	Page,
	Request,
} from "playwright-core";
import { noteSaved, restrictFile } from "./files";
import { namesListed, redactListed } from "./phi";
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
	/** The saved downloads of a listed site that the last purge could not delete. */
	undeleted(): readonly string[];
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

/** The state of a file after its save, "unknown" when it cannot be read, or undefined when there is no file. */
function savedState(file: string): SavedDownload["state"] | undefined {
	try {
		return stateOf(file);
	} catch {
		return "unknown";
	}
}

/** `condemned` stays true once a check saw the address on the list, also when the address leaves the list later. A `quiet` download gives no notice. */
type Tracked = { url: string; page: WeakRef<Page>; condemned: boolean; quiet: boolean };

type Incoming = Tracked & { file?: string; cancel(): Promise<void> };

type SavedDownload = Tracked & { file: string; state: FileState | "unknown" };

const undeletedNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites could not be deleted: ${file}. pw tries again; ask the person to delete it]`;

const changedNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites changed after it was saved, or could not be checked then, so pw did not delete it but took away all access to it: ${file}. Ask the person to look at it]`;

const readableNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites changed after it was saved, or could not be checked then, so pw did not delete it. Windows has no mode 000, so it is still readable and may hold the listed page: ${file}. Ask the person to look at it and delete it]`;

export const BLOCKED_DOWNLOAD_NOTICE = "- [Blocked: a download from a site in [pw] phi_sites was canceled]";

/** Records what each page reports and saves its downloads, but no request to and no download from an address that `listed` names. */
export function attach(context: BrowserContext, outputDir: string, listed: (url: string) => boolean): Events {
	const tabs = new WeakMap<Page, Tab>();
	let saved: SavedDownload[] = [];
	let undeleted: SavedDownload[] = [];
	const saving = new Set<Promise<void>>();
	const incoming = new Set<Incoming>();
	const announced = new Set<string>();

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

	const redacted = ({ type, text }: ConsoleEntry): ConsoleEntry => ({ type, text: redactListed(text, listed) });

	const showsListed = (page: Page): boolean => page.frames().some((frame) => listed(frame.url()));

	const record = (page: Page, reported: ConsoleEntry, source: string): void => {
		if (showsListed(page) || namesListed(source, listed)) return;
		const entry = redacted(reported);
		const tab = tabFor(page);
		push(tab.pending, entry);
		push(tab.retained, entry);
		const kind = levelOf(entry.type);
		if (kind === "error") tab.errors++;
		if (kind === "warning") tab.warnings++;
	};

	const discard = ({ file, state, page, quiet }: SavedDownload): boolean => {
		const pages = context.pages();
		const shown = pages.find((open) => open === page.deref()) ?? pages[0];
		const tab = shown ? tabFor(shown) : { notices: [] };
		tab.notices = tab.notices.filter((notice) => !notice.includes(file));
		try {
			const now = stateOf(file);
			const same = now !== undefined && (state === "unknown" || now.identity === state.identity);
			if (same && (state === "unknown" || now.content !== state.content)) {
				const locked = process.platform !== "win32";
				if (locked) chmodSync(file, 0);
				push(tab.notices, locked ? changedNotice(file) : readableNotice(file));
				return false;
			}
			if (same) rmSync(file, { force: true });
			if (!quiet) push(tab.notices, BLOCKED_DOWNLOAD_NOTICE);
			return true;
		} catch {
			push(tab.notices, undeletedNotice(file));
			return false;
		}
	};

	const condemn = (download: Tracked): boolean => (download.condemned ||= listed(download.url));

	/** The part of a file that a save has written so far. */
	const partOf = ({ file, url, page, condemned, quiet }: Incoming): SavedDownload | undefined => {
		const state = file === undefined ? undefined : savedState(file);
		return file === undefined || state === undefined ? undefined : { file, state, url, page, condemned, quiet };
	};

	const purgeDownloads = (): void => {
		undeleted = [];
		for (const download of incoming) {
			if (!condemn(download)) continue;
			void download.cancel().catch(() => undefined);
			const part = partOf(download);
			if (part === undefined) continue;
			if (discard(part)) download.quiet = true;
			else undeleted.push(part);
		}
		undeleted.push(...saved.filter(condemn).filter((download) => !discard(download)));
		saved = saved.filter((download) => !download.condemned || undeleted.includes(download));
	};

	const saveDownload = async (
		page: Page,
		download: Download,
	): Promise<void> => {
		const name = download.suggestedFilename();
		const entry: Incoming = { url: download.url(), page: new WeakRef(page), condemned: false, quiet: tabFor(page).hidden, cancel: () => download.cancel() };
		const note = (text: string): void => {
			if (!entry.quiet) push(tabFor(page).notices, text);
		};
		if (condemn(entry)) {
			await download.cancel().catch(() => undefined);
			note(BLOCKED_DOWNLOAD_NOTICE);
			return;
		}
		incoming.add(entry);
		let failure: unknown;
		try {
			const file = resolveOutput(
				outputDir,
				timestampedName("download", safeExtension(name)),
			);
			entry.file = file;
			await download.saveAs(file);
			noteSaved(file);
			restrictFile(file);
		} catch (error) {
			failure = error;
		}
		incoming.delete(entry);
		const listedNow = condemn(entry);
		const kept = partOf(entry);
		if (kept) saved.push(kept);
		if (listedNow) {
			if (kept) purgeDownloads();
			else note(BLOCKED_DOWNLOAD_NOTICE);
		} else if (failure === undefined) note(`- Downloaded ${name} to ${entry.file}`);
		else note(`- Download of ${name} failed: ${failure instanceof Error ? failure.message : String(failure)}`);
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
			if (request.isNavigationRequest() && request.frame() === page.mainFrame())
				tab.requests = [];
			if (showsListed(page) || namesListed(request.url(), listed)) return;
			push(tab.requests, request);
		});
		page.on("framenavigated", (frame) => {
			if (frame !== page.mainFrame()) return;
			tab.errors = 0;
			tab.warnings = 0;
			tab.retained = [];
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
	context.on("page", track);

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
		requests: (page) => tabFor(page).requests.filter((request) => !namesListed(request.url(), listed)),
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
					`- ["${dialog.type()}" dialog with message "${firstLine(dialog.message())}"]: ` +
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
		undeleted: () => undeleted.map(({ file }) => file),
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
