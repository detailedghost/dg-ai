import type { PairingSession } from "@dg/pages/chat-messages";
import type { GroupColor } from "@/lib/config";
import { GROUP_SWATCH } from "./agent-groups";
import { svg } from "./brand";
import { button, element } from "./dom";

export type Drive =
	| { readonly kind: "tabs"; readonly count: number }
	| { readonly kind: "dg-browser" }
	| { readonly kind: "stopped" };

export type AdoptTarget = { readonly tabId: number; readonly origin: string };

export type AdoptState = { readonly label: string; readonly target?: AdoptTarget; readonly reason?: string };

export type AgentRowState = {
	readonly label: string;
	readonly here: boolean;
	readonly color: GroupColor | undefined;
	readonly drive: Drive | undefined;
	readonly session: PairingSession | undefined;
	readonly adopt: AdoptState | undefined;
};

export type AgentRowActions = {
	chat(): Promise<void>;
	stop(): Promise<void>;
	unpair(): Promise<void>;
	adopt(target: AdoptTarget): Promise<void>;
};

export type AgentRow = {
	readonly row: HTMLDetailsElement;
	update(state: AgentRowState): void;
	showError(text: string | undefined): void;
};

const FEATURE_LABELS: Readonly<Record<string, string>> = {
	"pw-ext": "pw --ext",
	proto: "Prototype",
	inbox: "Inbox",
};

const DG_BROWSER_USE = "dg's browser";

const PILLS = {
	working: { label: "Working", variant: "busy" },
	driving: { label: "Driving", variant: "on" },
	stopped: { label: "Stopped", variant: "" },
	connected: { label: "Connected", variant: "on" },
	idle: { label: "Idle", variant: "" },
} as const;

const ICONS = {
	chat: { d: "M4 5h16v11H9l-5 4z", fill: "none" },
	stop: { d: "M6 6h12v12H6z", fill: "currentColor" },
	unpair: { d: "M7 7l10 10M17 7L7 17", fill: "none" },
} as const;

export function setText(node: HTMLElement, text: string): void {
	if (node.textContent !== text) node.textContent = text;
}

/** Nodes that stay are not detached, so they keep the focus. */
export function setChildren(parent: HTMLElement, wanted: readonly HTMLElement[]): void {
	for (const child of [...parent.children]) if (!wanted.includes(child as HTMLElement)) child.remove();
	for (const [index, node] of wanted.entries()) {
		if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
	}
}

export function accordionRow(
	doc: Document,
	summaryChildren: readonly HTMLElement[],
): { row: HTMLDetailsElement; summary: HTMLElement; body: HTMLElement } {
	const row = element(doc, "details", "drive");
	const summary = element(doc, "summary", "drive-head");
	summary.append(...summaryChildren);
	const body = element(doc, "div", "d-body");
	row.append(summary, body);
	return { row, summary, body };
}

function pillFor({ drive, session }: AgentRowState): (typeof PILLS)[keyof typeof PILLS] {
	if (session && session.runs.length > 0) return PILLS.working;
	if (drive?.kind === "stopped") return PILLS.stopped;
	if (drive) return PILLS.driving;
	return session?.connected && session.presence === "cli" ? PILLS.connected : PILLS.idle;
}

