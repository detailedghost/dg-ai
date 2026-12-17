import { fail, requireFiniteNumber, requireOneOf, requireRecord, requireString } from "./assert";

export const WEBMCP_SCRIPT_MAX_BYTES = 262_144;
export const WEBMCP_MAX_SCRIPTS = 20;
export const WEBMCP_MAX_MATCHES = 10;
export const WEBMCP_ORIGIN_MAX_CHARS = 2048;

export const WEBMCP_SCRIPT_SOURCES = ["built-in", "paste", "file", "link"] as const;
export type WebMcpScriptSource = (typeof WEBMCP_SCRIPT_SOURCES)[number];

export type WebMcpScriptRecord = {
	id: string;
	name: string;
	matches: string[];
	sha256: string;
	source: WebMcpScriptSource;
	enabled: boolean;
	approvedAt?: number;
	origin?: string;
};

export type BuiltInWebMcpScript = Pick<WebMcpScriptRecord, "id" | "name"> & {
	readonly matches: readonly string[];
	enabledByDefault: boolean;
	toolPrefix: string;
};

const OUTLOOK_MATCHES = [
	"https://outlook.office.com/*",
	"https://outlook.live.com/*",
	"https://outlook.office365.com/*",
	"https://outlook.cloud.microsoft/*",
	"https://outlook.live.com.mcas.ms/*",
	"https://outlook.office.com.mcas.ms/*",
	"https://outlook.office365.com.mcas.ms/*",
	"https://outlook.cloud.microsoft.mcas.ms/*",
] as const;

export const BUILT_IN_SCRIPTS = [
	{
		id: "outlook",
		name: "Outlook mail",
		matches: OUTLOOK_MATCHES,
		enabledByDefault: true,
		toolPrefix: "dg_outlook_",
	},
	{
		id: "outlook-calendar",
		name: "Outlook calendar",
		matches: OUTLOOK_MATCHES,
		enabledByDefault: true,
		toolPrefix: "dg_outlook_calendar_",
	},
] as const satisfies readonly BuiltInWebMcpScript[];

export type WebMcpApprovalClass = "read" | "area" | "session" | "each";

export const WEBMCP_TOOL_CLASSES = {
	dg_outlook_list: "area",
	dg_outlook_search: "area",
	dg_outlook_read: "area",
	dg_outlook_mark_read: "session",
	dg_outlook_flag: "session",
	dg_outlook_move: "session",
	dg_outlook_archive: "session",
	dg_outlook_draft: "session",
	dg_outlook_update_draft: "session",
	dg_outlook_inspect_draft: "area",
	dg_outlook_list_signatures: "session",
	dg_outlook_add_signature: "each",
	dg_outlook_apply_signature: "session",
	dg_outlook_prepare_upload: "session",
	dg_outlook_attach_file: "session",
	dg_outlook_attach_message: "each",
	dg_outlook_send_draft: "each",
	dg_outlook_delete: "each",
	dg_outlook_reply: "each",
	dg_outlook_calendar_list: "area",
	dg_outlook_calendar_search: "area",
	dg_outlook_calendar_read: "area",
	dg_outlook_calendar_create: "session",
	dg_outlook_calendar_update: "session",
	dg_outlook_calendar_respond: "each",
	dg_outlook_calendar_delete: "each",
} as const satisfies Record<string, WebMcpApprovalClass>;

/** The area whose one grant covers every area-class tool in it. */
export const WEBMCP_TOOL_AREAS = {
	dg_outlook_list: "mail",
	dg_outlook_search: "mail",
	dg_outlook_read: "mail-body",
	dg_outlook_inspect_draft: "mail-body",
	dg_outlook_calendar_list: "calendar",
	dg_outlook_calendar_search: "calendar",
	dg_outlook_calendar_read: "calendar-body",
} as const satisfies Partial<Record<keyof typeof WEBMCP_TOOL_CLASSES, string>>;

export type WebMcpArea = (typeof WEBMCP_TOOL_AREAS)[keyof typeof WEBMCP_TOOL_AREAS];

export function approvalAreaOf(name: string): WebMcpArea | undefined {
	return Object.hasOwn(WEBMCP_TOOL_AREAS, name) ? WEBMCP_TOOL_AREAS[name as keyof typeof WEBMCP_TOOL_AREAS] : undefined;
}

export const DG_TOOL_NAME = /^dg_[a-z0-9]+_[a-z0-9_]+$/;

