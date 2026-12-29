import type { SessionPresence } from "@dg/common";

export const CHAT_SESSION_KEY_PREFIX = "chat_session:";

export const MSG = {
	clientConnect: "dg-chat:client-connect",
	userMessage: "dg-chat:user-message",
	sessionClose: "dg-chat:session-close",
	sessionDisconnect: "dg-chat:session-disconnect",
	frame: "dg-chat:frame",
	connection: "dg-chat:connection",
	connectionRequest: "dg-chat:connection-request",
	connectionRetry: "dg-chat:connection-retry",
	overwatchState: "dg-chat:overwatch-state",
	configRequest: "dg-chat:config-request",
	commandInvocation: "dg-chat:command-invocation",
	openChat: "dg-chat:open-chat",
	recordDemo: "dg-chat:record-demo",
	agentTabsRequest: "dg-chat:agent-tabs-request",
	agentTabAdopt: "dg-chat:agent-tab-adopt",
	agentGroupClose: "dg-chat:agent-group-close",
	trustDaemon: "dg-chat:trust-daemon",
	pwExtStop: "dg-chat:pw-ext-stop",
	dgBrowserUse: "dg-chat:dg-browser-use",
	dgAlways: "dg-chat:dg-always",
	webmcpGrantsRequest: "dg-chat:webmcp-grants-request",
	webmcpRevoke: "dg-chat:webmcp-revoke",
	webmcpRevokeAll: "dg-chat:webmcp-revoke-all",
} as const;

export type ConfigRelayReply = {
	key: string;
	value?: unknown;
	error?: string;
};

export type PairingRun = {
	sessionId: string;
	requestId: string;
	feature: string;
	startedAt: number;
};

export type PairingSession = {
	sessionId: string;
	agentIdentity: string;
	connected: boolean;
	presence?: SessionPresence;
	runs: PairingRun[];
};

export type RecordDemoReply =
	| { outcome: "started" }
	| { outcome: "no-tour" }
	| { outcome: "refused"; reason: string }
	| { outcome: "capture-failed"; shortcut: string | null };

export type AgentTabView = {
	tabId: number;
	title: string;
	url: string;
	selected: boolean;
	active: boolean;
};

/** A tab group kept after its session closed, waiting for the same folder and agent. */
export type KeptGroupView = { groupKey: string; title: string; tabs: number; parkedAt: number };

export type AgentTabsReply = {
	groups: Array<{ sessionId: string; color: string; tabs: AgentTabView[] }>;
	parked?: KeptGroupView[];
	ended?: string[];
};

/** A Web MCP or site grant: session grants end with their MCP session, shared ones when the session that made them ends, remembered ones at expiresAt; a scoped grant is read-only access to one site for one dg session. */
export type WebMcpGrantView =
	| { kind: "session"; sessionId: string; site: string; tool: string }
	| { kind: "remembered"; site: string; tool: string; expiresAt: number }
	| { kind: "shared"; target: "site" | "tool"; sessionId: string; site: string; tool?: string; phi?: boolean }
	| { kind: "site"; scope: "all" | "group"; groupKey?: string; site: string; phi: boolean; expiresAt: number }
	| { kind: "scoped"; sessionId: string; site: string; access: "read"; source: "prompt" | "passkey" | "app"; expiresAt?: number };

export type WebMcpGrantsReply = { grants: WebMcpGrantView[] };

export type AgentTabAdoptReply = { ok: true } | { ok: false; error: string };

export const PRIVATE_TAB_ERROR = "incognito tabs cannot be shared";
export const BLOCKED_TAB_ERROR = "this page cannot be shared with an agent";
