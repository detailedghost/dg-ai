import type { AgentTabView } from "@dg/pages/chat-messages";
import type { GroupColor } from "@/lib/config";
import { element } from "./dom";

export type GroupView = { color: GroupColor; tabs: AgentTabView[] };

export const GROUP_SWATCH: Readonly<Record<GroupColor, string>> = {
	grey: "gc-grey",
	blue: "gc-blue",
	red: "gc-red",
	yellow: "gc-yellow",
	green: "gc-green",
	pink: "gc-pink",
	purple: "gc-purple",
	cyan: "gc-cyan",
	orange: "gc-orange",
};

const HOSTLESS_PROTOCOLS: ReadonlySet<string> = new Set(["about:", "chrome:", "chrome-extension:"]);

function parseTabs(value: unknown): AgentTabView[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item) => {
		const tab = (item ?? {}) as Partial<AgentTabView>;
		return typeof tab.tabId === "number"
			? [
					{
						tabId: tab.tabId,
						title: typeof tab.title === "string" ? tab.title : "",
						url: typeof tab.url === "string" ? tab.url : "",
						selected: tab.selected === true,
						active: tab.active === true,
					},
				]
			: [];
	});
}

export function parseGroups(reply: unknown): Map<string, GroupView> | undefined {
	const list = (reply as { groups?: unknown } | undefined)?.groups;
	if (!Array.isArray(list)) return undefined;
	const groups = new Map<string, GroupView>();
	for (const item of list) {
		const fields = (item ?? {}) as Record<string, unknown>;
		if (typeof fields.sessionId !== "string") continue;
		groups.set(fields.sessionId, {
			color:
				typeof fields.color === "string" && Object.hasOwn(GROUP_SWATCH, fields.color)
					? (fields.color as GroupColor)
					: "grey",
			tabs: parseTabs(fields.tabs),
		});
	}
	return groups;
}

export function hostOf(url: string): string {
	try {
		const parsed = new URL(url);
		return HOSTLESS_PROTOCOLS.has(parsed.protocol) ? "" : parsed.host;
	} catch {
		return "";
	}
}

export function renderTabItems(tabs: readonly AgentTabView[], doc: Document): HTMLLIElement[] {
	return tabs.map((tab) => {
		const row = element(doc, "li", tab.selected ? "it act" : "it");
		const title = tab.title || "New tab";
		const label = element(doc, "span", "t", title);
		label.setAttribute("title", title);
		row.append(label, element(doc, "span", "mono", hostOf(tab.url)));
		if (tab.selected) row.setAttribute("aria-current", "true");
		return row;
	});
}