export function isDgToolName(name: string): boolean {
	return DG_TOOL_NAME.test(name);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

function patternCoversOrigin(pattern: string, origin: string): boolean {
	try {
		const { protocol, hostname } = new URL(origin);
		if (protocol === "http:" && pattern.startsWith("http://"))
			return LOOPBACK_HOSTS.has(hostname) && pattern.slice("http://".length).split("/")[0] === hostname;
		if (protocol !== "https:" || !pattern.startsWith("https://")) return false;
		const host = pattern.slice("https://".length).split("/")[0] ?? "";
		return host.startsWith("*.") ? hostname === host.slice(2) || hostname.endsWith(host.slice(1)) : hostname === host;
	} catch {
		return false;
	}
}

function builtInOwning(name: string): BuiltInWebMcpScript | undefined {
	return BUILT_IN_SCRIPTS.filter((script) => name.startsWith(script.toolPrefix)).sort(
		(a, b) => b.toolPrefix.length - a.toolPrefix.length,
	)[0];
}

/** True when an https match pattern's host, or an http loopback pattern's host on any port, covers the origin; a wildcard's base host is included and the path part is ignored. */
export function matchesCoverOrigin(matches: readonly string[], origin: string): boolean {
	return matches.some((pattern) => patternCoversOrigin(pattern, origin));
}

function builtInCovers(owner: BuiltInWebMcpScript | undefined, origin: string): boolean {
	return owner !== undefined && matchesCoverOrigin(owner.matches, origin);
}

const INVITING_TOOLS: ReadonlySet<string> = new Set(["dg_outlook_calendar_create", "dg_outlook_calendar_update"]);

/** The approval class of a tool; with an origin, a dg_ tool keeps its table class only on the origins of the built-in script that owns its prefix. A create or update that sends invitations asks every time, so with args it is class each. */
export function approvalClassOf(
	name: string,
	origin?: string,
	args?: Record<string, unknown>,
): WebMcpApprovalClass | undefined {
	if (!name.startsWith("dg_")) return undefined;
	if (origin !== undefined && !builtInCovers(builtInOwning(name), origin)) return "each";
	if (INVITING_TOOLS.has(name) && args !== undefined && args.sendInvitations !== undefined && args.sendInvitations !== false)
		return "each";
	return Object.hasOwn(WEBMCP_TOOL_CLASSES, name)
		? WEBMCP_TOOL_CLASSES[name as keyof typeof WEBMCP_TOOL_CLASSES]
		: "each";
}

/** True when the tool belongs to an enabled built-in script whose match patterns cover the origin. */
export function mailboxToolAllowed(name: string, origin: string, enabledBuiltInIds: ReadonlySet<string>): boolean {
	const owner = isDgToolName(name) ? builtInOwning(name) : undefined;
	return owner !== undefined && enabledBuiltInIds.has(owner.id) && builtInCovers(owner, origin);
}

const SCRIPT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MATCH_PATTERN =
	/^https:\/\/(?:\*\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)\/\S*$/;
const LOOPBACK_MATCH_PATTERN = /^http:\/\/(?:localhost|127\.0\.0\.1)\/\S*$/;
const RECORD_KEYS = ["id", "name", "matches", "sha256", "source", "enabled", "approvedAt", "origin"];

export function validateWebMcpScriptRecord(value: unknown): WebMcpScriptRecord {
	const path = "webmcp script";
	requireRecord(value, path);
	for (const key of Object.keys(value))
		if (!RECORD_KEYS.includes(key)) fail(`${path} has unknown field "${key}"`);
	requireString(value.id, `${path}.id`, { nonEmpty: true });
	if (!SCRIPT_ID.test(value.id)) fail(`${path}.id must be lowercase letters, digits and hyphens`);
	requireString(value.name, `${path}.name`, { nonEmpty: true });
	if (value.name.length > 100) fail(`${path}.name exceeds 100 characters`);
	if (!Array.isArray(value.matches) || value.matches.length === 0 || value.matches.length > WEBMCP_MAX_MATCHES)
		fail(`${path}.matches must hold 1 to ${WEBMCP_MAX_MATCHES} patterns`);
	for (const [index, match] of value.matches.entries()) {
		requireString(match, `${path}.matches[${index}]`);
		if (match.length > 200 || !(MATCH_PATTERN.test(match) || LOOPBACK_MATCH_PATTERN.test(match)))
			fail(`${path}.matches[${index}] must be an https://<host>/<path>, http://localhost/<path> or http://127.0.0.1/<path> match pattern`);
	}
	requireString(value.sha256, `${path}.sha256`);
	if (!SHA256.test(value.sha256)) fail(`${path}.sha256 must be 64 lowercase hex characters`);
	requireOneOf(value.source, `${path}.source`, WEBMCP_SCRIPT_SOURCES);
	if (typeof value.enabled !== "boolean") fail(`${path}.enabled must be a boolean`);
	if (value.approvedAt !== undefined) {
		requireFiniteNumber(value.approvedAt, `${path}.approvedAt`);
		if (value.approvedAt < 0) fail(`${path}.approvedAt must not be negative`);
	}
	validateOrigin(value, path);
	return value as WebMcpScriptRecord;
}

function validateOrigin(value: Record<string, unknown>, path: string): void {
	if (value.source !== "link") {
		if (value.origin !== undefined) fail(`${path}.origin is only for a script added from a link`);
		return;
	}
	requireString(value.origin, `${path}.origin`, { nonEmpty: true });
	let url: URL | undefined;
	try {
		url = new URL(value.origin);
	} catch {}
	if (!url || url.protocol !== "https:" || url.username !== "" || url.password !== "" || value.origin.length > WEBMCP_ORIGIN_MAX_CHARS)
		fail(`${path}.origin must be an https link of at most ${WEBMCP_ORIGIN_MAX_CHARS} characters without credentials`);
}
