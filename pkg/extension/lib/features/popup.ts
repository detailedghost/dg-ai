import { allowedPage, mailbox } from "@/lib/background/tab-guards";
import { videoRecordingSupported } from "@/lib/features/demo-recorder";
import {
	BLOCKED_TAB_ERROR,
	type KeptGroupView,
	MSG,
	PRIVATE_TAB_ERROR,
	type PairingRun,
	type PairingSession,
	type RecordDemoReply,
	type WebMcpGrantView,
} from "@dg/pages/chat-messages";
import { browser } from "wxt/browser";
import { GROUP_SWATCH, type GroupView, parseGroups } from "./agent-groups";
import {
	PHI_ALLOWANCE_ENDS,
	PHI_ALLOWANCE_LABELS,
	PHI_ALLOWANCE_MSG,
	PHI_LIST_NEEDED,
	type PhiAllowanceChoice,
	type PhiAllowanceView,
} from "@/lib/phi-allowance-messages";
import { DG_BROWSER_MSG } from "@/lib/dg-browser-messages";
import { brandMark } from "./brand";
import { button, element } from "./dom";
import { agentLabel, parseSessions } from "./pairing-sessions";
import { parseWebMcpGrants, webMcpGrantRow } from "./webmcp-grants";

const TICK_MS = 2000;
const PHI_NOT_SAVED = "The choice was not saved. Try again.";
const PHI_UNKNOWN = "The PHI state of this site could not be read. You can only choose Off now. Open the popup again to retry.";
const PHI_NO_LIST = `The dg daemon has not sent its PHI site list to this extension. You can only choose Off now. ${PHI_LIST_NEEDED}`;
const PHI_TAB_CHANGED = "The tab changed. Open the popup again.";
const BACKGROUND_UNREACHABLE =
	"DeeGee is not responding. Close and reopen this popup.";
const DAEMON_DOWN = "Daemon not running. Run dg agent start.";
const DAEMON_CHANGED = "The daemon changed";
const DAEMON_CHANGED_HELP =
	"A different daemon is running. Trust it to keep using this browser with it.";
const NO_TOUR = "Open a page with a DeeGee video tour first.";
const NO_ACTIVE_TAB = "No active tab found. Open a page and try again.";
const SESSION_ENDED = "This session no longer controls the browser.";
const ADD_TAB = "Add this tab";
const SELECT_TAB = "Select this tab";
const NO_SHORTCUT =
	"No keyboard shortcut is assigned to DeeGee. Assign one in your browser's extension shortcuts.";

const FEATURE_LABELS: Readonly<Record<string, string>> = {
	"pw-ext": "pw --ext",
	proto: "Prototype",
	inbox: "Inbox",
};

export const DG_BROWSER_USE = "dg's browser";

function parseDgSessions(reply: unknown): Map<string, string> {
	const sessions = (reply as { sessions?: unknown } | undefined)?.sessions;
	const held = new Map<string, string>();
	if (!Array.isArray(sessions)) return held;
	for (const item of sessions) {
		const { sessionId, agent } = (item ?? {}) as { sessionId?: unknown; agent?: unknown };
		if (typeof sessionId === "string" && typeof agent === "string") held.set(sessionId, agent);
	}
	return held;
}

const PILLS = {
	working: { label: "Working", variant: "busy" },
	connected: { label: "Connected", variant: "on" },
	idle: { label: "Idle", variant: "" },
	driving: { label: "Driving", variant: "on" },
	stopped: { label: "Stopped", variant: "" },
} as const;



type PopupRuntime = {
	onMessage: {
		addListener(listener: (message: unknown) => void): void;
		removeListener(listener: (message: unknown) => void): void;
	};
	openOptionsPage(): Promise<void>;
	sendMessage(message: unknown): Promise<unknown>;
};

export type PopupDeps = {
	runtime: PopupRuntime;
	findPort(): Promise<number | undefined>;
	now(): number;
	queryActiveTab?(): Promise<
		Array<{ id?: number; url?: string; incognito?: boolean }>
	>;
};

export type PopupHandle = { ready: Promise<void>; destroy(): void };

type CardView = {
	session: PairingSession;
	wrapper: HTMLElement;
	card: HTMLElement;
	name: HTMLElement;
	shortId: HTMLElement;
	swatch: HTMLElement;
	colorName: HTMLElement;
	pill: HTMLElement;
	menu: HTMLButtonElement;
	unpair: HTMLButtonElement;
	tree?: HTMLElement;
	error?: HTMLElement;
};

type PairedView = {
	section: HTMLElement;
	count: HTMLElement;
	list: HTMLElement;
	cards: Map<string, CardView>;
	banner?: HTMLElement;
};

type OpenMenu = { trigger: HTMLButtonElement; panel: HTMLElement };

type DriveView = {
	row: HTMLElement;
	body: HTMLElement;
	swatch: HTMLElement;
	name: HTMLElement;
	tabs: HTMLElement;
	pill: HTMLElement;
	stop: HTMLButtonElement;
	error?: HTMLElement;
};

