import type { WebMcpGrantView } from "@dg/pages/chat-messages";
import { button, element } from "./dom";

const AREA_LABELS: Record<string, string> = {
	"area:mail": "mail (list and search)",
	"area:mail-body": "mail-body (read message bodies)",
	"area:calendar": "calendar (list and search events)",
	"area:calendar-body": "calendar-body (read event details)",
};
export const NO_GRANTS = "No grants. Agents ask before a tool runs.";
export const SITE_SCOPE_LABELS = { group: "this folder and agent group", all: "all sessions" } as const;
export const grantLabel = (tool: string) =>
	Object.hasOwn(AREA_LABELS, tool) ? (AREA_LABELS[tool] as string) : tool.startsWith("area:") ? `${tool.slice("area:".length)} (area)` : tool;

const clock = (at: number) => `${String(new Date(at).getHours()).padStart(2, "0")}:${String(new Date(at).getMinutes()).padStart(2, "0")}`;

export const SCOPED_LABEL = "Site access (read-only)";
export const scopedScope = (grant: Extract<WebMcpGrantView, { kind: "scoped" }>) =>
	grant.expiresAt === undefined ? "this session" : `this session · until ${clock(grant.expiresAt)}`;

export const siteName = (site: string) => (site.startsWith("https://") ? site.slice("https://".length) : site);

export function parseWebMcpGrants(reply: unknown): WebMcpGrantView[] {
	const list = (reply as { grants?: unknown } | undefined)?.grants;
	if (!Array.isArray(list)) return [];
	return list.flatMap((item): WebMcpGrantView[] => {
		const grant = (item ?? {}) as Record<string, unknown>;
		if (typeof grant.site !== "string") return [];
		if (grant.kind === "site" && (grant.scope === "all" || grant.scope === "group") && typeof grant.expiresAt === "number")
			return [
				{
					kind: "site",
					scope: grant.scope,
					...(typeof grant.groupKey === "string" ? { groupKey: grant.groupKey } : {}),
					site: grant.site,
					phi: grant.phi === true,
					expiresAt: grant.expiresAt,
				},
			];
		if (
			grant.kind === "scoped" &&
			typeof grant.sessionId === "string" &&
			grant.access === "read" &&
			(grant.source === "prompt" || grant.source === "passkey" || grant.source === "app") &&
			(grant.expiresAt === undefined || typeof grant.expiresAt === "number")
		)
			return [
				{
					kind: "scoped",
					sessionId: grant.sessionId,
					site: grant.site,
					access: "read",
					source: grant.source,
					...(typeof grant.expiresAt === "number" ? { expiresAt: grant.expiresAt } : {}),
				},
			];
		if (grant.kind === "shared" && typeof grant.sessionId === "string" && (grant.target === "site" || grant.target === "tool")) {
			if (grant.target === "tool" && typeof grant.tool !== "string") return [];
			return [
				{
					kind: "shared",
					target: grant.target,
					sessionId: grant.sessionId,
					site: grant.site,
					...(typeof grant.tool === "string" ? { tool: grant.tool } : {}),
					...(grant.phi === true ? { phi: true } : {}),
				},
			];
		}
		if (typeof grant.tool !== "string") return [];
		if (grant.kind === "session" && typeof grant.sessionId === "string")
			return [{ kind: "session", sessionId: grant.sessionId, site: grant.site, tool: grant.tool }];
		if (grant.kind === "remembered" && typeof grant.expiresAt === "number")
			return [{ kind: "remembered", site: grant.site, tool: grant.tool, expiresAt: grant.expiresAt }];
		return [];
	});
}

export type WebMcpGrantRowOptions = {
	sessionLabel: (sessionId: string) => string;
	onRevoke: (grant: WebMcpGrantView) => Promise<void>;
};

export function webMcpGrantRow(
	doc: Document,
	grant: WebMcpGrantView,
	{ sessionLabel, onRevoke }: WebMcpGrantRowOptions,
): HTMLElement {
	const row = element(doc, "div", "drive");
	const line = element(doc, "div", "row");
	const identity = element(doc, "div", "grow");
	const isSite = grant.kind === "site" || (grant.kind === "shared" && grant.target === "site");
	const who =
		grant.kind === "session" || grant.kind === "scoped"
			? sessionLabel(grant.sessionId)
			: grant.kind === "shared"
				? "Shared grant"
				: `Remembered until ${new Date(grant.expiresAt).toISOString().slice(0, 10)}`;
	const scope =
		grant.kind === "scoped"
			? scopedScope(grant)
			: grant.kind === "session"
				? "this session"
				: grant.kind === "shared"
				? `all sessions, until ${sessionLabel(grant.sessionId)} ends`
				: grant.kind === "site"
					? SITE_SCOPE_LABELS[grant.scope]
					: "30 days";
	const label = grant.kind === "scoped" ? SCOPED_LABEL : grant.kind === "site" || isSite ? "Site access" : grantLabel(grant.tool as string);
	const phi = grant.kind === "site" || grant.kind === "shared" ? grant.phi === true : false;
	const detail = isSite ? `${scope} · PHI ${phi ? "yes" : "no"}` : scope;
	identity.append(element(doc, "b", "", label), element(doc, "div", "mono", `${siteName(grant.site)} · ${detail}`));
	identity.append(element(doc, "div", "mono", who));
	const revoke = button(doc, "btn btn-sm", "Revoke", () => {
		revoke.disabled = true;
		void onRevoke(grant).finally(() => {
			revoke.disabled = false;
		});
	});
	revoke.setAttribute("aria-label", `Revoke ${label} on ${siteName(grant.site)}, ${who}`);
	line.append(identity, revoke);
	row.append(line);
	return row;
}
