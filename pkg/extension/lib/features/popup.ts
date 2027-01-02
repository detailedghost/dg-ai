import { allowedPage, mailbox, siteOrigin } from "@/lib/background/tab-guards";
import { videoRecordingSupported } from "@/lib/features/demo-recorder";
import {
	ADOPT_TAB_CHANGED_ERROR,
	BLOCKED_TAB_ERROR,
	type KeptGroupView,
	MSG,
	PRIVATE_TAB_ERROR,
	type PairingSession,
	type RecordDemoReply,
	type WebMcpGrantView,
} from "@dg/pages/chat-messages";
import { browser } from "wxt/browser";
import { type GroupView, hostOf, parseGroups } from "./agent-groups";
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
import { accordionRow, type AdoptState, type AdoptTarget, type AgentRow, createAgentRow, type Drive, setChildren, setText } from "./popup-agent-row";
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
const UNPAIR_FAILED = "Could not unpair this agent. Try again.";
const NO_SHORTCUT =
	"No keyboard shortcut is assigned to DeeGee. Assign one in your browser's extension shortcuts.";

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

type PopupRuntime = {
	onMessage: {
		addListener(listener: (message: unknown) => void): void;
		removeListener(listener: (message: unknown) => void): void;
	};
	openOptionsPage(): Promise<void>;
	sendMessage(message: unknown): Promise<unknown>;
};

type ActiveTab = { id?: number; url?: string; incognito?: boolean };

type Reply = { ok?: unknown; error?: unknown } | undefined;

export type PopupDeps = {
	runtime: PopupRuntime;
	findPort(): Promise<number | undefined>;
	now(): number;
	queryActiveTab?(): Promise<ActiveTab[]>;
};

export type PopupHandle = { ready: Promise<void>; destroy(): void };

type OpenMenu = { trigger: HTMLButtonElement; panel: HTMLElement };

const DAY_MS = 24 * 60 * 60 * 1000;

