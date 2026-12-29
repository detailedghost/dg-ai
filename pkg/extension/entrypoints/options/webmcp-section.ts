import { describeError, WEBMCP_MAX_SCRIPTS, type WebMcpScriptRecord } from "@dg/common";
import { MSG, type PairingSession, type WebMcpGrantView } from "@dg/pages/chat-messages";
import { WEBMCP_MESSAGES, type WebMcpReply, type WebMcpScriptRow } from "@/lib/background/webmcp-scripts";
import { button, element } from "@/lib/features/dom";
import { agentLabel, parseSessions } from "@/lib/features/pairing-sessions";
import { grantLabel, NO_GRANTS, parseWebMcpGrants, SCOPED_LABEL, scopedScope, SITE_SCOPE_LABELS, siteName } from "@/lib/features/webmcp-grants";
import {
	CLASS_HELP,
	CLASS_ORDER,
	describeGrant,
	grantsOf,
	grantTool,
	hostSummary,
	scriptTools,
	type WebMcpToolView,
} from "@/lib/features/webmcp-tools";
import { failStatus, flashStatus } from "@/lib/ui-helpers";
import { classBadge, createAddDialog, sizeLabel } from "./webmcp-add-dialog";

export const WEBMCP_DOCS_URL = "https://github.com/detailedghost/dg-ai/blob/master/docs/webmcp-scripts.md";

export const WEBMCP_UNAVAILABLE_NOTE =
	"Third-party scripts need Chrome 120 or newer and the Allow User Scripts toggle for dg-ai-extension on chrome://extensions (Developer mode before Chrome 138).";

const DAY_MS = 86_400_000;

type Request = (message: { type: string; [key: string]: unknown }) => Promise<unknown>;
type ChosenFile = { name: string; text(): Promise<string> };

export type MountWebMcpSectionOptions = { available: boolean; request?: Request };

type Loaded = { record: WebMcpScriptRow; code: string | undefined };

const sourceLabel = (record: WebMcpScriptRecord): string =>
	record.source === "built-in" ? "built in" : record.source === "link" ? "from link" : record.source;

function stateOf(record: WebMcpScriptRow): string {
	if (record.source !== "built-in" && record.approvedAt === undefined) return "Needs approval to run";
	if (!record.enabled) return "Off";
	return record.problem === undefined ? "On" : "Not running";
}

let infoCount = 0;

