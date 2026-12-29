import { MSG, type PairingSession } from "@dg/pages/chat-messages";
import { browser } from "wxt/browser";
import { GROUP_SWATCH, type GroupView, parseGroups, renderTabItems } from "@/lib/features/agent-groups";
import { element } from "@/lib/features/dom";
import { agentLabel, parseSessions } from "@/lib/features/pairing-sessions";

const TICK_MS = 2000;
const NO_AGENTS = "No agent is driving a tab.";
const UNREACHABLE = "DeeGee is not responding. Reload this page.";

type Request = (message: { type: string; groupsOnly?: boolean }) => Promise<unknown>;

export type MountAgentsPanelOptions = { request?: Request };

export type AgentsPanelHandle = { ready: Promise<void>; destroy(): void };

export function mountAgentsPanel(
	container: HTMLElement,
	{ request = (message) => browser.runtime.sendMessage(message) }: MountAgentsPanelOptions = {},
): AgentsPanelHandle {
	const doc = container.ownerDocument;
	let destroyed = false;
	let version = 0;
	let groups = new Map<string, GroupView>();
	let sessions: PairingSession[] = [];
	const list = element(doc, "div", "at-list");
	const status = element(doc, "p", "note");
	status.setAttribute("role", "status");
	status.hidden = true;
	container.append(status, list);

	function groupRow(sessionId: string, group: GroupView): HTMLElement {
		const row = element(doc, "section", "panel at-group");
		const swatch = element(doc, "span", `swatch ${GROUP_SWATCH[group.color]}`);
		swatch.setAttribute("aria-hidden", "true");
		const count = group.tabs.length;
		const head = element(doc, "div", "row");
		head.append(
			swatch,
			element(doc, "b", "grow", agentLabel(sessions, sessionId)),
			element(doc, "span", "at-count", `${count} tab${count === 1 ? "" : "s"}`),
		);
		const tabs = element(doc, "ul", "at-tabs");
		tabs.append(...renderTabItems(group.tabs, doc));
		row.append(head, tabs);
		return row;
	}

	function show(): void {
		const rows = [...groups].filter(([, group]) => group.tabs.length > 0);
		list.replaceChildren(
			...(rows.length === 0 ? [element(doc, "p", "note", NO_AGENTS)] : rows.map(([id, group]) => groupRow(id, group))),
		);
	}

	async function read(): Promise<void> {
		const current = ++version;
		const [tabsReply, connection] = await Promise.all([
			request({ type: MSG.agentTabsRequest, groupsOnly: true }).catch(() => undefined),
			request({ type: MSG.connectionRequest }).catch(() => undefined),
		]);
		if (destroyed || current !== version) return;
		const next = parseGroups(tabsReply);
		status.hidden = next !== undefined;
		status.textContent = next === undefined ? UNREACHABLE : "";
		groups = next ?? groups;
		sessions = parseSessions(connection);
		show();
	}

	const timer = setInterval(() => {
		if (!doc.hidden) void read();
	}, TICK_MS);

	return {
		ready: read(),
		destroy() {
			destroyed = true;
			clearInterval(timer);
		},
	};
}