function agentCount(count: number): string {
	return `${count} agent${count === 1 ? "" : "s"}`;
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
	let bodyShown: string | undefined;
	let activeTab: ActiveTab | undefined;
	let recordNote: HTMLElement | undefined;
	let groups = new Map<string, GroupView>();
	let sessions: PairingSession[] = [];
	let adopting = 0;
	let ticking = false;
	const rows = new Map<string, AgentRow>();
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
	const roster = element(doc, "section", "roster");
	const rosterList = element(doc, "div", "agents");
	roster.append(rosterList);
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
		const [reply, tabsReply, grantsReply, dgReply, tabs] = await Promise.all([
			runtime.sendMessage({ type: MSG.connectionRequest }).catch(() => undefined),
			runtime.sendMessage({ type: MSG.agentTabsRequest }).catch(() => undefined),
			runtime.sendMessage({ type: MSG.webmcpGrantsRequest }).catch(() => undefined),
			runtime.sendMessage({ type: DG_BROWSER_MSG.use }).catch(() => undefined),
			queryActiveTab().catch(() => []),
		]);
		if (destroyed || version !== readVersion) return;
		activeTab = tabs[0];
		dgAgents = parseDgSessions(dgReply);
		groups = parseGroups(tabsReply) ?? groups;
		keptGroups = parseKept(tabsReply);
		const ended = (tabsReply as { ended?: unknown } | undefined)?.ended;
		endedSessions = new Set(Array.isArray(ended) ? ended.filter((id): id is string => typeof id === "string") : []);
		webmcpGrants = parseWebMcpGrants(grantsReply);
		webmcpKnown = Array.isArray((grantsReply as { grants?: unknown } | undefined)?.grants);
		if ((reply as { daemonChanged?: unknown } | undefined)?.daemonChanged === true) {
			showAgents([]);
			const shown = (reply as { daemonId?: unknown }).daemonId;
			showDaemonChanged(typeof shown === "string" ? shown : undefined);
			return;
		}
		sessions = parseSessions(reply);
		showAgents(sessions);
		if (sessions.length > 0) setText(sub, tabLine());
		const daemonReachable =
			sessions.some((session) => session.connected) ||
			(await findPort()) !== undefined;
		if (destroyed || version !== readVersion) return;
		if (sessions.length === 0) showEmpty(daemonReachable);
		else showPaired(!daemonReachable);
	}

	function driveLabel(sessionId: string): string {
		const agent = dgAgents.get(sessionId);
		return agent !== undefined && !sessions.some((session) => session.sessionId === sessionId) ? `${agent} (${sessionId.slice(0, 8)})` : agentLabel(sessions, sessionId);
	}

	function rowLabel(sessionId: string): string {
		const identity = sessions.find((session) => session.sessionId === sessionId)?.agentIdentity;
		const shared = sessions.filter((session) => session.agentIdentity === identity).length > 1;
		return identity === undefined || shared ? driveLabel(sessionId) : identity;
	}

	async function stopSession(sessionId: string): Promise<void> {
		rows.get(sessionId)?.showError(undefined);
		const reply = (await runtime.sendMessage({ type: MSG.pwExtStop, sessionId }).catch(() => undefined)) as Reply;
		if (destroyed) return;
		const error = replyError(reply);
		if (error === undefined) stopped.add(sessionId);
		rows.get(sessionId)?.showError(error);
		await readAgents();
	}

	async function unpair(sessionId: string): Promise<void> {
		const reply = (await runtime.sendMessage({ type: MSG.sessionDisconnect, sessionId }).catch(() => undefined)) as Reply;
		if (destroyed) return;
		rows.get(sessionId)?.showError(reply?.ok === true ? undefined : UNPAIR_FAILED);
		await readAgents();
	}

	async function openChat(sessionId: string): Promise<void> {
		const reply = (await runtime.sendMessage({ type: MSG.openChat, sessionId }).catch(() => undefined)) as Reply;
		if (!destroyed) rows.get(sessionId)?.showError(replyError(reply));
	}

	async function adoptTab(sessionId: string, { tabId, origin }: AdoptTarget): Promise<void> {
		const agentIdentity = sessions.find((session) => session.sessionId === sessionId)?.agentIdentity;
		const drawn = activeTab;
		adopting += 1;
		const [tab] = await queryActiveTab().catch(() => []);
		if ([drawn, tab].some((seen) => seen?.id !== tabId || siteOrigin(seen.url) !== origin)) {
			adopting -= 1;
			if (destroyed) return;
			rows.get(sessionId)?.showError(ADOPT_TAB_CHANGED_ERROR);
			await readAgents();
			return;
		}
		const reply = (await runtime
			.sendMessage({ type: MSG.agentTabAdopt, sessionId, agentIdentity, tabId, origin })
			.catch(() => undefined)) as Reply;
		adopting -= 1;
		if (destroyed) return;
		rows.get(sessionId)?.showError(replyError(reply));
		await readAgents();
	}

	function holdsActiveTab(sessionId: string): boolean {
		return activeTab?.id !== undefined && groups.get(sessionId)?.tabs.some((tab) => tab.tabId === activeTab?.id) === true;
	}

	function adoptState(session: PairingSession): AdoptState {
		const tabId = activeTab?.id;
		if (endedSessions.has(session.sessionId)) return { label: ADD_TAB, reason: SESSION_ENDED };
		if (tabId === undefined) return { label: ADD_TAB, reason: NO_ACTIVE_TAB };
		if (activeTab?.incognito) return { label: ADD_TAB, reason: PRIVATE_TAB_ERROR };
		const url = activeTab?.url;
		if (!allowedPage(url) || mailbox(url)) return { label: ADD_TAB, reason: BLOCKED_TAB_ERROR };
		const target = { tabId, origin: new URL(url).origin };
		if (holdsActiveTab(session.sessionId)) return { label: SELECT_TAB, target };
		const owner = sessions.find((other) => holdsActiveTab(other.sessionId));
		return owner && owner.runs.length > 0
			? { label: ADD_TAB, reason: `${owner.agentIdentity} is using this tab` }
			: { label: ADD_TAB, target };
	}

	function readDrives(): Map<string, Drive> {
		const drives = new Map<string, Drive>();
		for (const [sessionId, group] of groups) {
			if (group.tabs.length === 0) continue;
			drives.set(sessionId, { kind: "tabs", count: group.tabs.length });
			stopped.delete(sessionId);
		}
		for (const sessionId of dgAgents.keys()) if (!drives.has(sessionId)) drives.set(sessionId, { kind: "dg-browser" });
		for (const sessionId of stopped) drives.set(sessionId, { kind: "stopped" });
		return drives;
	}

	function createRow(sessionId: string): AgentRow {
		const actions = {
			chat: () => openChat(sessionId),
			stop: () => stopSession(sessionId),
			unpair: () => unpair(sessionId),
			adopt: (target: AdoptTarget) => adoptTab(sessionId, target),
		};
		const row = createAgentRow(doc, sessionId, actions, now);
		rows.set(sessionId, row);
		return row;
	}

	function showAgents(paired: readonly PairingSession[]): void {
		const drives = readDrives();
		const bySession = new Map(paired.map((session) => [session.sessionId, session]));
		const rank = (sessionId: string) => (holdsActiveTab(sessionId) ? 0 : drives.has(sessionId) ? 1 : 2);
		const order = [...new Set([...bySession.keys(), ...drives.keys()])].sort((a, b) => rank(a) - rank(b));
		const focused = doc.activeElement as HTMLElement | null;
		for (const sessionId of rows.keys()) if (!order.includes(sessionId)) rows.delete(sessionId);
		const shown = order.map((sessionId) => {
			const view = rows.get(sessionId) ?? createRow(sessionId);
			const session = bySession.get(sessionId);
			view.update({
				label: rowLabel(sessionId),
				here: holdsActiveTab(sessionId),
				color: groups.get(sessionId)?.color,
				drive: drives.get(sessionId),
				session,
				adopt: session && adoptState(session),
			});
			return view.row;
		});
		setChildren(rosterList, shown);
		if (focused?.isConnected && doc.activeElement !== focused) focused.focus();
		setText(dgNote, dgError ?? DG_REVOKE_NOTE);
		dgNote.classList.toggle("err", dgError !== undefined);
		if (dgAgents.size === 0) dgFoot.remove();
		else if (dgFoot.parentElement !== roster) roster.append(dgFoot);
		roster.setAttribute("aria-label", paired.length === 0 ? "Agents driving tabs" : `${agentCount(paired.length)} connected to this browser`);
		if (order.length === 0) roster.remove();
		else if (roster.parentElement !== root) body.after(roster);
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
		row.open = true;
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
		else if (!kept.isConnected) (roster.parentElement === root ? roster : body).after(kept);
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

	function replyError(reply: Reply): string | undefined {
		if (reply?.ok === true) return undefined;
		return typeof reply?.error === "string" ? reply.error : BACKGROUND_UNREACHABLE;
	}

	function showBody(state: string, text: string, content: () => HTMLElement[]): void {
		setText(sub, text);
		if (bodyShown === state) return;
		bodyShown = state;
		body.replaceChildren(...content());
	}

	function daemonDownBanner(): HTMLElement {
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
		return banner;
	}

	function tabLine(): string {
		const site = hostOf(activeTab?.url ?? "");
		return site ? `${site} · this tab` : agentCount(sessions.length);
	}

	function showPaired(daemonDown: boolean): void {
		showBody(daemonDown ? "paired-down" : "paired", tabLine(), () => (daemonDown ? [daemonDownBanner()] : []));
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

	function daemonChangedNotice(daemonId: string | undefined): HTMLElement {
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
		return section;
	}

	function showDaemonChanged(daemonId: string | undefined): void {
		showBody("changed", "daemon changed", () => [daemonChangedNotice(daemonId)]);
	}

	function emptyNotice(daemonReachable: boolean): HTMLElement {
		const section = element(doc, "div", "empty");
		const note = element(doc, "p", "note");
		note.setAttribute("role", "status");
		if (daemonReachable) note.append("Start an agent with ", element(doc, "code", "", "dg agent start"), ".");
		else note.textContent = DAEMON_DOWN;
		section.append(note);
		return section;
	}

	function showEmpty(daemonReachable: boolean): void {
		showBody(daemonReachable ? "empty" : "empty-down", daemonReachable ? "no agents" : "daemon down", () => [
			emptyNotice(daemonReachable),
		]);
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
