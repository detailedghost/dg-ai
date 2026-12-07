import {
	approvalClassOf,
	BUILT_IN_SCRIPTS,
	declaredToolNames,
	WEBMCP_REMEMBER_DAYS,
	WEBMCP_TOOL_AREAS,
	WEBMCP_TOOL_CLASSES,
	type WebMcpApprovalClass,
	type WebMcpScriptRecord,
} from "@dg/common";
import type { WebMcpGrantView } from "@dg/pages/chat-messages";

export type WebMcpToolView = { name: string; cls: WebMcpApprovalClass; area?: string };

export const CLASS_ORDER = ["read", "area", "session", "each"] as const satisfies readonly WebMcpApprovalClass[];

export const CLASS_HELP: Record<WebMcpApprovalClass, string> = {
	read: "Runs without asking. Never stored as a grant.",
	area: `One Allow covers every tool in the same area on that site, until the agent's MCP session ends. You can remember it for ${WEBMCP_REMEMBER_DAYS} days instead.`,
	session: `Allow lets the agent use that tool on that site until its MCP session ends. You can remember it for ${WEBMCP_REMEMBER_DAYS} days instead.`,
	each: "Asks every time. Never stored as a grant.",
};

const PATTERN = /^(https?):\/\/(\*\.)?([^/]+)\//;
const toolPrefix = (id: string) => `dg_${id.replaceAll("-", "_")}_`;

function toolView(name: string, cls: WebMcpApprovalClass): WebMcpToolView {
	const area = Object.hasOwn(WEBMCP_TOOL_AREAS, name) ? WEBMCP_TOOL_AREAS[name as keyof typeof WEBMCP_TOOL_AREAS] : undefined;
	return area === undefined ? { name, cls } : { name, cls, area };
}

function builtInTools(id: string): WebMcpToolView[] {
	const prefix = toolPrefix(id);
	const longer = BUILT_IN_SCRIPTS.map((script) => toolPrefix(script.id)).filter((other) => other.length > prefix.length && other.startsWith(prefix));
	return (Object.keys(WEBMCP_TOOL_CLASSES) as (keyof typeof WEBMCP_TOOL_CLASSES)[])
		.filter((name) => name.startsWith(prefix) && !longer.some((other) => name.startsWith(other)))
		.map((name) => toolView(name, WEBMCP_TOOL_CLASSES[name]));
}

function originsOf(matches: readonly string[]): string[] {
	return matches.flatMap((match) => {
		const found = PATTERN.exec(match);
		if (!found) return [];
		const origin = `${found[1]}://${found[3]}`;
		return found[2] ? [origin, `${found[1]}://x.${found[3]}`] : [origin];
	});
}

function strictest(classes: readonly WebMcpApprovalClass[]): WebMcpApprovalClass {
	return classes.reduce((worst, cls) => (CLASS_ORDER.indexOf(cls) > CLASS_ORDER.indexOf(worst) ? cls : worst), "read" as WebMcpApprovalClass);
}

/** The tools a third-party script declares in its code, with the strictest class each has on any of its sites. */
export function declaredTools(matches: readonly string[], code: string): WebMcpToolView[] {
	const origins = originsOf(matches);
	return declaredToolNames(code).map((name) => {
		const classes = (origins.length > 0 ? origins : [undefined]).map((origin) => approvalClassOf(name, origin) ?? "each");
		return toolView(name, strictest(classes));
	});
}

/** A built-in's tools come from the class table; a third-party script's come from the names its code declares. */
export function scriptTools(record: WebMcpScriptRecord, code?: string): WebMcpToolView[] {
	if (record.source === "built-in") return builtInTools(record.id);
	return code === undefined ? [] : declaredTools(record.matches, code);
}

/** True when a grant's site key (scheme and registrable domain) covers the host of a match pattern. */
export function siteCoversPattern(site: string, pattern: string): boolean {
	const found = PATTERN.exec(pattern);
	if (!found) return false;
	let key: URL;
	try {
		key = new URL(site);
	} catch {
		return false;
	}
	const scheme = `${found[1]}:`;
	const host = found[3]?.replace(/:\d+$/, "") ?? "";
	return key.protocol === scheme && (host === key.hostname || host.endsWith(`.${key.hostname}`));
}

export function grantsOf(matches: readonly string[], tools: readonly WebMcpToolView[], grants: readonly WebMcpGrantView[]): WebMcpGrantView[] {
	return grants.filter((grant) => {
		if (!matches.some((pattern) => siteCoversPattern(grant.site, pattern))) return false;
		const area = grant.tool.startsWith("area:") ? grant.tool.slice("area:".length) : undefined;
		return tools.some((tool) => (area === undefined ? tool.name === grant.tool : tool.area === area));
	});
}

const isoDate = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Plain words for what a grant lets an agent do, and when it ends. */
export function describeGrant(grant: WebMcpGrantView, tools: readonly WebMcpToolView[]): string {
	const area = grant.tool.startsWith("area:") ? grant.tool.slice("area:".length) : undefined;
	const base =
		area === undefined
			? `Lets the agent run ${grant.tool} on this site without asking.`
			: `Lets the agent run ${tools.filter((tool) => tool.area === area).map((tool) => tool.name).join(", ")} on this site without asking. Other areas ask on their own.`;
	const invites = area === undefined && approvalClassOf(grant.tool, undefined, { sendInvitations: true }) !== approvalClassOf(grant.tool);
	const what = `${base}${invites ? " A call that sends invitations asks every time." : ""}`;
	return grant.kind === "session"
		? `${what} Holds until the agent's MCP session ends.`
		: `${what} Kept until ${isoDate(grant.expiresAt)}, ${WEBMCP_REMEMBER_DAYS} days from approval, for every agent session, unless you revoke it.`;
}

export function hostSummary(matches: readonly string[]): string {
	const hosts = [...new Set(matches.map((pattern) => PATTERN.exec(pattern)?.[3] ?? pattern))];
	return hosts.length <= 2 ? hosts.join(", ") : `${hosts[0]}, ${hosts[1]} +${hosts.length - 2}`;
}
