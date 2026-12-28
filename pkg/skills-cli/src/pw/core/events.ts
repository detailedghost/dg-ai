import { rmSync, statSync } from "node:fs";
import type {
	BrowserContext,
	ConsoleMessage,
	Dialog,
	Download,
	FileChooser,
	Page,
	Request,
} from "playwright-core";
import { PHI_HIDDEN } from "@dg/common";
import { noteSaved, restrictFile } from "./files";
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
	modal(page: Page): string[];
	hasDialog(page: Page): boolean;
	hasChooser(page: Page): boolean;
	takeDialog(page: Page): Dialog | undefined;
	takeChooser(page: Page): FileChooser | undefined;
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

const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>`]+/gi;

function identityOf(file: string): string | undefined {
	const stats = statSync(file, { throwIfNoEntry: false });
	return stats && `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
}

type SavedDownload = { file: string; identity: string | undefined; url: string; page: WeakRef<Page> };

const undeletedNotice = (file: string): string =>
	`- [A saved download from a site in [pw] phi_sites could not be deleted: ${file}. pw tries again; ask the person to delete it]`;

export const BLOCKED_DOWNLOAD_NOTICE = "- [Blocked: a download from a site in [pw] phi_sites was canceled]";

const unescaped = (text: string): string => text.replace(/%([2-7][0-9a-f])/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)));

/** True when an address, or an address inside it such as a redirect target, is one that `listed` names. */
function namesListed(address: string, listed: (url: string) => boolean): boolean {
	if (listed(address)) return true;
	let plain = address;
	for (let depth = 0; depth < 3; depth++) plain = unescaped(plain);
	return plain.split("//").slice(1).some((rest) => rest !== "" && listed(`https://${rest}`));
}

/** Records what each page reports and saves its downloads, but no request to and no download from an address that `listed` names. */
export function attach(context: BrowserContext, outputDir: string, listed: (url: string) => boolean): Events {
	const tabs = new WeakMap<Page, Tab>();
	let saved: SavedDownload[] = [];
	let undeleted: SavedDownload[] = [];
	const saving = new Set<Promise<void>>();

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
				waiters: new Set(),
			};
			tabs.set(page, tab);
		}
		return tab;
	};

	const redacted = ({ type, text }: ConsoleEntry): ConsoleEntry => ({ type, text: text.replace(ADDRESS, (address) => (namesListed(address, listed) ? `(${PHI_HIDDEN})` : address)) });

	const record = (page: Page, reported: ConsoleEntry): void => {
		const entry = redacted(reported);
		const tab = tabFor(page);
		push(tab.pending, entry);
		push(tab.retained, entry);
		const kind = levelOf(entry.type);
		if (kind === "error") tab.errors++;
		if (kind === "warning") tab.warnings++;
	};

	const discard = ({ file, identity, page }: SavedDownload): boolean => {
		const pages = context.pages();
		const shown = pages.find((open) => open === page.deref()) ?? pages[0];
		const tab = shown ? tabFor(shown) : { notices: [] };
		tab.notices = tab.notices.filter((notice) => !notice.includes(file));
		try {
			if (identityOf(file) === identity) rmSync(file, { force: true });
			push(tab.notices, BLOCKED_DOWNLOAD_NOTICE);
			return true;
		} catch {
			push(tab.notices, undeletedNotice(file));
			return false;
		}
	};

	const purgeDownloads = (): void => {
		undeleted = saved.filter((download) => listed(download.url) && !discard(download));
		saved = saved.filter((download) => !listed(download.url) || undeleted.includes(download));
	};

	const saveDownload = async (
		page: Page,
		download: Download,
	): Promise<void> => {
		const tab = tabFor(page);
		const name = download.suggestedFilename();
		try {
			if (listed(download.url())) {
				await download.cancel().catch(() => undefined);
				push(tab.notices, BLOCKED_DOWNLOAD_NOTICE);
				return;
			}
			const file = resolveOutput(
				outputDir,
				timestampedName("download", safeExtension(name)),
			);
			await download.saveAs(file);
			saved.push({ file, identity: identityOf(file), url: download.url(), page: new WeakRef(page) });
			noteSaved(file);
			restrictFile(file);
			if (listed(download.url())) return purgeDownloads();
			push(tab.notices, `- Downloaded ${name} to ${file}`);
		} catch (error) {
			push(
				tab.notices,
				listed(download.url()) ? BLOCKED_DOWNLOAD_NOTICE : `- Download of ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	};

	const track = (page: Page): void => {
		const tab = tabFor(page);
		page.on("console", (message: ConsoleMessage) =>
			record(page, { type: message.type(), text: message.text() }),
		);
		page.on("pageerror", (error: Error) =>
			record(page, { type: "error", text: error.message }),
		);
		page.on("request", (request) => {
			if (request.serviceWorker() || listed(request.url())) return;
			if (request.isNavigationRequest() && request.frame() === page.mainFrame())
				tab.requests = [];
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
		requests: (page) => tabFor(page).requests.filter((request) => !listed(request.url())),
		clearRequests(page) {
			tabFor(page).requests = [];
		},
		drainNotices(page) {
			const tab = tabFor(page);
			const notices = tab.notices;
			tab.notices = [];
			return notices;
		},
		note(page, text) {
			push(tabFor(page).notices, text);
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