function setText(node: HTMLElement, text: string): void {
	if (node.textContent !== text) node.textContent = text;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function accordionRow(
	doc: Document,
	summaryChildren: readonly HTMLElement[],
): { row: HTMLDetailsElement; body: HTMLElement } {
	const row = element(doc, "details", "drive");
	row.open = true;
	const summary = element(doc, "summary", "drive-head");
	summary.append(...summaryChildren);
	const body = element(doc, "div", "d-body");
	row.append(summary, body);
	return { row, body };
}

function parseKept(reply: unknown): KeptGroupView[] {
	const list = (reply as { parked?: unknown } | undefined)?.parked;
	if (!Array.isArray(list)) return [];
	return list.filter(
		(item): item is KeptGroupView =>
			typeof item?.groupKey === "string" &&
			typeof item.title === "string" &&
			typeof item.tabs === "number" &&
			typeof item.parkedAt === "number",
	);
}

function keptAge(parkedAt: number, now: number): string {
	const days = Math.floor((now - parkedAt) / DAY_MS);
	if (days < 1) return "today";
	return `${days} day${days === 1 ? "" : "s"} ago`;
}

function parseRecordReply(reply: unknown): RecordDemoReply | undefined {
	const fields = (reply ?? {}) as Record<string, unknown>;
	switch (fields.outcome) {
		case "started":
		case "no-tour":
			return { outcome: fields.outcome };
		case "refused":
			return typeof fields.reason === "string"
				? { outcome: "refused", reason: fields.reason }
				: undefined;
		case "capture-failed":
			return {
				outcome: "capture-failed",
				shortcut: typeof fields.shortcut === "string" ? fields.shortcut : null,
			};
		default:
			return undefined;
	}
}

function pillFor(session: PairingSession): (typeof PILLS)[keyof typeof PILLS] {
	if (session.runs.length > 0) return PILLS.working;
	return session.connected && session.presence === "cli"
		? PILLS.connected
		: PILLS.idle;
}

export function renderAgentItems(
	agent: PairingSession,
	{ doc = document, now = Date.now }: { doc?: Document; now?(): number } = {},
): HTMLLIElement[] {
	return agent.runs.map((run) => {
		const seconds = Math.max(0, Math.floor((now() - run.startedAt) / 1000));
		const label = Object.hasOwn(FEATURE_LABELS, run.feature)
			? FEATURE_LABELS[run.feature]
			: run.feature;
		const row = element(doc, "li", "it run");
		row.append(element(doc, "span", "t", `${label} · ${seconds}s`));
		return row;
	});
}

const GRANTS_UNAVAILABLE = "Could not read grants. Try again.";
const DG_REVOKE_NOTE = "Ends all access in dg's browser and every grant. Agents ask again.";
const NO_TOOL_GRANTS = "No tool grants.";
const GRANTS_LOADING = "Loading grants.";

export function mountPopup(root: HTMLElement, deps: PopupDeps): PopupHandle {
	const { runtime, findPort, now } = deps;
	const queryActiveTab =
		deps.queryActiveTab ??
		(() => browser.tabs.query({ active: true, currentWindow: true }));
	const doc = root.ownerDocument;
	let destroyed = false;
	let readVersion = 0;
	let openMenu: OpenMenu | undefined;
	let empty: { reachable: boolean } | undefined;
	let paired: PairedView | undefined;
	let changed: HTMLElement | undefined;
	let recordNote: HTMLElement | undefined;
	let groups = new Map<string, GroupView>();
	let sessions: PairingSession[] = [];
	let adopting = 0;
	let ticking = false;
	const driveViews = new Map<string, DriveView>();
	const stopped = new Set<string>();
	let webmcpGrants: WebMcpGrantView[] = [];
	let keptGroups: KeptGroupView[] = [];
	let endedSessions = new Set<string>();
	let dgAgents = new Map<string, string>();
	let dgError: string | undefined;
	let keptShown = "[]";
	const keptErrors = new Map<string, string>();
	let webmcpShown = "[]";
	let webmcpKnown: boolean | undefined;

	const sub = element(doc, "div", "sub");
	const title = element(doc, "div", "grow");
	title.append(brandMark(doc), sub);
	const menuHost = element(doc, "div", "menu-host");
	const header = element(doc, "div", "row head");
	const body = element(doc, "div", "body");
	const driving = element(doc, "section", "driving");
	driving.setAttribute("aria-label", "Agents driving tabs");
	const drivingList = element(doc, "div", "agents");
	driving.append(element(doc, "div", "cnt", "Agents driving tabs"), drivingList);
	const dgNote = element(doc, "p", "note");
	dgNote.setAttribute("role", "status");
	const dgFoot = element(doc, "div", "row");
	dgFoot.append(
		dgNote,
		button(doc, "btn btn-sm btn-danger", "Revoke all", () => void revokeWebMcp({ type: MSG.webmcpRevokeAll })),
	);
	const webmcp = element(doc, "section", "webmcp");
	webmcp.setAttribute("aria-label", "Grants");
	const webmcpList = element(doc, "div", "agents");
	const webmcpEmpty = element(doc, "p", "note", NO_TOOL_GRANTS);
	const webmcpError = element(doc, "p", "note err");
	webmcpError.setAttribute("role", "status");
	webmcpError.hidden = true;
	const webmcpHead = element(doc, "div", "row");
	const webmcpTitle = element(doc, "div", "cnt grow", "Grants");
	const webmcpBack = button(doc, "link", "‹ Back", () => closeGrants());
	const webmcpRevokeAll = button(doc, "btn btn-sm btn-danger", "Revoke all", () =>
		void revokeWebMcp({ type: MSG.webmcpRevokeAll }),
	);
	const webmcpRevokeNote = element(doc, "p", "note", "Agents ask again for every site and tool.");
	webmcpHead.append(webmcpBack, webmcpTitle);
	const webmcpFoot = element(doc, "div", "row");
	webmcpFoot.append(webmcpRevokeNote, webmcpRevokeAll);
	webmcp.append(webmcpHead, webmcpList, webmcpEmpty, webmcpFoot, webmcpError);
	let menuButton: HTMLButtonElement | undefined;
	const kept = element(doc, "section", "kept");
	kept.setAttribute("aria-label", "Kept tab groups");
	const keptList = element(doc, "div", "agents");
	kept.append(element(doc, "div", "cnt", "Kept tab groups"), keptList);

	function closeMenu(returnFocus: boolean): void {
		if (!openMenu) return;
		const { trigger, panel } = openMenu;
		openMenu = undefined;
		panel.remove();
		trigger.setAttribute("aria-expanded", "false");
		if (returnFocus) trigger.focus();
	}

	function menuItem(label: string, run: () => void): HTMLButtonElement {
		const item = button(doc, "btn btn-sm menu-item", label, () => {
			if (item.getAttribute("aria-disabled") === "true") return;
			closeMenu(true);
			run();
		});
		item.setAttribute("role", "menuitem");
		return item;
	}

	function menuTrigger(
		label: string,
		host: HTMLElement,
		items: () => HTMLButtonElement[],
	): HTMLButtonElement {
		const trigger = button(doc, "btn btn-sm menu-btn", "⋯", () => {
			if (openMenu?.trigger === trigger) {
				closeMenu(true);
				return;
			}
			closeMenu(false);
			const panel = element(doc, "div", "menu");
			panel.setAttribute("role", "menu");
			panel.append(...items());
			host.append(panel);
			trigger.setAttribute("aria-expanded", "true");
			openMenu = { trigger, panel };
			(panel.firstElementChild as HTMLElement | null)?.focus();
		});
		trigger.setAttribute("aria-label", label);
		trigger.setAttribute("aria-haspopup", "menu");
		trigger.setAttribute("aria-expanded", "false");
		return trigger;
	}

	function showRecordNote(text: string | undefined): void {
		if (text === undefined) {
			recordNote?.remove();
			recordNote = undefined;
			return;
		}
		if (!recordNote) {
			recordNote = element(doc, "p", "note");
			recordNote.setAttribute("role", "status");
			header.after(recordNote);
		}
		setText(recordNote, text);
	}

	async function recordDemo(): Promise<void> {
		showRecordNote(undefined);
		const [tab] = await queryActiveTab().catch(() => []);
		if (destroyed) return;
		if (tab?.id === undefined) {
			showRecordNote(NO_ACTIVE_TAB);
			return;
		}
		const reply = parseRecordReply(
			await runtime
				.sendMessage({ type: MSG.recordDemo, tabId: tab.id })
				.catch(() => undefined),
		);
		if (destroyed) return;
		switch (reply?.outcome) {
			case "started":
				doc.defaultView?.close();
				break;
			case "no-tour":
				showRecordNote(NO_TOUR);
				break;
			case "refused":
				showRecordNote(reply.reason);
				break;
			case "capture-failed":
				showRecordNote(
					reply.shortcut === null
						? NO_SHORTCUT
						: `Press ${reply.shortcut} on the page to start recording.`,
				);
				break;
			default:
				showRecordNote(BACKGROUND_UNREACHABLE);
		}
	}

	function openGrants(): void {
		root.classList.add("grants-open");
		if (webmcp.parentElement !== root) root.append(webmcp);
		showWebMcp();
		webmcpBack.focus();
	}

	function closeGrants(): void {
		root.classList.remove("grants-open");
		webmcp.remove();
		menuButton?.focus();
	}

	menuButton = menuTrigger("Menu", menuHost, () => [
		menuItem(webmcpKnown ? `Grants (${webmcpGrants.length})` : "Grants", openGrants),
		menuItem("Settings", () => void runtime.openOptionsPage()),
		...(videoRecordingSupported() ? [menuItem("Record demo", () => {
					closeGrants();
					void recordDemo();
				})] : []),
	]);
	menuHost.append(menuButton);
	header.append(title, menuHost);
	root.replaceChildren(header, body);

	function showCardError(view: CardView, text: string | undefined): void {
		if (text === undefined) {
			view.error?.remove();
			view.error = undefined;
			return;
		}
		if (!view.error) {
			view.error = element(doc, "p", "note err");
			view.error.setAttribute("role", "status");
			view.card.append(view.error);
		}
		setText(view.error, text);
	}

	const phiBox = element(doc, "section", "phi");
	phiBox.setAttribute("aria-label", "PHI allowance");
	let phiShown = "";
	let phiDrawn: { tabId: number; origin: string | undefined } | undefined;
	let phiStale = false;
	let phiFailed: string | undefined;
	let phiTurn = 0;
	let phiChoosing: number | undefined;

	function parsePhi(reply: unknown): PhiAllowanceView | undefined {
		const view = (reply as { view?: Partial<PhiAllowanceView> } | undefined)?.view;
		if (!view) return undefined;
		if (typeof view.origin !== "string") return { origin: undefined, phi: false, level: undefined };
		const level = view.level === "capture" || view.level === "all" ? view.level : undefined;
		return { origin: view.origin, phi: view.phi === true, level, ...(view.unknown === true || view.unknown === "no-list" ? { unknown: view.unknown } : {}) };
	}

	function showPhi(tabId: number, view: PhiAllowanceView | undefined, reason?: string): void {
		if (phiDrawn && !phiStale && (tabId !== phiDrawn.tabId || (view && view.origin !== phiDrawn.origin))) {
			phiStale = true;
			phiShown = "";
		}
		if (phiStale) {
			if (phiShown) return;
			phiShown = "stale";
			const note = element(doc, "p", "note", PHI_TAB_CHANGED);
			note.setAttribute("role", "status");
			phiBox.replaceChildren(
				element(doc, "div", "cnt", "PHI allowance"),
				note,
				...(reason === undefined ? [] : [element(doc, "p", "note", reason)]),
			);
			if (phiBox.parentElement !== root) header.after(phiBox);
			return;
		}
		const key = JSON.stringify([tabId, view, reason]);
		if (key === phiShown) return;
		phiShown = key;
		const why = [reason, view?.unknown === "no-list" ? (reason === undefined ? PHI_NO_LIST : undefined) : view?.unknown ? PHI_UNKNOWN : undefined].flatMap((text) => (text === undefined ? [] : [element(doc, "p", "note", text)]));
		why[0]?.setAttribute("role", "status");
		if (!view || !(view.phi || view.level)) {
			if (why.length === 0) {
				phiBox.remove();
				return;
			}
			phiBox.replaceChildren(element(doc, "div", "cnt", "PHI allowance"), ...why);
			if (phiBox.parentElement !== root) header.after(phiBox);
			return;
		}
		phiDrawn = { tabId, origin: view.origin };
		const heading = element(doc, "div", "cnt", view.level ? "PHI is okay here" : view.unknown ? "PHI state not known" : "PHI site");
		const site = element(doc, "div", "sub", view.origin);
		const choices = (view.unknown ? (["off"] as const) : (["off", "capture", "all"] as const)).map((choice) => {
			const label = element(doc, "label", "row");
			const input = doc.createElement("input");
			input.type = "radio";
			input.name = "phi-allowance";
			input.checked = !view.unknown && (view.level ?? "off") === choice;
			input.addEventListener("change", () => void choosePhi(tabId, choice, view.origin));
			label.append(input, element(doc, "span", "", PHI_ALLOWANCE_LABELS[choice]));
			return label;
		});
		phiBox.replaceChildren(heading, site, ...choices, ...why, element(doc, "p", "note", PHI_ALLOWANCE_ENDS));
		if (phiBox.parentElement !== root) header.after(phiBox);
	}

	/** The answer to a choice shows the state itself, so a read does not draw while one is open or after a newer read or choice. */
	async function readPhi(): Promise<void> {
		if (phiChoosing !== undefined) return;
		const turn = ++phiTurn;
		const [tab] = await queryActiveTab().catch(() => []);
		if (destroyed || tab?.id === undefined) return;
		const reply = await runtime.sendMessage({ type: PHI_ALLOWANCE_MSG.get, tabId: tab.id }).catch(() => undefined);
		if (!destroyed && turn === phiTurn) showPhi(tab.id, parsePhi(reply), phiFailed);
	}

	async function choosePhi(tabId: number, choice: PhiAllowanceChoice, origin: string | undefined): Promise<void> {
		const turn = (phiChoosing = ++phiTurn);
		const reply = (await runtime.sendMessage({ type: PHI_ALLOWANCE_MSG.set, tabId, choice, origin }).catch(() => undefined)) as
			| { ok?: unknown; reason?: unknown }
			| undefined;
		if (destroyed || turn !== phiChoosing) return;
		phiChoosing = undefined;
		phiShown = "";
		const view = parsePhi(reply);
		const reason = typeof reply?.reason === "string" ? reply.reason : undefined;
		phiFailed = reply?.ok === true || reason ? undefined : PHI_NOT_SAVED;
		if (view || reason) showPhi(tabId, view, reason);
		else void readPhi();
	}

	async function readAgents(): Promise<void> {
		void readPhi();
		const version = ++readVersion;
		const [reply, tabsReply, grantsReply, dgReply] = await Promise.all([
			runtime.sendMessage({ type: MSG.connectionRequest }).catch(() => undefined),
			runtime.sendMessage({ type: MSG.agentTabsRequest }).catch(() => undefined),
			runtime.sendMessage({ type: MSG.webmcpGrantsRequest }).catch(() => undefined),
			runtime.sendMessage({ type: DG_BROWSER_MSG.use }).catch(() => undefined),
		]);
		if (destroyed || version !== readVersion) return;
		dgAgents = parseDgSessions(dgReply);
		groups = parseGroups(tabsReply) ?? groups;
		keptGroups = parseKept(tabsReply);
		const ended = (tabsReply as { ended?: unknown } | undefined)?.ended;
		endedSessions = new Set(Array.isArray(ended) ? ended.filter((id): id is string => typeof id === "string") : []);
		webmcpGrants = parseWebMcpGrants(grantsReply);
		webmcpKnown = Array.isArray((grantsReply as { grants?: unknown } | undefined)?.grants);
		if ((reply as { daemonChanged?: unknown } | undefined)?.daemonChanged === true) {
			showDriving();
			const shown = (reply as { daemonId?: unknown }).daemonId;
			showDaemonChanged(typeof shown === "string" ? shown : undefined);
			return;
		}
		sessions = parseSessions(reply);
		showDriving();
		const daemonReachable =
			sessions.some((session) => session.connected) ||
			(await findPort()) !== undefined;
		if (destroyed || version !== readVersion) return;
		if (sessions.length === 0) showEmpty(daemonReachable);
		else showPaired(sessions, !daemonReachable);
	}

	function driveLabel(sessionId: string): string {
		const agent = dgAgents.get(sessionId);
		return agent !== undefined && !sessions.some((session) => session.sessionId === sessionId) ? `${agent} (${sessionId.slice(0, 8)})` : agentLabel(sessions, sessionId);
	}

	function showDriveError(view: DriveView, text: string | undefined): void {
		if (text === undefined) {
			view.error?.remove();
			view.error = undefined;
			return;
		}
		if (!view.error) {
			view.error = element(doc, "p", "note err");
			view.error.setAttribute("role", "status");
			view.body.append(view.error);
		}
		setText(view.error, text);
	}

	async function stopSession(sessionId: string, view: DriveView): Promise<void> {
		view.stop.disabled = true;
		showDriveError(view, undefined);
		const reply = (await runtime
			.sendMessage({ type: MSG.pwExtStop, sessionId })
			.catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
		if (destroyed) return;
		view.stop.disabled = false;
		const error = replyError(reply);
		if (error === undefined) stopped.add(sessionId);
		showDriveError(view, error);
		await readAgents();
	}

	function createDriveView(sessionId: string): DriveView {
		const swatch = element(doc, "span", "swatch");
		swatch.setAttribute("aria-hidden", "true");
		const name = element(doc, "b", "grow");
		const tabs = element(doc, "span", "mono tabs");
		const pill = element(doc, "span", "pill on", PILLS.driving.label);
		pill.setAttribute("role", "status");
		const { row, body } = accordionRow(doc, [swatch, name, tabs, pill]);
		const view: DriveView = {
			row,
			body,
			swatch,
			name,
			tabs,
			pill,
			stop: button(doc, "btn btn-sm btn-danger", "Stop", () => {
				void stopSession(sessionId, view);
			}),
		};
		body.append(view.stop);
		return view;
	}

	function updateDriveView(view: DriveView, sessionId: string, count: number): void {
		const label = driveLabel(sessionId);
		setText(view.name, label);
		view.stop.setAttribute("aria-label", `Stop ${label}`);
		const color = groups.get(sessionId)?.color;
		if (color !== undefined) view.swatch.className = `swatch ${GROUP_SWATCH[color]}`;
		const isStopped = count === 0;
		setText(view.tabs, isStopped ? "" : count < 0 ? DG_BROWSER_USE : `${count} tab${count === 1 ? "" : "s"}`);
		view.tabs.hidden = isStopped;
		const { label: status, variant } = isStopped ? PILLS.stopped : PILLS.driving;
		view.pill.className = `pill ${variant}`.trim();
		setText(view.pill, status);
		if (isStopped) view.stop.remove();
		else if (!view.stop.isConnected) view.body.prepend(view.stop);
	}

	function showDriving(): void {
		const counts = new Map<string, number>();
		for (const [sessionId, group] of groups) {
			if (group.tabs.length === 0) continue;
			counts.set(sessionId, group.tabs.length);
			stopped.delete(sessionId);
		}
		for (const sessionId of dgAgents.keys()) if (!counts.has(sessionId)) counts.set(sessionId, -1);
		for (const sessionId of stopped) counts.set(sessionId, 0);
		for (const [sessionId, view] of driveViews) {
			if (counts.has(sessionId)) continue;
			view.row.remove();
			driveViews.delete(sessionId);
		}
		[...counts].forEach(([sessionId, count], index) => {
			let view = driveViews.get(sessionId);
			if (!view) {
				view = createDriveView(sessionId);
				driveViews.set(sessionId, view);
			}
			updateDriveView(view, sessionId, count);
			if (drivingList.children[index] !== view.row)
				drivingList.insertBefore(view.row, drivingList.children[index] ?? null);
		});
		setText(dgNote, dgError ?? DG_REVOKE_NOTE);
		dgNote.classList.toggle("err", dgError !== undefined);
		if (dgAgents.size === 0) dgFoot.remove();
		else if (!dgFoot.isConnected || dgFoot.parentElement !== driving) driving.append(dgFoot);
		if (counts.size === 0) driving.remove();
		else if (!driving.isConnected) header.after(driving);
		showWebMcp();
		showKept();
	}

	async function closeKept(groupKey: string, close: HTMLButtonElement): Promise<void> {
		close.disabled = true;
		keptErrors.delete(groupKey);
		const reply = (await runtime
			.sendMessage({ type: MSG.agentGroupClose, groupKey })
			.catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
		if (destroyed) return;
		close.disabled = false;
		const error = replyError(reply);
		if (error !== undefined) keptErrors.set(groupKey, error);
		keptShown = "";
		await readAgents();
	}

	function keptRow(group: KeptGroupView): HTMLElement {
		const age = `${group.tabs} tab${group.tabs === 1 ? "" : "s"} · ${keptAge(group.parkedAt, now())}`;
		const { row, body } = accordionRow(doc, [
			element(doc, "b", "grow", group.title),
			element(doc, "span", "mono tabs", age),
		]);
		const close = button(doc, "btn btn-sm btn-danger", "Close group", () => void closeKept(group.groupKey, close));
		close.setAttribute("aria-label", `Close group ${group.title}`);
		body.append(close);
		const error = keptErrors.get(group.groupKey);
		if (error !== undefined) {
			const note = element(doc, "p", "note err", error);
			note.setAttribute("role", "status");
			body.append(note);
		}
		return row;
	}

	function showKept(): void {
		const shown = JSON.stringify([keptGroups, [...keptErrors]]);
		if (shown !== keptShown) {
			keptShown = shown;
			keptList.replaceChildren(...keptGroups.map(keptRow));
		}
		if (keptGroups.length === 0) kept.remove();
		else if (!kept.isConnected) (driving.isConnected ? driving : header).after(kept);
	}

	async function revokeWebMcp(message: { type: string; grant?: WebMcpGrantView }): Promise<void> {
		const reply = (await runtime.sendMessage(message).catch(() => undefined)) as
			| { ok?: unknown; error?: unknown }
			| undefined;
		if (destroyed) return;
		const error = replyError(reply);
		webmcpError.hidden = error === undefined;
		setText(webmcpError, error ?? "");
		dgError = error;
		await readAgents();
	}

	function webMcpRow(grant: WebMcpGrantView): HTMLElement {
		return webMcpGrantRow(doc, grant, {
			sessionLabel: driveLabel,
			onRevoke: (picked) => revokeWebMcp({ type: MSG.webmcpRevoke, grant: picked }),
		});
	}

	function showWebMcp(): void {
		const shown = JSON.stringify([webmcpGrants, sessions.map((session) => [session.sessionId, session.agentIdentity])]);
		if (shown !== webmcpShown) {
			webmcpShown = shown;
			webmcpList.replaceChildren(...webmcpGrants.map(webMcpRow));
		}
		const none = webmcpGrants.length === 0;
		setText(webmcpTitle, webmcpKnown ? `Grants (${webmcpGrants.length})` : "Grants");
		setText(webmcpEmpty, webmcpKnown === undefined ? GRANTS_LOADING : webmcpKnown ? NO_TOOL_GRANTS : GRANTS_UNAVAILABLE);
		webmcpEmpty.hidden = !none;
		webmcpFoot.hidden = webmcpKnown !== true;
	}

	async function unpair(view: CardView): Promise<void> {
		view.unpair.disabled = true;
		const reply = (await runtime
			.sendMessage({
				type: MSG.sessionDisconnect,
				sessionId: view.session.sessionId,
			})
			.catch(() => undefined)) as { ok?: unknown } | undefined;
		if (destroyed) return;
		showCardError(
			view,
			reply?.ok === true ? undefined : "Could not unpair this agent. Try again.",
		);
		view.unpair.disabled = false;
		await readAgents();
	}

	function replyError(
		reply: { ok?: unknown; error?: unknown } | undefined,
	): string | undefined {
		if (reply?.ok === true) return undefined;
		return typeof reply?.error === "string" ? reply.error : BACKGROUND_UNREACHABLE;
	}

	async function openChat(view: CardView): Promise<void> {
		const reply = (await runtime
			.sendMessage({ type: MSG.openChat, sessionId: view.session.sessionId })
			.catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
		if (destroyed) return;
		showCardError(view, replyError(reply));
	}

	async function adoptTab(view: CardView, tabId: number): Promise<void> {
		adopting += 1;
		const reply = (await runtime
			.sendMessage({
				type: MSG.agentTabAdopt,
				sessionId: view.session.sessionId,
				agentIdentity: view.session.agentIdentity,
				tabId,
			})
			.catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
		adopting -= 1;
		if (destroyed) return;
		showCardError(view, replyError(reply));
		await readAgents();
	}

	function adoptState(
		session: PairingSession,
		tab: { id?: number; url?: string; incognito?: boolean } | undefined,
	): { label: string; tabId?: number; reason?: string } {
		const tabId = tab?.id;
		if (endedSessions.has(session.sessionId)) return { label: ADD_TAB, reason: SESSION_ENDED };
		if (tabId === undefined) return { label: ADD_TAB, reason: NO_ACTIVE_TAB };
		if (tab?.incognito) return { label: ADD_TAB, reason: PRIVATE_TAB_ERROR };
		if (!allowedPage(tab?.url) || mailbox(tab?.url))
			return { label: ADD_TAB, reason: BLOCKED_TAB_ERROR };
		const holds = (sessionId: string) =>
			groups.get(sessionId)?.tabs.some((other) => other.tabId === tabId);
		if (holds(session.sessionId)) return { label: SELECT_TAB, tabId };
		const owner = sessions.find(
			(other) => other.sessionId !== session.sessionId && holds(other.sessionId),
		);
		return owner && owner.runs.length > 0
			? { label: ADD_TAB, reason: `${owner.agentIdentity} is using this tab` }
			: { label: ADD_TAB, tabId };
	}

	function adoptItem(view: CardView): HTMLButtonElement {
		let target: number | undefined;
		const item = menuItem(ADD_TAB, () => {
			if (target !== undefined) void adoptTab(view, target);
		});
		item.setAttribute("aria-disabled", "true");
		void queryActiveTab()
			.catch(() => [])
			.then(([tab]) => {
				if (destroyed) return;
				const { label, reason, tabId } = adoptState(view.session, tab);
				target = tabId;
				if (tabId === undefined) item.setAttribute("aria-disabled", "true");
				else item.removeAttribute("aria-disabled");
				item.replaceChildren(
					...(reason ? [label, " ", element(doc, "span", "why", reason)] : [label]),
				);
				if (reason) item.setAttribute("title", reason);
			});
		return item;
	}

	function createCard(session: PairingSession): CardView {
		const wrapper = element(doc, "div", "agent");
		const card = element(doc, "div", "ag");
		const name = element(doc, "b");
		const shortId = element(doc, "div", "mono");
		const swatch = element(doc, "span", "swatch");
		swatch.setAttribute("aria-hidden", "true");
		const colorName = element(doc, "span", "sr");
		const identity = element(doc, "div", "grow");
		identity.append(name, colorName, shortId);
		const pill = element(doc, "span", "pill");
		const menuAnchor = element(doc, "div", "menu-host");
		const row = element(doc, "div", "row");
		const view: CardView = {
			session,
			wrapper,
			card,
			name,
			shortId,
			swatch,
			colorName,
			pill,
			menu: menuTrigger(`Menu for ${session.agentIdentity}`, menuAnchor, () => [
				menuItem("Open chat", () => void openChat(view)),
				adoptItem(view),
			]),
			unpair: button(doc, "btn btn-sm btn-danger", "Unpair", () => {
				void unpair(view);
			}),
		};
		menuAnchor.append(view.menu);
		row.append(swatch, identity, pill, menuAnchor, view.unpair);
		card.append(row);
		wrapper.append(card);
		return view;
	}

	function updateCard(view: CardView, session: PairingSession): void {
		view.session = session;
		setText(view.name, session.agentIdentity);
		setText(view.shortId, session.sessionId.slice(0, 8));
		const { label, variant } = pillFor(session);
		view.pill.className = variant ? `pill ${variant}` : "pill";
		setText(view.pill, label);
		view.menu.setAttribute("aria-label", `Menu for ${session.agentIdentity}`);
		view.unpair.setAttribute("aria-label", `Unpair ${session.agentIdentity}`);
		const group = groups.get(session.sessionId);
		view.swatch.hidden = group === undefined;
		if (group) {
			view.swatch.className = `swatch ${GROUP_SWATCH[group.color]}`;
			setText(view.colorName, `, ${group.color} group`);
		} else {
			setText(view.colorName, "");
		}
		const rows = renderAgentItems(session, { doc, now });
		view.card.classList.toggle("nokids", rows.length === 0);
		if (rows.length === 0) {
			view.tree?.remove();
			view.tree = undefined;
			return;
		}
		if (!view.tree) {
			view.tree = element(doc, "ul", "tree");
			view.wrapper.append(view.tree);
		}
		view.tree.setAttribute("aria-label", `Items for ${session.agentIdentity}`);
		view.tree.replaceChildren(...rows);
	}

	function createPaired(): PairedView {
		const section = element(doc, "div", "paired");
		const count = element(doc, "div", "cnt");
		const list = element(doc, "div", "agents");
		section.append(count, list);
		const view: PairedView = {
			section,
			count,
			list,
			cards: new Map(),
		};
		return view;
	}

	function showBanner(view: PairedView, visible: boolean): void {
		if (!visible) {
			view.banner?.remove();
			view.banner = undefined;
			return;
		}
		if (view.banner) return;
		const banner = element(doc, "p", "note");
		banner.setAttribute("role", "status");
		banner.append(
			element(doc, "span", "", DAEMON_DOWN),
			doc.createTextNode(" "),
			button(doc, "link", "Retry", () => {
				void runtime
					.sendMessage({ type: MSG.connectionRetry })
					.catch(() => undefined)
					.then(() => readAgents());
			}),
		);
		view.count.after(banner);
		view.banner = banner;
	}

	function showPaired(sessions: PairingSession[], daemonDown: boolean): void {
		if (!paired) {
			changed = undefined;
			empty = undefined;
			paired = createPaired();
			body.replaceChildren(paired.section);
			setText(sub, "pairing");
		}
		const view = paired;
		setText(
			view.count,
			`${sessions.length} agent${sessions.length === 1 ? "" : "s"} connected to this browser`,
		);
		showBanner(view, daemonDown);
		const wanted = new Set(sessions.map((session) => session.sessionId));
		for (const [id, card] of view.cards) {
			if (wanted.has(id)) continue;
			if (openMenu && card.wrapper.contains(openMenu.panel)) closeMenu(false);
			card.wrapper.remove();
			view.cards.delete(id);
		}
		sessions.forEach((session, index) => {
			let card = view.cards.get(session.sessionId);
			if (!card) {
				card = createCard(session);
				view.cards.set(session.sessionId, card);
			}
			updateCard(card, session);
			if (view.list.children[index] !== card.wrapper) {
				view.list.insertBefore(card.wrapper, view.list.children[index] ?? null);
			}
		});
	}

	async function trustDaemon(error: HTMLElement, trust: HTMLButtonElement, daemonId: string | undefined): Promise<void> {
		trust.disabled = true;
		const reply = (await runtime
			.sendMessage({ type: MSG.trustDaemon, daemonId })
			.catch(() => undefined)) as { ok?: unknown; error?: unknown } | undefined;
		if (destroyed) return;
		setText(error, replyError(reply) ?? "");
		trust.disabled = false;
		await readAgents();
	}

	function showDaemonChanged(daemonId: string | undefined): void {
		if (changed) return;
		empty = undefined;
		if (paired) {
			if (openMenu && paired.section.contains(openMenu.panel)) closeMenu(false);
			paired = undefined;
		}
		const section = element(doc, "div", "changed");
		const error = element(doc, "p", "note err");
		error.setAttribute("role", "status");
		const trust = button(doc, "btn", "Trust this daemon", () => {
			void trustDaemon(error, trust, daemonId);
		});
		section.append(
			element(doc, "h2", "", DAEMON_CHANGED),
			element(doc, "p", "", DAEMON_CHANGED_HELP),
			trust,
			error,
		);
		changed = section;
		body.replaceChildren(section);
		setText(sub, "daemon changed");
	}

	function showEmpty(daemonReachable: boolean): void {
		changed = undefined;
		if (empty?.reachable === daemonReachable) return;
		if (paired) {
			if (openMenu && paired.section.contains(openMenu.panel)) closeMenu(false);
			paired = undefined;
		}
		const section = element(doc, "div", "empty");
		const note = element(doc, "p", "note");
		note.setAttribute("role", "status");
		if (daemonReachable) {
			note.append("Start an agent with ", element(doc, "code", "", "dg agent start"), ".");
		} else {
			note.textContent = DAEMON_DOWN;
		}
		section.append(note);
		empty = { reachable: daemonReachable };
		body.replaceChildren(section);
		setText(sub, daemonReachable ? "no agents" : "daemon down");
	}

	function tick(): void {
		if (destroyed || doc.hidden || adopting > 0 || ticking) return;
		ticking = true;
		void readAgents().finally(() => {
			ticking = false;
		});
	}

	function onRuntimeMessage(message: unknown): void {
		if ((message as { type?: unknown } | null)?.type === MSG.connection) {
			void readAgents();
		}
	}

	function onKeyDown(event: KeyboardEvent): void {
		if (event.key === "Escape") closeMenu(true);
	}

	function onPointerDown(event: Event): void {
		if (!openMenu) return;
		const target = event.target as Node | null;
		if (
			target &&
			(openMenu.panel.contains(target) || openMenu.trigger.contains(target))
		)
			return;
		closeMenu(false);
	}

	runtime.onMessage.addListener(onRuntimeMessage);
	doc.addEventListener("keydown", onKeyDown);
	doc.addEventListener("pointerdown", onPointerDown);
	const timer = setInterval(tick, TICK_MS);

	return {
		ready: readAgents(),
		destroy() {
			destroyed = true;
			clearInterval(timer);
			runtime.onMessage.removeListener(onRuntimeMessage);
			doc.removeEventListener("keydown", onKeyDown);
			doc.removeEventListener("pointerdown", onPointerDown);
		},
	};
}