function runAge(startedAt: number, now: number): string {
	const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`;
}

export function renderAgentItems(
	agent: PairingSession,
	{ doc = document, now = Date.now }: { doc?: Document; now?(): number } = {},
): HTMLLIElement[] {
	return agent.runs.map((run, index) => {
		const label = Object.hasOwn(FEATURE_LABELS, run.feature) ? FEATURE_LABELS[run.feature] : run.feature;
		const row = element(doc, "li", index === 0 ? "it run act" : "it run");
		row.append(element(doc, "span", "t", label), " ", element(doc, "span", "mono", runAge(run.startedAt, now())));
		return row;
	});
}

function iconButton(doc: Document, name: keyof typeof ICONS, className: string): HTMLButtonElement {
	const { d, fill } = ICONS[name];
	const node = element(doc, "button", className);
	node.type = "button";
	const icon = svg(doc, "svg", {
		viewBox: "0 0 24 24",
		width: "14",
		height: "14",
		fill,
		stroke: "currentColor",
		"stroke-width": "2",
		"stroke-linejoin": "round",
		"aria-hidden": "true",
	});
	icon.append(svg(doc, "path", { d }));
	node.append(icon);
	return node;
}

function setLabel(node: HTMLElement, label: string): void {
	node.setAttribute("aria-label", label);
	node.title = label;
}

export function createAgentRow(doc: Document, sessionId: string, actions: AgentRowActions, now: () => number): AgentRow {
	const shortId = sessionId.slice(0, 8);
	const swatch = element(doc, "span", "swatch");
	swatch.setAttribute("aria-hidden", "true");
	const identity = element(doc, "b");
	const color = element(doc, "span", "sr");
	const name = element(doc, "span", "grow");
	name.append(identity, color);
	const hereTag = element(doc, "span", "here-tag", "This tab");
	const tabCount = element(doc, "span");
	const tabUnit = element(doc, "span", "sr");
	const tabs = element(doc, "span", "mono tabs");
	tabs.append(tabCount, tabUnit);
	const pill = element(doc, "span", "pill");
	pill.setAttribute("role", "status");
	const acts = element(doc, "span", "acts");
	acts.addEventListener("click", (event) => event.preventDefault());
	const { row, summary, body } = accordionRow(doc, []);

	const chat = iconButton(doc, "chat", "ib");
	const stop = iconButton(doc, "stop", "ib danger");
	const unpair = iconButton(doc, "unpair", "ib danger");
	const unpairLine = button(doc, "link", "Unpair", () => void runUnpair());
	const adopt = button(doc, "link", "", () => void runAdopt());
	const tree = element(doc, "ul", "tree");
	const foot = element(doc, "div", "d-foot");
	const id = element(doc, "span", "mono", shortId);
	const error = element(doc, "p", "note err");
	error.setAttribute("role", "status");

	let state: AgentRowState | undefined;
	let stopping = false;
	let adoptShown = "";
	let offered: AdoptTarget | undefined;
	let failure: string | undefined;

	async function runStop(): Promise<void> {
		stopping = true;
		stop.disabled = true;
		await actions.stop();
		stopping = false;
		stop.disabled = state?.drive?.kind === "stopped";
	}

	async function runUnpair(): Promise<void> {
		unpair.disabled = true;
		unpairLine.disabled = true;
		await actions.unpair();
		unpair.disabled = false;
		unpairLine.disabled = false;
	}

	async function runAdopt(): Promise<void> {
		const target = offered;
		if (!target || !state?.adopt?.target) return;
		offered = undefined;
		await actions.adopt(target);
	}

	chat.addEventListener("click", () => void actions.chat());
	stop.addEventListener("click", () => void runStop());
	unpair.addEventListener("click", () => void runUnpair());

	function showTabs(drive: Drive | undefined): void {
		if (drive?.kind !== "tabs") {
			setText(tabCount, drive?.kind === "dg-browser" ? DG_BROWSER_USE : "");
			setText(tabUnit, "");
			return;
		}
		setText(tabCount, String(drive.count));
		setText(tabUnit, drive.count === 1 ? " tab" : " tabs");
		tabs.title = `${drive.count}${tabUnit.textContent}`;
	}

	function showAdopt(wanted: AdoptState | undefined): void {
		if (!wanted) return;
		offered ??= wanted.target;
		const key = JSON.stringify(wanted);
		if (key === adoptShown) return;
		adoptShown = key;
		const { label, reason, target } = wanted;
		adopt.replaceChildren(...(reason ? [label, " ", element(doc, "span", "why", reason)] : [label]));
		if (!target) adopt.setAttribute("aria-disabled", "true");
		else adopt.removeAttribute("aria-disabled");
	}

	function showBody({ session, drive }: AgentRowState): void {
		const items = session ? renderAgentItems(session, { doc, now }) : [];
		tree.replaceChildren(...items);
		setChildren(foot, [id, ...(session ? [adopt] : []), ...(session && drive ? [unpairLine] : [])]);
		setChildren(body, [
			...(items.length > 0 ? [tree] : []),
			foot,
			...(failure === undefined ? [] : [error]),
		]);
	}

	function update(next: AgentRowState): void {
		const { label, here, drive, session } = next;
		if (here && !state?.here) row.open = true;
		state = next;
		row.classList.toggle("here", here);
		swatch.className = `swatch ${GROUP_SWATCH[next.color ?? "grey"]}`;
		setText(identity, label);
		identity.title = label.includes(shortId) ? label : `${label} (${shortId})`;
		setText(color, next.color ? `, ${next.color} group` : "");
		showTabs(drive);
		const { label: status, variant } = pillFor(next);
		pill.className = `pill ${variant}`.trim();
		setText(pill, status);
		setLabel(chat, `Open chat with ${label}`);
		setLabel(stop, `Stop ${label}`);
		setLabel(unpair, `Unpair ${label}`);
		unpairLine.setAttribute("aria-label", `Unpair ${label}`);
		tree.setAttribute("aria-label", `Items for ${label}`);
		stop.disabled = stopping || drive?.kind === "stopped";
		setChildren(acts, [...(session ? [chat] : []), drive ? stop : unpair]);
		showAdopt(next.adopt);
		showBody(next);
		setChildren(summary, [
			swatch,
			name,
			...(here ? [hereTag] : []),
			...(drive && drive.kind !== "stopped" ? [tabs] : []),
			pill,
			acts,
		]);
	}

	function showError(text: string | undefined): void {
		failure = text;
		setText(error, text ?? "");
		if (text !== undefined) row.open = true;
		if (state) showBody(state);
	}

	return { row, update, showError };
}