export function mountWebMcpSection(
	container: HTMLElement,
	{ available, request = (message) => browser.runtime.sendMessage(message) }: MountWebMcpSectionOptions,
): void {
	const doc = container.ownerDocument;
	const expanded = new Map<string, boolean>();
	let grants: WebMcpGrantView[] = [];
	let sessions: PairingSession[] = [];

	async function call<T = void>(message: { type: string; [key: string]: unknown }): Promise<T> {
		const reply = (await request(message)) as WebMcpReply | undefined;
		if (!reply) throw new Error("The extension background did not answer");
		if (!reply.ok) throw new Error(reply.error);
		return reply.value as T;
	}

	const root = element(doc, "section", "panel");
	root.setAttribute("data-verify-root", "webmcp-tab");
	const count = element(doc, "p", "note");
	const list = element(doc, "div", "pw-box");
	const status = element(doc, "div", "status");
	status.setAttribute("role", "status");

	async function run(change: () => Promise<void>, done: string): Promise<void> {
		try {
			await change();
			await render();
			flashStatus(status, done);
		} catch (error) {
			failStatus(status, describeError(error));
		}
	}

	function toggle(record: WebMcpScriptRow): HTMLElement {
		if (record.source !== "built-in" && record.approvedAt === undefined) {
			const approve = button(doc, "btn pw-approve", "Approve", () =>
				void run(() => call({ type: WEBMCP_MESSAGES.approve, id: record.id, sha256: record.sha256 }), "Approved ✓"),
			);
			approve.setAttribute("data-testid", `approve-${record.id}`);
			approve.setAttribute("aria-label", `Approve ${record.name}`);
			approve.disabled = !available;
			return approve;
		}
		const box = element(doc, "input", "pw-switch");
		box.type = "checkbox";
		box.setAttribute("role", "switch");
		box.setAttribute("aria-label", `${record.name} on or off`);
		box.setAttribute("data-testid", `toggle-${record.id}`);
		box.checked = record.enabled;
		box.addEventListener("change", () => {
			void run(() => call({ type: WEBMCP_MESSAGES.setEnabled, id: record.id, enabled: box.checked }), "Saved ✓");
		});
		return box;
	}

	function grantLine(grant: WebMcpGrantView, tools: readonly WebMcpToolView[]): HTMLElement {
		const key = grantTool(grant);
		const label = grant.kind === "scoped" ? SCOPED_LABEL : key === undefined ? "Site access" : grantLabel(key);
		const who =
			grant.kind === "session" || grant.kind === "scoped"
				? agentLabel(sessions, grant.sessionId)
				: grant.kind === "shared"
					? `all sessions, until ${agentLabel(sessions, grant.sessionId)} ends`
					: `remembered, ${Math.max(1, Math.ceil((grant.expiresAt - Date.now()) / DAY_MS))} days left`;
		const detail =
			grant.kind === "site"
				? `${SITE_SCOPE_LABELS[grant.scope]} · PHI ${grant.phi ? "yes" : "no"} · ${who}`
				: grant.kind === "scoped"
					? `${scopedScope(grant)} · ${who}`
					: who;
		const bubbleId = `pw-info-${infoCount++}`;
		const bubble = element(doc, "div", "pw-bubble", describeGrant(grant, tools));
		bubble.id = bubbleId;
		bubble.setAttribute("role", "note");
		bubble.hidden = true;
		const info = button(doc, "pw-info", "i", () => {
			bubble.hidden = !bubble.hidden;
			info.setAttribute("aria-expanded", String(!bubble.hidden));
		});
		info.setAttribute("aria-expanded", "false");
		info.setAttribute("aria-controls", bubbleId);
		info.setAttribute("aria-label", `What the ${label} grant allows`);
		const revoke = button(doc, "btn btn-sm", "Revoke", () => void revokeGrant(grant));
		revoke.setAttribute("aria-label", `Revoke ${label} on ${siteName(grant.site)}`);
		const identity = element(doc, "div", "grow");
		const title = element(doc, "b", "", label);
		title.append(" ", info);
		identity.append(title, element(doc, "div", "mono", `${siteName(grant.site)} · ${detail}`), bubble);
		const line = element(doc, "div", "pw-grant");
		line.setAttribute("data-testid", "grant");
		line.append(identity, revoke);
		return line;
	}

	async function revokeGrant(grant: WebMcpGrantView): Promise<void> {
		try {
			const reply = (await request({ type: MSG.webmcpRevoke, grant })) as { ok?: unknown; error?: unknown } | undefined;
			if (reply?.ok !== true) throw new Error(typeof reply?.error === "string" ? reply.error : "The extension background did not answer");
			await render();
		} catch (error) {
			failStatus(status, describeError(error));
		}
	}

	function legend(): HTMLElement {
		const details = element(doc, "details", "pw-legend-d");
		details.appendChild(element(doc, "summary", "", "What do the approval badges mean?"));
		const terms = element(doc, "dl", "pw-legend");
		for (const cls of CLASS_ORDER) {
			const term = element(doc, "dt");
			term.appendChild(classBadge(doc, cls));
			terms.append(term, element(doc, "dd", "", CLASS_HELP[cls]));
		}
		details.appendChild(terms);
		return details;
	}

	function detail({ record, code }: Loaded, tools: WebMcpToolView[], mine: WebMcpGrantView[]): HTMLElement {
		const box = element(doc, "div", "pw-detail");
		if (record.problem !== undefined) {
			const problem = element(doc, "p", "note text-red-600", record.problem);
			problem.setAttribute("data-webmcp-problem", "");
			box.appendChild(problem);
		}
		const facts = element(doc, "dl", "pw-dl");
		const fact = (term: string, value: string, className = "") => facts.append(element(doc, "dt", "", term), element(doc, "dd", className, value));
		fact("Sites", record.matches.join("\n"), "mono pw-sites");
		if (record.source !== "built-in") {
			fact("Added by", sourceLabel(record));
			if (record.origin !== undefined) fact("Fetched from", record.origin, "mono");
			if (code !== undefined) fact("Size", sizeLabel(new TextEncoder().encode(code).length));
			fact("sha256", record.sha256, "mono");
		}
		box.appendChild(facts);
		if (record.source !== "built-in" && record.approvedAt === undefined && code !== undefined) {
			const view = element(doc, "pre", "field mb-2 overflow-auto", code);
			view.setAttribute("data-webmcp-code-view", "");
			view.tabIndex = 0;
			view.setAttribute("aria-label", `Code of ${record.name}`);
			box.append(element(doc, "h4", "lbl", "Review the code before you approve"), view);
		}
		const chips = element(doc, "div", "pw-chips");
		for (const tool of tools) {
			const chip = element(doc, "span", "pw-toolchip");
			chip.append(element(doc, "code", "", tool.name), " ", classBadge(doc, tool.cls));
			chips.appendChild(chip);
		}
		box.append(element(doc, "h4", "lbl", `Tools (${tools.length})`));
		if (tools.length > 0) box.append(chips, legend());
		else box.appendChild(element(doc, "p", "note", "No dg_ tool names found in the code. Tools show only when the script runs on a site."));
		box.appendChild(element(doc, "h4", "lbl", `Grants (${mine.length})`));
		if (mine.length === 0) box.appendChild(element(doc, "p", "note", NO_GRANTS));
		for (const grant of mine) box.appendChild(grantLine(grant, tools));
		if (record.source !== "built-in") {
			const actions = element(doc, "div", "flex flex-wrap items-center gap-3");
			actions.appendChild(button(doc, "btn btn-sm", "Remove", () => void run(() => call({ type: WEBMCP_MESSAGES.remove, id: record.id }), "Removed ✓")));
			box.appendChild(actions);
			if (record.source === "link") box.appendChild(element(doc, "p", "note", "To pick up changes, add the link again."));
			else {
				const replace = element(doc, "input", "field mt-2");
				replace.type = "file";
				replace.setAttribute("aria-label", `Replace code for ${record.name}`);
				replace.addEventListener("change", () => {
					const file = (replace.files as unknown as ChosenFile[] | null)?.[0];
					if (!file) return;
					void run(async () => call({ type: WEBMCP_MESSAGES.replace, id: record.id, code: await file.text() }), "Code replaced ✓");
				});
				box.appendChild(replace);
			}
		}
		return box;
	}

	function row(loaded: Loaded): HTMLElement {
		const { record, code } = loaded;
		const tools = scriptTools(record, code);
		const mine = grantsOf(record.matches, tools, grants);
		const open = expanded.get(record.id) ?? (record.source !== "built-in" && record.approvedAt === undefined);
		const name = button(doc, "pw-name", "", () => {
			expanded.set(record.id, !open);
			void render();
		});
		name.setAttribute("aria-expanded", String(open));
		const chip = element(doc, "span", "pw-chip", sourceLabel(record));
		name.append(element(doc, "span", "", open ? "▾ " : "▸ "), record.name, " ", chip);
		name.firstElementChild?.setAttribute("aria-hidden", "true");
		const summary = [
			hostSummary(record.matches),
			tools.length > 0 ? `${tools.length} tools` : undefined,
			mine.length > 0 ? `${mine.length} grants` : undefined,
			stateOf(record),
		]
			.filter(Boolean)
			.join(" · ");
		const main = element(doc, "div", "pw-row-main");
		main.append(name, element(doc, "span", "mono", summary), toggle(record));
		const item = element(doc, "div", "pw-row slim");
		item.setAttribute("data-testid", `script-${record.id}`);
		item.appendChild(main);
		if (open) item.appendChild(detail(loaded, tools, mine));
		return item;
	}

	let renders = 0;

	async function render(): Promise<void> {
		const generation = ++renders;
		const records = await call<WebMcpScriptRow[]>({ type: WEBMCP_MESSAGES.list });
		const loaded = await Promise.all(
			records.map(async (record): Promise<Loaded> => ({
				record,
				code: record.source === "built-in" ? undefined : await call<string | undefined>({ type: WEBMCP_MESSAGES.code, id: record.id }),
			})),
		);
		let nextGrants: WebMcpGrantView[] = [];
		let nextSessions = sessions;
		let failure: unknown;
		try {
			const reply = (await request({ type: MSG.webmcpGrantsRequest })) as WebMcpReply | undefined;
			if (reply && "ok" in reply && !reply.ok) throw new Error(reply.error);
			nextGrants = parseWebMcpGrants(reply);
			nextSessions = parseSessions(await request({ type: MSG.connectionRequest }).catch(() => undefined));
		} catch (error) {
			failure = error;
		}
		if (generation !== renders) return;
		grants = nextGrants;
		sessions = nextSessions;
		if (failure !== undefined) failStatus(status, describeError(failure));
		const added = records.filter((record) => record.source !== "built-in").length;
		count.textContent = `Scripts that give agents tools on a site. ${added} of ${WEBMCP_MAX_SCRIPTS} added scripts.`;
		list.replaceChildren(...loaded.map(row));
	}

	const dialog = createAddDialog(doc, {
		request,
		onStored: (message) => {
			void render().then(() => flashStatus(status, message));
		},
	});

	const add = button(doc, "btn", "+ Add script", () => dialog.open());
	add.setAttribute("data-testid", "add-open");
	add.disabled = !available;
	const heading = element(doc, "div", "grow");
	heading.append(element(doc, "h2", "sec-h", "Web MCP"), count);
	const top = element(doc, "div", "row");
	top.append(heading, add);
	const docs = element(doc, "a", "pw-doc", "How to install your own or third-party scripts ↗");
	docs.href = WEBMCP_DOCS_URL;
	docs.target = "_blank";
	docs.rel = "noreferrer";
	const docsNote = element(doc, "p", "note mt-2");
	docsNote.appendChild(docs);
	root.append(top);
	if (!available) root.appendChild(element(doc, "p", "note", WEBMCP_UNAVAILABLE_NOTE));
	root.append(list, docsNote, status, dialog.element);
	container.appendChild(root);

	const refresh = () => void render().catch((error: unknown) => failStatus(status, describeError(error)));
	const win = doc.defaultView;
	win?.addEventListener("focus", refresh);
	win?.addEventListener("hashchange", refresh);
	refresh();
}
