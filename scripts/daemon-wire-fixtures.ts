/** wire/relay holds the pw-ext validator cases; daemon/relay (slice 13) holds the relay transcripts. */
import * as assertModule from "../pkg/common/src/assert";
import * as chatFormat from "../pkg/common/src/chat-format";
import * as chatFrame from "../pkg/common/src/chat-frame";
import * as cliWire from "../pkg/common/src/cli-wire";
import * as credentialsFormat from "../pkg/common/src/credentials-format";
import * as inboxFormat from "../pkg/common/src/inbox-format";
import { INBOX_WIRE } from "../pkg/common/src/inbox-format";
import * as protoFormat from "../pkg/common/src/proto-format";
import { PROTO_WIRE, validateProtoIdentifier } from "../pkg/common/src/proto-format";
import * as pwExt from "../pkg/common/src/pw-ext-credential-format";
import * as keyboardKeys from "../pkg/common/src/keyboard-keys";
import * as phiSites from "../pkg/common/src/phi-sites";
import * as pwExtFormat from "../pkg/common/src/pw-ext-format";
import { PW_EXT_WIRE } from "../pkg/common/src/pw-ext-format";
import * as pwExtLimits from "../pkg/common/src/pw-ext-limits";
import * as pwExtNetwork from "../pkg/common/src/pw-ext-network";
import * as pwExtStep from "../pkg/common/src/pw-ext-step";
import * as relayFeatures from "../pkg/common/src/relay-features";
import * as relayFormat from "../pkg/common/src/relay-format";
import * as webmcpFormat from "../pkg/common/src/webmcp-format";
import pwExtVerbs from "../pkg/common/data/pw-ext-verbs.json" with { type: "json" };
import * as sessionConnect from "../pkg/common/src/session-connect";
import { domainToUnicode } from "node:url";
import type { FixtureArea } from "./daemon-fixtures";

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
const j = JSON.stringify;

type Mark = { mark: string; reason?: string; value?: unknown };
type Registered = { module: Record<string, unknown>; marks: Record<string, Mark> };

const V: Mark = { mark: "validator" };
const C: Mark = { mark: "constant" };
const notPorted = (reason: string): Mark => ({ mark: "not-ported", reason });
const slice = (n: number, reason: string): Mark => ({ mark: `owned-by-slice-${n}`, reason });

const REGISTRY: Record<string, Registered> = {
	assert: {
		module: assertModule,
		marks: {
			fail: notPorted("WireResult.Fail replaces the throwing helper"),
			isRecord: notPorted("internal predicate; requireRecord holds the rows"),
			requireFiniteNumber: V,
			requireOneOf: V,
			requireRecord: V,
			requireString: V,
			requireStringArray: V,
			requireStringRecord: V,
		},
	},
	"chat-format": {
		module: chatFormat,
		marks: {
			CHAT_ASSETS_PATH: C,
			CHAT_CLI_PATH: C,
			CHAT_CODE_KEY: C,
			CHAT_DEFAULT_PORT: C,
			CHAT_HEALTH_PATH: C,
			CHAT_JOBS_PATH: C,
			CHAT_LEGACY_HEALTH_PATH: C,
			CHAT_MARKER_KEY: C,
			CHAT_MAX_ASSET_BYTES: C,
			CHAT_MAX_MANIFEST_BYTES: C,
			CHAT_MAX_MESSAGE_BODY_BYTES: C,
			CHAT_MAX_PAYLOAD_BYTES: C,
			CHAT_PORT_FALLBACK_COUNT: C,
			CHAT_PROTOCOL_VERSION: C,
			CHAT_START_PATH: C,
			CHAT_STATUS_PATH: C,
			CHAT_WS_PATH: C,
			JOB_CREDENTIALS_PATH_PATTERN: slice(16, "the job credentials route is ported with the job routes"),
			OVERWATCH_ETA_MAX_LENGTH: C,
			OVERWATCH_MAX_LANES: C,
			OVERWATCH_MAX_MERGES: C,
			OVERWATCH_MERGE_TITLE_MAX_LENGTH: C,
			OVERWATCH_MR_MAX_LENGTH: C,
			OVERWATCH_NEXT_MAX_LENGTH: C,
			OVERWATCH_SESSION_ID: C,
			OVERWATCH_URL_MAX_LENGTH: C,
			PAGE_RELAY_WIRE: slice(12, "the inbox and proto relay tables join the page relay wire in the relay slices"),
			SERVICE_API_CREDENTIALS_PATH: C,
			agentDisplayName: notPorted("the display name is derived by the extension; the daemon sends the session friendly name"),
			applyOverwatchLaneUpdate: slice(17, "the lane merge belongs to the overwatch dispatch"),
			authorizeFrame: notPorted("ported as ChatFormat.AuthorizeFrame; the ws transcripts and the Sockets tests hold its rows"),
			chatFrameRules: slice(12, "the relay tables join the rules in the relay slices; this slice emits the hand sets"),
			createChatFrameValidator: V,
			deriveJobState: slice(20, "job verb format helper"),
			fitHistoryPage: notPorted("ported as ChatFormat.FitHistoryPage; the history transcripts and the Sockets tests hold its rows"),
			formatDurationMs: slice(20, "job verb format helper"),
			formatIntervalMs: slice(20, "job verb format helper"),
			formatSchedule: slice(20, "job verb format helper"),
			historyItemCost: notPorted("ported as ChatFormat.HistoryItemCost; the history transcripts and the Sockets tests hold its rows"),
			isLinkFrame: V,
			jobCredentialsPath: slice(16, "the job credentials route is ported with the job routes"),
			jsonByteLength: notPorted("the byte count is WireSize.JsonByteLength; the size rows hold the byte counts"),
			parseEvery: slice(15, "the interval parser belongs to the job config"),
			tryValidateSessionBootstrap: notPorted("a try wrapper; callers read the WireResult of validateSessionBootstrap"),
			validateCommandManifest: V,
			validateDaemonHandle: slice(2, "the daemon handle is ported with the substrate"),
			validateIsoTimestamp: V,
			validateLinkFrame: V,
			validateOverwatchAction: V,
			validateOverwatchLane: V,
			validateOverwatchLaneUpdate: V,
			validateOverwatchMerge: V,
			validateSessionAdopt: V,
			validateSessionBootstrap: V,
		},
	},
	"chat-frame": {
		module: chatFrame,
		marks: {
			CHAT_FRAME_RULES: slice(12, "the relay tables join the rules in the relay slices"),
			CHAT_FRAME_TYPES: slice(12, "the frame type set gains the relay types in the relay slices; the hand set is emitted in the manifest"),
			INBOUND_FRAME_TYPES: slice(12, "the inbound set gains the relay types in the relay slices; the hand set is emitted in the manifest"),
			validateChatFrame: V,
		},
	},
	"session-connect": {
		module: sessionConnect,
		marks: {
			CHAT_ATTACH_PATH: C,
			CHAT_CODE_PATH: C,
			CHAT_EXCHANGE_PATH: C,
			CHAT_SESSIONS_CLEAR_PATH: C,
			CHAT_SESSIONS_LOCAL_PATH: C,
			decideLocalAttach: V,
			validateAttachRequest: V,
		},
	},
	"pw-ext-credential-format": {
		module: pwExt,
		marks: {
			PW_EXT_CREDENTIAL_NAME: V,
			PW_EXT_CREDENTIAL_PREFIX: C,
			PW_EXT_CREDENTIAL_SITE: V,
			PW_EXT_CREDENTIAL_SOURCES: C,
			parsePwExtCredentialRef: V,
			pwExtCredentialName: V,
			validatePwExtCredentialRead: V,
			validatePwExtCredentialStore: V,
			validatePwExtCredentialStored: V,
			validatePwExtCredentialValue: V,
		},
	},
	"credentials-format": {
		module: credentialsFormat,
		marks: {
			APPROVAL_FIELD_COUNTS: C,
			APPROVAL_FIELD_MAX_BYTES: C,
			APPROVAL_KEY: V,
			APPROVAL_KEY_CREDENTIAL: C,
			APPROVAL_MAC: V,
			CREDENTIAL_EXEC_MAX_ARGS: C,
			CREDENTIAL_EXEC_MAX_BINDINGS: C,
			CREDENTIAL_EXEC_MAX_BYTES: C,
			CREDENTIAL_GRANT_PREFIX_PATTERN: V,
			CREDENTIAL_MAX_META_BYTES: C,
			CREDENTIAL_MAX_VALUE_BYTES: C,
			CREDENTIAL_NAME_PATTERN: V,
			CREDENTIAL_SEALED_PREFIX: C,
			RESERVED_CREDENTIAL_PREFIXES: C,
			SECRET_CODE_HEADER: C,
			SECRET_CODE_KEY: C,
			SECRET_INTAKE_PATH: C,
			SECRET_PAGE_PATH: C,
			credentialNameInPrefix: V,
			fillSitesOf: V,
			isInjectionEnvName: V,
			isReservedCredentialPrefix: V,
			validateCredentialGrantPrefix: V,
			validateCredentialMeta: V,
			validateCredentialName: V,
			validateCredentialValue: V,
			validateCredentialsCliRequest: V,
		},
	},
	"cli-wire": {
		module: cliWire,
		marks: {
			ASSET_FILENAME_HEADER: C,
			CLI_GRANT_PREFIX_HEADER: C,
			CLI_GRANT_TOKEN_HEADER: C,
			CLI_SESSION_ID_HEADER: C,
			CLI_SESSION_TOKEN_HEADER: C,
			OWNER_TOKEN_HEADER: C,
		},
	},
};

const BORROWED = ["proto-format/validateProtoIdentifier"];

type Spec = {
	name: string;
	exports: string[];
	input: string;
	pad?: { unit: string; count: number };
	path?: string;
	absent?: boolean;
	nonEmpty?: boolean;
	allowed?: string[];
	parse?: "fail";
	bytes?: boolean;
	secrets?: string[];
	type?: string;
	direction?: "inbound" | "outbound";
	category?: string;
	feature?: string;
	forwarded?: string[];
	expect?: boolean;
	divergence?: string;
};

type Outcome = { ok: boolean; error?: string; result?: unknown };

const attempt = (call: () => unknown): Outcome => {
	try {
		return { ok: true, result: call() };
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		return { ok: false, error: error.message };
	}
};

const predicate = (accepted: boolean): Outcome => ({ ok: accepted, result: accepted });

const handRules = chatFormat.chatFrameRules([]);
const validateHandFrame = chatFormat.createChatFrameValidator(handRules);
const validatePwExtRelayFrame = chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([PW_EXT_WIRE]));
const RELAY_FRAME_VALIDATORS: Record<string, (value: unknown) => unknown> = {
	"pw-ext": validatePwExtRelayFrame,
	inbox: chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([INBOX_WIRE])),
	proto: chatFormat.createChatFrameValidator(chatFormat.chatFrameRules([PROTO_WIRE])),
};

function run(key: string, value: any, spec: Spec): Outcome {
	const path = spec.path as string;
	switch (key) {
		case "assert/requireString":
			return attempt(() => assertModule.requireString(value, path, { nonEmpty: spec.nonEmpty === true }));
		case "assert/requireRecord":
			return attempt(() => assertModule.requireRecord(value, path));
		case "assert/requireFiniteNumber":
			return attempt(() => assertModule.requireFiniteNumber(value, path));
		case "assert/requireOneOf":
			return attempt(() => assertModule.requireOneOf(value, path, spec.allowed as string[]));
		case "assert/requireStringArray":
			return attempt(() => assertModule.requireStringArray(value, path, { nonEmpty: spec.nonEmpty === true }));
		case "assert/requireStringRecord":
			return attempt(() => assertModule.requireStringRecord(value, path));
		case "chat-frame/validateChatFrame":
			return attempt(() => (RELAY_FRAME_VALIDATORS[spec.feature ?? ""] ?? validateHandFrame)(value));
		case "chat-format/validateIsoTimestamp":
			return attempt(() => chatFormat.validateIsoTimestamp(value, path));
		case "chat-format/validateOverwatchLane":
			return attempt(() => chatFormat.validateOverwatchLane(value));
		case "chat-format/validateOverwatchLaneUpdate":
			return attempt(() => chatFormat.validateOverwatchLaneUpdate(value));
		case "chat-format/validateOverwatchMerge":
			return attempt(() => chatFormat.validateOverwatchMerge(value));
		case "chat-format/validateOverwatchAction":
			return attempt(() => chatFormat.validateOverwatchAction(value));
		case "chat-format/validateCommandManifest":
			return attempt(() => chatFormat.validateCommandManifest(value));
		case "chat-format/validateSessionBootstrap":
			return attempt(() => chatFormat.validateSessionBootstrap(value));
		case "chat-format/validateSessionAdopt":
			return attempt(() => chatFormat.validateSessionAdopt(value));
		case "chat-format/validateLinkFrame":
			return attempt(() => chatFormat.validateLinkFrame(value));
		case "chat-format/isLinkFrame":
			return predicate(chatFormat.isLinkFrame(value));
		case "proto-format/validateProtoIdentifier":
			return attempt(() => (path === undefined ? validateProtoIdentifier(value) : validateProtoIdentifier(value, path)));
		case "credentials-format/CREDENTIAL_NAME_PATTERN":
			return predicate(credentialsFormat.CREDENTIAL_NAME_PATTERN.test(value));
		case "credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN":
			return predicate(credentialsFormat.CREDENTIAL_GRANT_PREFIX_PATTERN.test(value));
		case "credentials-format/APPROVAL_MAC":
			return predicate(credentialsFormat.APPROVAL_MAC.test(value));
		case "credentials-format/APPROVAL_KEY":
			return predicate(credentialsFormat.APPROVAL_KEY.test(value));
		case "credentials-format/isInjectionEnvName":
			return predicate(credentialsFormat.isInjectionEnvName(value));
		case "credentials-format/isReservedCredentialPrefix":
			return predicate(credentialsFormat.isReservedCredentialPrefix(value));
		case "credentials-format/credentialNameInPrefix":
			return predicate(credentialsFormat.credentialNameInPrefix(value.name, value.prefix));
		case "credentials-format/fillSitesOf": {
			const sites = credentialsFormat.fillSitesOf(value);
			return { ok: sites.length > 0, result: sites };
		}
		case "credentials-format/validateCredentialName":
			return attempt(() => credentialsFormat.validateCredentialName(value));
		case "credentials-format/validateCredentialGrantPrefix":
			return attempt(() => credentialsFormat.validateCredentialGrantPrefix(value));
		case "credentials-format/validateCredentialMeta":
			return attempt(() => credentialsFormat.validateCredentialMeta(value));
		case "credentials-format/validateCredentialValue":
			return attempt(() => credentialsFormat.validateCredentialValue(value));
		case "credentials-format/validateCredentialsCliRequest":
			return attempt(() => credentialsFormat.validateCredentialsCliRequest(value));
		case "pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME":
			return predicate(pwExt.PW_EXT_CREDENTIAL_NAME.test(value));
		case "pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE":
			return predicate(pwExt.PW_EXT_CREDENTIAL_SITE.test(value));
		case "pw-ext-credential-format/pwExtCredentialName":
			return attempt(() => pwExt.pwExtCredentialName(value.site, value.name));
		case "pw-ext-credential-format/parsePwExtCredentialRef":
			return attempt(() => pwExt.parsePwExtCredentialRef(value));
		case "pw-ext-credential-format/validatePwExtCredentialStore":
			return attempt(() => pwExt.validatePwExtCredentialStore(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialStored":
			return attempt(() => pwExt.validatePwExtCredentialStored(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialRead":
			return attempt(() => pwExt.validatePwExtCredentialRead(value, path));
		case "pw-ext-credential-format/validatePwExtCredentialValue":
			return attempt(() => pwExt.validatePwExtCredentialValue(value, path));
		case "session-connect/validateAttachRequest":
			return attempt(() => sessionConnect.validateAttachRequest(value));
		case "session-connect/decideLocalAttach": {
			const decision = sessionConnect.decideLocalAttach(value);
			return { ok: decision.action === "return", result: decision };
		}
		default:
			throw new Error(`no runner case for ${key}`);
	}
}

const RESULT_EXPORTS = new Set([
	"chat-format/validateLinkFrame",
	"chat-format/isLinkFrame",
	"session-connect/validateAttachRequest",
	"session-connect/decideLocalAttach",
	"pw-ext-credential-format/pwExtCredentialName",
	"pw-ext-credential-format/parsePwExtCredentialRef",
	"pw-ext-credential-format/PW_EXT_CREDENTIAL_NAME",
	"pw-ext-credential-format/PW_EXT_CREDENTIAL_SITE",
	"credentials-format/CREDENTIAL_NAME_PATTERN",
	"credentials-format/CREDENTIAL_GRANT_PREFIX_PATTERN",
	"credentials-format/APPROVAL_MAC",
	"credentials-format/APPROVAL_KEY",
	"credentials-format/isInjectionEnvName",
	"credentials-format/isReservedCredentialPrefix",
	"credentials-format/credentialNameInPrefix",
	"credentials-format/fillSitesOf",
	"credentials-format/validateCredentialName",
	"credentials-format/validateCredentialGrantPrefix",
]);

const NATIVE_ISO_ONLY = "native-iso-only";
const NATIVE_ISO_ONLY_ERROR = "credential meta.expiresAt must be an ISO 8601 timestamp";

const padded = (spec: Spec): string =>
	spec.pad ? spec.input.replaceAll("@@PAD@@", spec.pad.unit.repeat(spec.pad.count)) : spec.input;

function secretsIn(value: any): string[] {
	if (value === null || typeof value !== "object") return [];
	const found: string[] = [];
	const take = (candidate: unknown) => {
		if (typeof candidate === "string" && candidate.length > 0) found.push(candidate);
	};
	take(value.token);
	take(value.newSession?.token);
	if (value.type === "pw-ext-credential-store" || value.type === "pw-ext-credential-value") take(value.value);
	return [...new Set(found)];
}

function emitRow(spec: Spec, autoSecrets: boolean): Record<string, unknown> {
	const text = padded(spec);
	const key = spec.exports[0];
	const row: Record<string, unknown> = { name: spec.name, exports: spec.exports, input: spec.input };
	if (spec.pad) row.pad = spec.pad;
	if (spec.path !== undefined) row.path = spec.path;
	if (spec.absent) row.absent = true;
	if (spec.nonEmpty) row.nonEmpty = true;
	if (spec.allowed) row.allowed = spec.allowed;
	let valid = false;
	let parsed: any;
	if (spec.parse === "fail") {
		let threw = false;
		try {
			JSON.parse(text);
		} catch {
			threw = true;
		}
		if (!threw) throw new Error(`${spec.name}: marked parse fail but it parses`);
		row.valid = false;
		row.parse = "fail";
	} else {
		parsed = spec.absent ? undefined : JSON.parse(text);
		const outcome = run(key, parsed, spec);
		valid = outcome.ok;
		row.valid = valid;
		if (!valid && outcome.error !== undefined) row.error = outcome.error;
		if (spec.divergence !== undefined) {
			if (!outcome.ok) throw new Error(`${spec.name}: a divergence row must be accepted by Bun`);
			row.valid = false;
			row.error = NATIVE_ISO_ONLY_ERROR;
			row.divergence = spec.divergence;
		}
		if (RESULT_EXPORTS.has(key)) row.result = outcome.result;
		if (spec.bytes) row.bytes = Buffer.byteLength(JSON.stringify(parsed));
	}
	if (spec.expect !== undefined && spec.expect !== valid) {
		throw new Error(`${spec.name}: expected valid=${spec.expect} but the Bun validator said ${valid} (${String(row.error)})`);
	}
	const secrets = spec.secrets ?? (autoSecrets && parsed !== undefined ? secretsIn(parsed) : []);
	if (secrets.length > 0) row.secrets = secrets;
	if (spec.type) row.type = spec.type;
	if (spec.direction) row.direction = spec.direction;
	if (spec.category) row.category = spec.category;
	if (spec.feature) row.feature = spec.feature;
	if (spec.forwarded) {
		const held: Record<string, string> = {};
		for (const member of spec.forwarded) held[member] = JSON.stringify(parsed[member]);
		row.forwarded = held;
	}
	for (const secret of secrets) {
		if (typeof row.error === "string" && row.error.includes(secret)) throw new Error(`${spec.name}: the error text holds a secret`);
	}
	return row;
}

const SESSION = "session-1";
const OVERWATCH = "__overwatch__";
const tokenOf = (type: string): string => `tok-${type}-7f3a9c`;
const lane = {
	chat: "chat-1",
	task: "ship the slice",
	stage: "ci",
	mr: "!12",
	eta: "10m",
	next: "wait for CI",
	url: "https://claude.ai/chat/1",
	kind: "chat",
	publisher: "orchestrator",
	updatedAt: "2024-01-01T00:00:00.000Z",
};
const merge = { mr: "!11", title: "earlier merge", at: "2024-01-01T00:00:00Z" };
const manifest = [{ label: "Build", argv: ["dg", "{target}"], params: [{ name: "target", type: "string" }] }];
const storeBody = {
	requestId: "r-1",
	site: "example.org",
	name: "login",
	value: "pw-secret-value-81c2",
	meta: { provider: "example" },
};

type Frame = Record<string, unknown>;
const omit = (frame: Frame, key: string): Frame => {
	const { [key]: _removed, ...rest } = frame;
	return rest;
};

type HandCase = {
	inbound: boolean;
	sessionId?: string;
	valid: Array<[string, Frame]>;
	invalid: Array<[string, (frame: Frame) => Frame]>;
};

const HAND: Record<string, HandCase> = {
	"user-message": {
		inbound: true,
		valid: [["", { messageId: "m-1", body: "hello", subagentName: "agent_1" }]],
		invalid: [
			["empty-message-id", (f) => ({ ...f, messageId: "" })],
			["body-number", (f) => ({ ...f, body: 5 })],
			["subagent-name-bad", (f) => ({ ...f, subagentName: "-x" })],
		],
	},
	ack: {
		inbound: false,
		valid: [["", { messageId: "m-1" }]],
		invalid: [["message-id-missing", (f) => omit(f, "messageId")]],
	},
	"agent-message": {
		inbound: false,
		valid: [
			["", { body: "hi", attachmentId: "a-1" }],
			["body-only", { body: "" }],
		],
		invalid: [
			["body-missing", (f) => omit(f, "body")],
			["attachment-empty", (f) => ({ ...f, attachmentId: "" })],
		],
	},
	progress: {
		inbound: false,
		valid: [["", { state: "running" }]],
		invalid: [["state-unknown", (f) => ({ ...f, state: "paused" })]],
	},
	"command-invocation": {
		inbound: true,
		valid: [["", { commandLabel: "build", params: { target: "x" } }]],
		invalid: [
			["params-array", (f) => ({ ...f, params: [] })],
			["label-empty", (f) => ({ ...f, commandLabel: "" })],
		],
	},
	"command-result": {
		inbound: false,
		valid: [
			["", { ok: true, output: "done" }],
			["error", { ok: false, error: "failed" }],
		],
		invalid: [
			["ok-string", (f) => ({ ...f, ok: "yes" })],
			["output-number", (f) => ({ ...f, output: 5 })],
		],
	},
	"manifest-publish": {
		inbound: false,
		valid: [["", { commands: manifest }]],
		invalid: [
			["commands-missing", (f) => omit(f, "commands")],
			["placeholder-embedded", (f) => ({ ...f, commands: [{ label: "x", argv: ["a{target}"], params: [{ name: "target", type: "string" }] }] })],
		],
	},
	"session-list": {
		inbound: false,
		valid: [
			["", { sessions: [{ sessionId: "a", agentIdentity: "claude", friendlyName: "Claude", role: "agent", workset: "w", presence: "cli" }] }],
			["empty", { sessions: [] }],
		],
		invalid: [
			["role-unknown", (f) => ({ ...f, sessions: [{ sessionId: "a", agentIdentity: "claude", role: "x" }] })],
			["sessions-object", (f) => ({ ...f, sessions: {} })],
		],
	},
	"session-create": {
		inbound: true,
		valid: [["", { role: "agent", workset: "w", agentIdentity: "claude" }]],
		invalid: [
			["role-missing", (f) => omit(f, "role")],
			["workset-empty", (f) => ({ ...f, workset: "" })],
		],
	},
	"session-pending": {
		inbound: false,
		valid: [["", { newSession: { sessionId: "n-1", token: "new-session-token-4d2f" } }]],
		invalid: [
			["token-empty", (f) => ({ ...f, newSession: { sessionId: "n-1", token: "" } })],
			["new-session-array", (f) => ({ ...f, newSession: [] })],
		],
	},
	keepalive: { inbound: true, valid: [["", {}]], invalid: [["session-id-empty", (f) => ({ ...f, sessionId: "" })]] },
	"session-close": { inbound: true, valid: [["", {}]], invalid: [["protocol-version-string", (f) => ({ ...f, protocolVersion: "1" })]] },
	"session-disconnect": { inbound: true, valid: [["", {}]], invalid: [["session-id-number", (f) => ({ ...f, sessionId: 7 })]] },
	"session-closed": { inbound: false, valid: [["", {}]], invalid: [["session-id-missing", (f) => omit(f, "sessionId")]] },
	"session-disconnected": { inbound: false, valid: [["", {}]], invalid: [["protocol-version-missing", (f) => omit(f, "protocolVersion")]] },
	"history-request": { inbound: true, valid: [["", {}]], invalid: [["session-id-null", (f) => ({ ...f, sessionId: null })]] },
	"history-response": {
		inbound: false,
		valid: [["", { messages: [{ id: 1, body: "x" }] }]],
		invalid: [["messages-object", (f) => ({ ...f, messages: {} })]],
	},
	"config-get": { inbound: true, valid: [["", { key: "k" }]], invalid: [["key-empty", (f) => ({ ...f, key: "" })]] },
	"config-set": {
		inbound: true,
		valid: [
			["", { key: "k", value: { a: 1 } }],
			["null-value", { key: "k", value: null }],
		],
		invalid: [["value-missing", (f) => omit(f, "value")]],
	},
	error: {
		inbound: false,
		valid: [
			["", { message: "bad", code: "invalid-session" }],
			["no-code", { message: "bad" }],
		],
		invalid: [
			["code-unknown", (f) => ({ ...f, code: "other" })],
			["message-empty", (f) => ({ ...f, message: "" })],
		],
	},
	"config-result": {
		inbound: false,
		valid: [
			["", { key: "k", value: { a: [1, 2] } }],
			["null-value", { key: "k", value: null }],
			["error", { key: "k", error: "not found" }],
		],
		invalid: [["key-missing", (f) => omit(f, "key")]],
	},
	"overwatch-state": {
		inbound: false,
		sessionId: OVERWATCH,
		valid: [
			["", { board: { goLive: "2024-02-01T00:00:00Z", goNoGo: "2024-01-31T12:00:00+01:00", lanes: [lane], merges: [merge] } }],
			["empty-board", { board: { lanes: [], merges: [] } }],
		],
		invalid: [
			["session-id-wrong", (f) => ({ ...f, sessionId: "other" })],
			["lane-url-foreign", (f) => ({ ...f, board: { lanes: [{ ...lane, url: "https://example.org/x" }], merges: [] } })],
			["merges-missing", (f) => ({ ...f, board: { lanes: [] } })],
		],
	},
	"overwatch-open": {
		inbound: false,
		sessionId: OVERWATCH,
		valid: [["", { requestId: "r-1" }]],
		invalid: [["request-id-empty", (f) => ({ ...f, requestId: "" })]],
	},
	"overwatch-open-result": {
		inbound: true,
		valid: [
			["", { requestId: "r-1", ok: false, error: "nope" }],
			["ok", { requestId: "r-1", ok: true }],
		],
		invalid: [
			["error-required-when-not-ok", (f) => omit({ ...f, ok: false }, "error")],
			["ok-missing", (f) => omit(f, "ok")],
		],
	},
	"pw-ext-credential-store": {
		inbound: true,
		valid: [["", storeBody]],
		invalid: [
			["value-empty", (f) => ({ ...f, value: "" })],
			["meta-secret-key", (f) => ({ ...f, meta: { token: "x" } })],
			["site-invalid", (f) => ({ ...f, site: "Example.ORG" })],
		],
	},
	"pw-ext-credential-stored": {
		inbound: false,
		valid: [
			["", { requestId: "r-1", ok: true, name: "pw/example.org/login" }],
			["error", { requestId: "r-1", ok: false, error: "no" }],
		],
		invalid: [["ok-missing", (f) => omit(f, "ok")]],
	},
	"pw-ext-credential-read": {
		inbound: true,
		valid: [
			["", { requestId: "r-1", name: "pw/example.org/login", site: "example.org", check: true }],
			["plain", { requestId: "r-1", name: "pw/example.org/login", site: "example.org" }],
		],
		invalid: [
			["name-not-stored", (f) => ({ ...f, name: "login" })],
			["check-false", (f) => ({ ...f, check: false })],
		],
	},
	"pw-ext-credential-value": {
		inbound: false,
		valid: [
			["", { requestId: "r-1", ok: true, value: "read-secret-value-3b9e" }],
			["checked", { requestId: "r-1", ok: true, checked: true }],
			["error", { requestId: "r-1", ok: false, error: "missing" }],
		],
		invalid: [
			["ok-with-error", (f) => ({ ...f, error: "x" })],
			["value-empty", (f) => ({ ...f, value: "" })],
		],
	},
	"pw-ext-stop": { inbound: true, valid: [["", {}]], invalid: [["session-id-empty", (f) => ({ ...f, sessionId: "" })]] },
	"phi-sites": {
		inbound: false,
		valid: [
			["", { sites: ["https://ehr.example.org", "http://clinic.example.org:8080"], readable: true }],
			["empty", { sites: [], readable: true }],
			["unreadable", { sites: [], readable: false }],
		],
		invalid: [
			["readable-missing", (f) => omit(f, "readable")],
			["readable-not-boolean", (f) => ({ ...f, readable: "yes" })],
			["sites-missing", (f) => omit(f, "sites")],
			["sites-not-list", (f) => ({ ...f, sites: "https://ehr.example.org" })],
			["site-not-key", (f) => ({ ...f, sites: ["https://ehr.example.org/path"] })],
			["site-upper-case", (f) => ({ ...f, sites: ["https://EHR.example.org"] })],
			["unreadable-with-sites", (f) => ({ ...f, readable: false })],
			["too-many-sites", (f) => ({ ...f, sites: Array.from({ length: 257 }, (_, i) => `https://s${i}.example.org`) })],
		],
	},
};

const FRAME_EXPORTS = ["chat-frame/validateChatFrame", "chat-format/createChatFrameValidator"];

function build(type: string, hand: HandCase, body: Frame, withToken: boolean | "force"): Frame {
	const token = hand.inbound ? withToken === true : withToken === "force";
	return {
		type,
		sessionId: hand.sessionId ?? SESSION,
		protocolVersion: 1,
		...(token ? { token: tokenOf(type) } : {}),
		...body,
	};
}

function frameSpecs(): Spec[] {
	const specs: Spec[] = [];
	const frameSpec = (name: string, frame: Frame, extra: Partial<Spec>): Spec => ({
		name,
		exports: FRAME_EXPORTS,
		input: j(frame),
		...extra,
	});
	for (const [type, hand] of Object.entries(HAND)) {
		const direction = hand.inbound ? "inbound" : "outbound";
		for (const [suffix, body] of hand.valid) {
			const name = suffix === "" ? `valid-${type}` : `valid-${type}-${suffix}`;
			specs.push(frameSpec(name, build(type, hand, body, true), { type, direction, expect: true }));
		}
		const base = build(type, hand, hand.valid[0][1], true);
		for (const [suffix, mutate] of hand.invalid) {
			specs.push(frameSpec(`invalid-${type}-${suffix}`, mutate(base), { type, expect: false }));
		}
		if (hand.inbound) {
			specs.push(frameSpec(`token-missing-${type}`, build(type, hand, hand.valid[0][1], false), { type, category: "inbound-token-missing", expect: false }));
			specs.push(frameSpec(`token-empty-${type}`, { ...base, token: "" }, { type, category: "inbound-token-empty", expect: false }));
		} else {
			specs.push(frameSpec(`token-present-${type}`, build(type, hand, hand.valid[0][1], "force"), { type, category: "outbound-token", expect: false }));
		}
	}
	const unknown: Array<[string, Frame, string[]]> = [
		["config-set", { key: "k", value: { a: 1, "x-unknown": true }, "x-top": "kept" }, ["value"]],
		["config-result", { key: "k", value: { a: [1, { "x-unknown": 1 }], "x-unknown": null }, "x-top": "kept" }, ["value"]],
		["history-response", { messages: [{ id: 1, "x-unknown": "y" }, { id: 2, body: "b" }], "x-top": "kept" }, ["messages"]],
		["command-invocation", { commandLabel: "build", params: { target: "x", "x-unknown": [1, 2] }, "x-top": "kept" }, ["params"]],
		["pw-ext-credential-store", { ...storeBody, meta: { provider: "example", "x-unknown": "meta" }, "x-top": "kept" }, ["meta"]],
		["manifest-publish", { commands: [{ ...manifest[0], "x-unknown": 1 }], "x-top": "kept" }, ["commands"]],
	];
	for (const [type, body, forwarded] of unknown) {
		const hand = HAND[type];
		specs.push(
			frameSpec(`unknown-key-${type}`, build(type, hand, body, true), {
				type,
				direction: hand.inbound ? "inbound" : "outbound",
				category: "unknown-key",
				forwarded,
				expect: true,
			}),
		);
	}
	const relay: Array<[string, string, string]> = [
		["inbox", INBOX_WIRE.frames.browserRequest, "request"],
		["inbox", INBOX_WIRE.frames.browserResult, "result"],
		["proto", PROTO_WIRE.frames.browserRequest, "request"],
		["proto", PROTO_WIRE.frames.browserResult, "result"],
		["pw-ext", PW_EXT_WIRE.frames.browserRequest, "request"],
		["pw-ext", PW_EXT_WIRE.frames.browserResult, "result"],
	];
	for (const [feature, type, role] of relay) {
		specs.push(
			frameSpec(
				`relay-seam-${feature}-${role}`,
				{ type, sessionId: SESSION, protocolVersion: 1, token: `tok-${feature}-${role}-1e5d`, requestId: "r-1" },
				{ type, category: "relay-seam", feature, expect: false },
			),
		);
	}
	const ack = { type: "ack", sessionId: "s", protocolVersion: 1, messageId: "m-1" };
	const edge = (name: string, input: string, extra: Partial<Spec> = {}): Spec => ({ name, exports: FRAME_EXPORTS, input, ...extra });
	specs.push(
		edge("duplicate-key-last-wins", `{"type":"ack","sessionId":"s","protocolVersion":1,"messageId":"","messageId":"m-2"}`, { expect: true }),
		edge("duplicate-key-last-wins-invalid", `{"type":"ack","sessionId":"s","protocolVersion":1,"messageId":"m-2","messageId":""}`, { expect: false }),
		edge("finite-number-1e400", `{"type":"ack","sessionId":"s","protocolVersion":1e400,"messageId":"m-1"}`, { expect: false }),
		edge("lone-surrogate-escape", `{"type":"ack","sessionId":"\\ud800","protocolVersion":1,"messageId":"m-1"}`, { expect: false }),
		edge("lone-low-surrogate-escape", `{"type":"ack","sessionId":"a\\udc00","protocolVersion":1,"messageId":"m-1"}`, { expect: false }),
		edge("paired-surrogate-escape", `{"type":"ack","sessionId":"\\ud83d\\ude00","protocolVersion":1,"messageId":"m-1"}`, { expect: true }),
		edge("leading-byte-order-mark", `\ufeff${j(ack)}`, { parse: "fail" }),
		edge("type-absent", `{"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-object", `{"type":{"a":1},"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-array", `{"type":["a",["b",null],[]],"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-object-own-to-string-null", `{"type":{"toString":null},"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-object-own-to-string-string", `{"type":{"toString":"x"},"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-object-own-value-of-only", `{"type":{"valueOf":1},"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-object-own-to-string-and-value-of", `{"type":{"valueOf":1,"toString":2},"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-array-holding-own-to-string-object", `{"type":[{"toString":null}],"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-nested-arrays-holding-own-to-string-object", `{"type":[1,[null,{"toString":"a"}]],"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-nested-arrays-holding-value-of-object", `{"type":[1,[{"valueOf":null}]],"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-null", `{"type":null,"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-true", `{"type":true,"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-1e21", `{"type":1e21,"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-fraction", `{"type":0.000001,"sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("type-unknown-string", `{"type":"nope","sessionId":"s","protocolVersion":1}`, { expect: false }),
		edge("frame-array", `[]`, { expect: false }),
		edge("frame-null", `null`, { expect: false }),
		edge("frame-string", `"x"`, { expect: false }),
		edge("session-id-only-feff", `{"type":"session-closed","sessionId":"\\ufeff","protocolVersion":1}`, { expect: false }),
		edge("session-id-only-line-separator", `{"type":"session-closed","sessionId":"\\u2028","protocolVersion":1}`, { expect: false }),
		edge("session-id-only-nel-accepted", `{"type":"session-closed","sessionId":"\\u0085","protocolVersion":1}`, { expect: true }),
		edge("session-id-only-zero-width-space-accepted", `{"type":"session-closed","sessionId":"\\u200b","protocolVersion":1}`, { expect: true }),
		edge("session-id-only-mongolian-vowel-separator", `{"type":"session-closed","sessionId":"\\u180e","protocolVersion":1}`),
		edge("session-id-only-ideographic-space", `{"type":"session-closed","sessionId":"\\u3000","protocolVersion":1}`, { expect: false }),
		edge("protocol-version-1.5-accepted", `{"type":"session-closed","sessionId":"s","protocolVersion":1.5}`, { expect: true }),
		edge("protocol-version-2pow53-plus-1-accepted", `{"type":"session-closed","sessionId":"s","protocolVersion":9007199254740993}`, { expect: true }),
		edge("protocol-version-negative-zero-accepted", `{"type":"session-closed","sessionId":"s","protocolVersion":-0}`, { expect: true }),
		edge("protocol-version-string", `{"type":"session-closed","sessionId":"s","protocolVersion":"1"}`, { expect: false }),
		edge("token-null-on-outbound", `{"type":"session-closed","sessionId":"s","protocolVersion":1,"token":null}`, { expect: false }),
		edge("token-lone-surrogate-on-inbound", `{"type":"keepalive","sessionId":"s","protocolVersion":1,"token":"\\ud800"}`, { expect: false }),
		edge("token-blank-on-inbound", `{"type":"keepalive","sessionId":"s","protocolVersion":1,"token":"  \\u2029 "}`, { expect: false }),
	);
	const tail = `"}`;
	const head = `{"type":"agent-message","sessionId":"s","protocolVersion":1,"body":"`;
	const overhead = Buffer.byteLength(JSON.stringify(JSON.parse(`${head}${tail}`)));
	const room = 1_048_576 - overhead;
	const count = Math.floor(room / 2);
	const odd = room % 2 === 1 ? "a" : "";
	specs.push(
		{ name: "size-at-limit-multibyte", exports: FRAME_EXPORTS, input: `${head}${odd}@@PAD@@${tail}`, pad: { unit: "é", count }, bytes: true, type: "agent-message", expect: true },
		{ name: "size-over-limit-multibyte", exports: FRAME_EXPORTS, input: `${head}${odd}a@@PAD@@${tail}`, pad: { unit: "é", count }, bytes: true, type: "agent-message", expect: false },
	);
	specs.push({ name: "frame-absent", exports: ["chat-frame/validateChatFrame", "chat-format/createChatFrameValidator"], input: "null", absent: true });
	return specs;
}

const iso = (name: string, text: string, expect: boolean, path = "ts"): Spec => ({
	name,
	exports: ["chat-format/validateIsoTimestamp"],
	input: j(text),
	path,
	expect,
});

function chatFormatSpecs(): Spec[] {
	const specs: Spec[] = [
		iso("iso-valid-z", "2024-01-01T00:00:00Z", true),
		iso("iso-valid-fraction", "2024-01-01T00:00:00.123Z", true),
		iso("iso-valid-offset", "2024-06-30T23:59:59+05:30", true),
		iso("iso-valid-negative-offset", "2024-06-30T23:59:59.5-08:00", true),
		iso("iso-final-line-feed", "2024-01-01T00:00:00Z\n", false),
		iso("iso-non-ascii-digit", "2024-01-01T00:00:0١Z", false),
		iso("iso-final-carriage-return-line-feed", "2024-01-01T00:00:00Z\r\n", false),
		iso("iso-leading-line-feed", "\n2024-01-01T00:00:00Z", false),
		iso("iso-year-non-ascii-digit", "٢024-01-01T00:00:00Z", false),
		iso("iso-fraction-non-ascii-digit", "2024-01-01T00:00:00.١Z", false),
		iso("iso-offset-non-ascii-digit", "2024-01-01T00:00:00+0١:00", false),
		iso("iso-fullwidth-digit", "2024-01-01T00:00:0\uff10Z", false),
		iso("iso-leap-day", "2024-02-29T00:00:00Z", true),
		iso("iso-non-leap-day", "2023-02-29T00:00:00Z", false),
		iso("iso-century-non-leap-day", "1900-02-29T00:00:00Z", false),
		iso("iso-400-year-leap-day", "2000-02-29T00:00:00Z", true),
		iso("iso-offset-14-00", "2024-01-01T00:00:00+14:00", true),
		iso("iso-offset-14-30", "2024-01-01T00:00:00+14:30", false),
		iso("iso-offset-15-00", "2024-01-01T00:00:00+15:00", false),
		iso("iso-offset-minute-60", "2024-01-01T00:00:00+01:60", false),
		iso("iso-fraction-four-digits", "2024-01-01T00:00:00.1234Z", false),
		iso("iso-fraction-empty", "2024-01-01T00:00:00.Z", false),
		iso("iso-second-60", "2024-01-01T00:00:60Z", false),
		iso("iso-hour-24", "2024-01-01T24:00:00Z", false),
		iso("iso-minute-60", "2024-01-01T00:60:00Z", false),
		iso("iso-month-13", "2024-13-01T00:00:00Z", false),
		iso("iso-month-00", "2024-00-01T00:00:00Z", false),
		iso("iso-day-00", "2024-01-00T00:00:00Z", false),
		iso("iso-no-timezone", "2024-01-01T00:00:00", false),
		iso("iso-day-past-month-end", "2024-04-31T00:00:00Z", false),
		iso("iso-lowercase-separators", "2024-01-01t00:00:00z", false),
		iso("iso-space-separator", "2024-01-01 00:00:00Z", false),
		iso("iso-date-only", "2024-01-01", false),
		iso("iso-year-0000", "0000-01-01T00:00:00Z", true),
		iso("iso-leading-space", " 2024-01-01T00:00:00Z", false),
		{ name: "iso-empty", exports: ["chat-format/validateIsoTimestamp"], input: j(""), path: "ts", expect: false },
		{ name: "iso-number", exports: ["chat-format/validateIsoTimestamp"], input: "5", path: "ts", expect: false },
		{ name: "iso-absent", exports: ["chat-format/validateIsoTimestamp"], input: "null", absent: true, path: "ts", expect: false },
		{ name: "iso-custom-path", exports: ["chat-format/validateIsoTimestamp"], input: j("bad"), path: "board.goLive", expect: false },
	];
	const E = "chat-format/";
	const add = (name: string, key: string, value: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [E + key], input: typeof value === "string" ? value : j(value), expect, ...extra });
	add("lane-valid", "validateOverwatchLane", lane, true);
	add("lane-valid-minimal", "validateOverwatchLane", { chat: "c", task: "t", stage: "done", kind: "background", publisher: "p", updatedAt: "2024-01-01T00:00:00Z" }, true);
	add("lane-chat-too-long", "validateOverwatchLane", { ...lane, chat: "x".repeat(41) }, false);
	add("lane-chat-at-limit", "validateOverwatchLane", { ...lane, chat: "x".repeat(40) }, true);
	add("lane-stage-unknown", "validateOverwatchLane", { ...lane, stage: "ship" }, false);
	add("lane-mr-too-long", "validateOverwatchLane", { ...lane, mr: "m".repeat(81) }, false);
	add("lane-next-empty", "validateOverwatchLane", { ...lane, next: "" }, false);
	add("lane-url-foreign", "validateOverwatchLane", { ...lane, url: "https://example.org/" }, false);
	add("lane-url-too-long", "validateOverwatchLane", { ...lane, url: `https://claude.ai/${"u".repeat(2048)}` }, false);
	add("lane-kind-unknown", "validateOverwatchLane", { ...lane, kind: "x" }, false);
	add("lane-updated-at-bad", "validateOverwatchLane", { ...lane, updatedAt: "yesterday" }, false);
	add("lane-array", "validateOverwatchLane", [], false);
	add("lane-update-valid", "validateOverwatchLaneUpdate", { chat: "c" }, true);
	add("lane-update-full", "validateOverwatchLaneUpdate", { chat: "c", task: "t", stage: "merge", next: "n", kind: "background", clearNext: false }, true);
	add("lane-update-clear-next", "validateOverwatchLaneUpdate", { chat: "c", clearNext: true }, true);
	add("lane-update-next-and-clear", "validateOverwatchLaneUpdate", { chat: "c", next: "n", clearNext: true }, false);
	add("lane-update-clear-next-string", "validateOverwatchLaneUpdate", { chat: "c", clearNext: "yes" }, false);
	add("lane-update-chat-missing", "validateOverwatchLaneUpdate", { task: "t" }, false);
	add("lane-update-task-null", "validateOverwatchLaneUpdate", { chat: "c", task: null }, false);
	add("lane-update-stage-unknown", "validateOverwatchLaneUpdate", { chat: "c", stage: "x" }, false);
	add("merge-valid", "validateOverwatchMerge", merge, true);
	add("merge-title-too-long", "validateOverwatchMerge", { ...merge, title: "t".repeat(201) }, false);
	add("merge-at-bad", "validateOverwatchMerge", { ...merge, at: "2024-01-01" }, false);
	add("merge-mr-missing", "validateOverwatchMerge", { title: "t", at: "2024-01-01T00:00:00Z" }, false);
	add("action-reply", "validateOverwatchAction", { chat: "c", action: "reply", note: "hello" }, true);
	add("action-approve", "validateOverwatchAction", { chat: "c", action: "approve" }, true);
	add("action-reject-with-note", "validateOverwatchAction", { chat: "c", action: "reject", note: "no" }, true);
	add("action-reject-without-note", "validateOverwatchAction", { chat: "c", action: "reject" }, false);
	add("action-reject-blank-note", "validateOverwatchAction", { chat: "c", action: "reject", note: " \u2028 " }, false);
	add("action-unknown", "validateOverwatchAction", { chat: "c", action: "merge" }, false);
	add("action-note-too-long", "validateOverwatchAction", { chat: "c", action: "reply", note: "n".repeat(2001) }, false);
	add("manifest-valid", "validateCommandManifest", manifest, true);
	add("manifest-empty", "validateCommandManifest", [], true);
	add("manifest-not-array", "validateCommandManifest", {}, false);
	add("manifest-command-string", "validateCommandManifest", [{ label: "x", command: "ls", params: [], argv: [] }], false);
	add("manifest-label-empty", "validateCommandManifest", [{ label: "", params: [], argv: [] }], false);
	add("manifest-params-missing", "validateCommandManifest", [{ label: "x", argv: [] }], false);
	add("manifest-param-name-empty", "validateCommandManifest", [{ label: "x", params: [{ name: "", type: "t" }], argv: [] }], false);
	add("manifest-argv-missing", "validateCommandManifest", [{ label: "x", params: [] }], false);
	add("manifest-argv-undeclared", "validateCommandManifest", [{ label: "x", params: [], argv: ["{missing}"] }], false);
	add("manifest-argv-embedded", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["--x={a}"] }], false);
	add("manifest-argv-embedded-undeclared-ok", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["--x={b}", "{}", "{a", "{{a}}x"] }], false);
	add("manifest-argv-literal-braces", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["--x={b}", "{}", "{a", "a}"] }], true);
	add("manifest-argv-number", "validateCommandManifest", [{ label: "x", params: [], argv: [1] }], false);
	add("argv-whole-placeholder-final-line-feed", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["{a}\n"] }], false);
	add("argv-whole-placeholder-non-ascii-digit", "validateCommandManifest", [{ label: "x", params: [{ name: "a١", type: "t" }], argv: ["{a١}"] }], true);
	add("argv-whole-placeholder-final-carriage-return-line-feed", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["{a}\r\n"] }], false);
	add("argv-whole-placeholder-leading-line-feed", "validateCommandManifest", [{ label: "x", params: [{ name: "a", type: "t" }], argv: ["\n{a}"] }], false);
	add("argv-whole-placeholder-undeclared-final-line-feed", "validateCommandManifest", [{ label: "x", params: [], argv: ["{b}\n"] }], true);
	add("argv-whole-placeholder-fullwidth-digit", "validateCommandManifest", [{ label: "x", params: [], argv: ["{a\uff11}"] }], true);
	add("argv-whole-placeholder-undeclared-non-ascii-digit", "validateCommandManifest", [{ label: "x", params: [], argv: ["{\u0661}"] }], true);
	add("argv-whole-placeholder-undeclared-digits", "validateCommandManifest", [{ label: "x", params: [], argv: ["{9_z}"] }], false);
	add("bootstrap-valid", "validateSessionBootstrap", { port: 4000, sessionId: "s", token: "bootstrap-token-5a1e", agentIdentity: "claude", friendlyName: "C" }, true, { secrets: ["bootstrap-token-5a1e"] });
	add("bootstrap-port-string", "validateSessionBootstrap", { port: "4000", sessionId: "s", token: "bootstrap-token-5a1e", agentIdentity: "claude" }, false, { secrets: ["bootstrap-token-5a1e"] });
	add("bootstrap-token-empty", "validateSessionBootstrap", { port: 4000, sessionId: "s", token: "", agentIdentity: "claude" }, false);
	add("bootstrap-friendly-name-empty", "validateSessionBootstrap", { port: 1.5, sessionId: "s", token: "t1", agentIdentity: "claude", friendlyName: "" }, false);
	add("bootstrap-null", "validateSessionBootstrap", null, false);
	add("adopt-valid", "validateSessionAdopt", { type: "session-adopt", bootstrap: { port: 1, sessionId: "s", token: "adopt-token-9c0d", agentIdentity: "a", daemonId: "d", groupKey: "g", groupLabel: "G" } }, true, { secrets: ["adopt-token-9c0d"] });
	add("adopt-type-wrong", "validateSessionAdopt", { type: "adopt", bootstrap: { port: 1, sessionId: "s", token: "adopt-token-9c0d", agentIdentity: "a", daemonId: "d" } }, false, { secrets: ["adopt-token-9c0d"] });
	add("adopt-daemon-id-missing", "validateSessionAdopt", { type: "session-adopt", bootstrap: { port: 1, sessionId: "s", token: "t", agentIdentity: "a" } }, false);
	add("adopt-group-label-empty", "validateSessionAdopt", { type: "session-adopt", bootstrap: { port: 1, sessionId: "s", token: "t", agentIdentity: "a", daemonId: "d", groupLabel: "" } }, false);
	add("adopt-bootstrap-invalid", "validateSessionAdopt", { type: "session-adopt", bootstrap: {} }, false);
	add("link-ready", "validateLinkFrame", { type: "link-ready" }, true);
	add("link-ping", "validateLinkFrame", { type: "link-ping" }, true);
	add("link-unknown", "validateLinkFrame", { type: "link-other" }, false);
	add("link-not-object", "validateLinkFrame", "[]", false);
	add("is-link-frame-ready", "isLinkFrame", { type: "link-ready" }, true);
	add("is-link-frame-prefix-only", "isLinkFrame", { type: "link-" }, true);
	add("is-link-frame-other", "isLinkFrame", { type: "ack" }, false);
	add("is-link-frame-type-number", "isLinkFrame", { type: 5 }, false);
	add("is-link-frame-null", "isLinkFrame", "null", false);
	add("is-link-frame-array", "isLinkFrame", "[]", false);
	specs.push({ name: "absent-validateOverwatchLane", exports: ["chat-format/validateOverwatchLane"], input: "null", absent: true });
	specs.push({ name: "absent-validateOverwatchLaneUpdate", exports: ["chat-format/validateOverwatchLaneUpdate"], input: "null", absent: true });
	specs.push({ name: "absent-validateOverwatchMerge", exports: ["chat-format/validateOverwatchMerge"], input: "null", absent: true });
	specs.push({ name: "absent-validateOverwatchAction", exports: ["chat-format/validateOverwatchAction"], input: "null", absent: true });
	specs.push({ name: "absent-validateCommandManifest", exports: ["chat-format/validateCommandManifest"], input: "null", absent: true });
	specs.push({ name: "absent-validateSessionBootstrap", exports: ["chat-format/validateSessionBootstrap"], input: "null", absent: true });
	specs.push({ name: "absent-validateSessionAdopt", exports: ["chat-format/validateSessionAdopt"], input: "null", absent: true });
	specs.push({ name: "absent-validateLinkFrame", exports: ["chat-format/validateLinkFrame"], input: "null", absent: true });
	return specs;
}

function assertSpecs(): Spec[] {
	const A = "assert/";
	const specs: Spec[] = [];
	const add = (name: string, key: string, input: string, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [A + key], input, path: "p", expect, ...extra });
	add("string-valid", "requireString", j("x"), true);
	add("string-empty-allowed", "requireString", j(""), true);
	add("string-empty-non-empty", "requireString", j(""), false, { nonEmpty: true });
	add("string-feff-only-non-empty", "requireString", j("\ufeff"), false, { nonEmpty: true });
	add("string-feff-only-allowed", "requireString", j("\ufeff"), true);
	add("string-line-separator-only-non-empty", "requireString", j("\u2028"), false, { nonEmpty: true });
	add("string-no-break-space-only-non-empty", "requireString", j("\u00a0"), false, { nonEmpty: true });
	add("string-zero-width-no-break-and-space-non-empty", "requireString", j("\ufeff \ufeff"), false, { nonEmpty: true });
	add("string-object-non-empty", "requireString", "{}", false, { nonEmpty: true });
	add("string-array", "requireString", "[1,[2]]", false);
	add("string-object", "requireString", "{\"a\":1}", false);
	add("string-1e21", "requireString", "1e21", false);
	add("string-fraction", "requireString", "0.000001", false);
	add("string-true", "requireString", "true", false);
	add("string-whitespace-only-non-empty", "requireString", j(" \t\n\u00a0\u2028\u3000"), false, { nonEmpty: true });
	add("string-nel-only-non-empty", "requireString", j("\u0085"), true, { nonEmpty: true });
	add("string-mongolian-vowel-separator-only-non-empty", "requireString", j("\u180e"), true, { nonEmpty: true });
	add("string-lone-surrogate", "requireString", `"\\ud800"`, false);
	add("string-lone-low-surrogate", "requireString", `"\\udc00"`, false);
	add("string-surrogate-pair", "requireString", `"\\ud83d\\ude00"`, true);
	add("string-reversed-surrogates", "requireString", `"\\ude00\\ud83d"`, false);
	add("string-number", "requireString", "5", false);
	add("string-null", "requireString", "null", false);
	add("string-absent", "requireString", "null", false, { absent: true });
	add("string-non-empty-number", "requireString", "5", false, { nonEmpty: true });
	add("record-valid", "requireRecord", "{}", true);
	add("record-with-keys", "requireRecord", `{"a":1}`, true);
	add("record-array", "requireRecord", "[]", false);
	add("record-null", "requireRecord", "null", false);
	add("record-string", "requireRecord", j("x"), false);
	add("record-absent", "requireRecord", "null", false, { absent: true });
	add("number-valid", "requireFiniteNumber", "1.5", true);
	add("number-zero", "requireFiniteNumber", "0", true);
	add("number-negative-zero", "requireFiniteNumber", "-0", true);
	add("number-2pow53-plus-1", "requireFiniteNumber", "9007199254740993", true);
	add("number-1e400", "requireFiniteNumber", "1e400", false);
	add("number-negative-1e400", "requireFiniteNumber", "-1e400", false);
	add("number-null-from-nan", "requireFiniteNumber", "null", false);
	add("number-string", "requireFiniteNumber", j("1"), false);
	add("number-true", "requireFiniteNumber", "true", false);
	add("number-absent", "requireFiniteNumber", "null", false, { absent: true });
	add("one-of-single-valid", "requireOneOf", j("a"), true, { allowed: ["a"] });
	add("one-of-single-invalid", "requireOneOf", j("b"), false, { allowed: ["a"] });
	add("one-of-two-valid", "requireOneOf", j("b"), true, { allowed: ["a", "b"] });
	add("one-of-two-invalid", "requireOneOf", j("c"), false, { allowed: ["a", "b"] });
	add("one-of-three-valid", "requireOneOf", j("c"), true, { allowed: ["a", "b", "c"] });
	add("one-of-three-invalid", "requireOneOf", j("d"), false, { allowed: ["a", "b", "c"] });
	add("one-of-four-invalid", "requireOneOf", j("e"), false, { allowed: ["a", "b", "c", "d"] });
	add("one-of-number", "requireOneOf", "1", false, { allowed: ["1", "2"] });
	add("one-of-absent", "requireOneOf", "null", false, { absent: true, allowed: ["a", "b"] });
	add("one-of-case-sensitive", "requireOneOf", j("A"), false, { allowed: ["a"] });
	add("string-array-valid", "requireStringArray", `["a","b"]`, true);
	add("string-array-empty-allowed", "requireStringArray", "[]", true);
	add("string-array-empty-non-empty", "requireStringArray", "[]", false, { nonEmpty: true });
	add("string-array-non-empty-valid", "requireStringArray", `["a"]`, true, { nonEmpty: true });
	add("string-array-object", "requireStringArray", "{}", false);
	add("string-array-object-non-empty", "requireStringArray", "{}", false, { nonEmpty: true });
	add("string-array-string", "requireStringArray", j("a"), false);
	add("string-array-null", "requireStringArray", "null", false);
	add("string-array-absent", "requireStringArray", "null", false, { absent: true });
	add("string-array-number-item", "requireStringArray", `["a",1]`, false);
	add("string-array-null-item", "requireStringArray", `["a",null]`, false);
	add("string-array-nested-item", "requireStringArray", `["a",["b"]]`, false);
	add("string-array-lone-surrogate-item", "requireStringArray", `["a","\\ud800"]`, false);
	add("string-record-valid", "requireStringRecord", `{"a":"x","b":""}`, true);
	add("string-record-empty", "requireStringRecord", "{}", true);
	add("string-record-array", "requireStringRecord", "[]", false);
	add("string-record-null", "requireStringRecord", "null", false);
	add("string-record-absent", "requireStringRecord", "null", false, { absent: true });
	add("string-record-number-member", "requireStringRecord", `{"a":"x","b":2}`, false);
	add("string-record-null-member", "requireStringRecord", `{"a":null}`, false);
	add("string-record-nested-member", "requireStringRecord", `{"a":{"b":"c"}}`, false);
	add("string-record-lone-surrogate-member", "requireStringRecord", `{"a":"\\ud800"}`, false);
	return specs;
}

function sessionConnectSpecs(): Spec[] {
	const S = "session-connect/";
	const specs: Spec[] = [];
	const attach = (name: string, value: unknown, expect: boolean) =>
		specs.push({ name, exports: [S + "validateAttachRequest"], input: typeof value === "string" ? value : j(value), expect });
	attach("attach-empty", {}, true);
	attach("attach-with-session", { sessionId: "s-1" }, true);
	attach("attach-explicit-intent", { intent: "attach", sessionId: "s-1" }, true);
	attach("attach-intent-other", { intent: "detach" }, false);
	attach("attach-intent-null", { intent: null }, false);
	attach("attach-code", { code: "c" }, false);
	attach("attach-all", { all: true }, false);
	attach("attach-all-null", { all: null }, false);
	attach("attach-session-empty", { sessionId: "" }, false);
	attach("attach-session-number", { sessionId: 4 }, false);
	attach("attach-session-feff", { sessionId: "\ufeff" }, false);
	attach("attach-not-object", "[]", false);
	const reg = (sessionId: string, role: string, presence: string | undefined, state: string) => ({ sessionId, role, ...(presence ? { presence } : {}), state });
	const decide = (name: string, input: unknown, expect: boolean) =>
		specs.push({ name, exports: [S + "decideLocalAttach"], input: j(input), expect });
	decide("decide-match", { sessionId: "a", registry: [reg("a", "agent", "cli", "active")] }, true);
	decide("decide-match-among-others", { sessionId: "b", callerSessionId: "a", registry: [reg("a", "agent", "cli", "active"), reg("b", "agent", "cli", "active")] }, true);
	decide("decide-no-session", { registry: [reg("a", "agent", "cli", "active")] }, false);
	decide("decide-caller-itself", { sessionId: "a", callerSessionId: "a", registry: [reg("a", "agent", "cli", "active")] }, false);
	decide("decide-closed", { sessionId: "a", registry: [reg("a", "agent", "cli", "closed")] }, false);
	decide("decide-orchestrator", { sessionId: "a", registry: [reg("a", "orchestrator", "cli", "active")] }, false);
	decide("decide-gone", { sessionId: "a", registry: [reg("a", "agent", "gone", "active")] }, false);
	decide("decide-no-presence", { sessionId: "a", registry: [reg("a", "agent", undefined, "active")] }, false);
	decide("decide-unknown-session", { sessionId: "z", registry: [reg("a", "agent", "cli", "active")] }, false);
	decide("decide-empty-registry", { sessionId: "a", registry: [] }, false);
	decide("decide-empty-session-id", { sessionId: "", registry: [reg("a", "agent", "cli", "active")] }, false);
	decide("decide-empty-session-id-matches-empty-entry", { sessionId: "", registry: [reg("", "agent", "cli", "active")] }, true);
	decide("decide-skips-closed-duplicate", { sessionId: "a", registry: [reg("a", "agent", "cli", "closed"), reg("a", "agent", "cli", "active")] }, true);
	decide("decide-first-match-wins", { sessionId: "a", callerSessionId: "b", registry: [reg("a", "agent", "cli", "active"), reg("a", "agent", "cli", "active")] }, true);
	decide("decide-presence-case-sensitive", { sessionId: "a", registry: [reg("a", "agent", "CLI", "active")] }, false);
	decide("decide-state-case-sensitive", { sessionId: "a", registry: [reg("a", "agent", "cli", "Active")] }, false);
	decide("decide-role-case-sensitive", { sessionId: "a", registry: [reg("a", "Agent", "cli", "active")] }, false);
	decide("decide-session-id-case-sensitive", { sessionId: "A", registry: [reg("a", "agent", "cli", "active")] }, false);
	decide("decide-caller-differs", { sessionId: "a", callerSessionId: "other", registry: [reg("a", "agent", "cli", "active")] }, true);
	decide("decide-caller-and-matching-both-listed", { sessionId: "a", callerSessionId: "a", registry: [reg("a", "agent", "cli", "active"), reg("a", "agent", "cli", "active")] }, false);
	specs.push({ name: "attach-absent", exports: ["session-connect/validateAttachRequest"], input: "null", absent: true });
	return specs;
}

function pwExtSpecs(): Spec[] {
	const P = "pw-ext-credential-format/";
	const specs: Spec[] = [];
	const pat = (name: string, key: string, text: string, expect: boolean) =>
		specs.push({ name, exports: [P + key], input: j(text), expect });
	pat("pw-name-valid", "PW_EXT_CREDENTIAL_NAME", "login", true);
	pat("pw-name-with-punctuation", "PW_EXT_CREDENTIAL_NAME", "a.b_c-d", true);
	pat("pw-name-final-line-feed", "PW_EXT_CREDENTIAL_NAME", "login\n", false);
	pat("pw-name-non-ascii-digit", "PW_EXT_CREDENTIAL_NAME", "a١", false);
	pat("pw-name-leading-non-ascii-digit", "PW_EXT_CREDENTIAL_NAME", "١a", false);
	pat("pw-name-fullwidth-digit", "PW_EXT_CREDENTIAL_NAME", "a\uff11", false);
	pat("pw-name-final-carriage-return-line-feed", "PW_EXT_CREDENTIAL_NAME", "login\r\n", false);
	pat("pw-name-leading-line-feed", "PW_EXT_CREDENTIAL_NAME", "\nlogin", false);
	pat("pw-name-line-separator", "PW_EXT_CREDENTIAL_NAME", "login\u2028", false);
	pat("pw-name-kelvin-sign", "PW_EXT_CREDENTIAL_NAME", "\u212a", false);
	pat("pw-name-uppercase", "PW_EXT_CREDENTIAL_NAME", "Login", false);
	pat("pw-name-leading-dot", "PW_EXT_CREDENTIAL_NAME", ".a", false);
	pat("pw-name-slash", "PW_EXT_CREDENTIAL_NAME", "a/b", false);
	pat("pw-name-empty", "PW_EXT_CREDENTIAL_NAME", "", false);
	pat("pw-name-at-limit", "PW_EXT_CREDENTIAL_NAME", "a".repeat(64), true);
	pat("pw-name-over-limit", "PW_EXT_CREDENTIAL_NAME", "a".repeat(65), false);
	pat("pw-site-valid", "PW_EXT_CREDENTIAL_SITE", "example.org", true);
	pat("pw-site-single-char", "PW_EXT_CREDENTIAL_SITE", "a", true);
	pat("pw-site-final-line-feed", "PW_EXT_CREDENTIAL_SITE", "example.org\n", false);
	pat("pw-site-non-ascii-digit", "PW_EXT_CREDENTIAL_SITE", "example١.org", false);
	pat("pw-site-final-non-ascii-digit", "PW_EXT_CREDENTIAL_SITE", "example.org١", false);
	pat("pw-site-leading-non-ascii-digit", "PW_EXT_CREDENTIAL_SITE", "١example.org", false);
	pat("pw-site-fullwidth-digit", "PW_EXT_CREDENTIAL_SITE", "example.org\uff11", false);
	pat("pw-site-final-carriage-return-line-feed", "PW_EXT_CREDENTIAL_SITE", "example.org\r\n", false);
	pat("pw-site-leading-line-feed", "PW_EXT_CREDENTIAL_SITE", "\nexample.org", false);
	pat("pw-site-trailing-dot", "PW_EXT_CREDENTIAL_SITE", "example.org.", false);
	pat("pw-site-leading-hyphen", "PW_EXT_CREDENTIAL_SITE", "-example.org", false);
	pat("pw-site-underscore", "PW_EXT_CREDENTIAL_SITE", "ex_ample.org", false);
	pat("pw-site-uppercase", "PW_EXT_CREDENTIAL_SITE", "Example.org", false);
	pat("pw-site-empty", "PW_EXT_CREDENTIAL_SITE", "", false);
	pat("pw-site-at-limit", "PW_EXT_CREDENTIAL_SITE", `${"a".repeat(249)}.org`, true);
	pat("pw-site-over-limit", "PW_EXT_CREDENTIAL_SITE", `${"a".repeat(250)}.org`, false);
	const name = (n: string, site: string, nm: string, expect: boolean) =>
		specs.push({ name: n, exports: [P + "pwExtCredentialName"], input: j({ site, name: nm }), expect });
	name("name-valid", "example.org", "login", true);
	name("name-bad-site", "Example.org", "login", false);
	name("name-bad-name", "example.org", "Login", false);
	name("name-final-line-feed", "example.org", "login\n", false);
	name("name-too-long-for-store-name", "a".repeat(120), "n".repeat(10), false);
	const ref = (n: string, text: string, expect: boolean) => specs.push({ name: n, exports: [P + "parsePwExtCredentialRef"], input: j(text), expect });
	ref("ref-valid", "pw/example.org/login", true);
	ref("ref-wrong-prefix", "db/example.org/login", false);
	ref("ref-two-parts", "pw/example.org", false);
	ref("ref-four-parts", "pw/example.org/login/x", false);
	ref("ref-empty", "", false);
	ref("ref-bad-site", "pw/EXAMPLE/login", false);
	ref("ref-bad-name", "pw/example.org/Login", false);
	ref("ref-final-line-feed", "pw/example.org/login\n", false);
	const body = (n: string, key: string, input: Frame, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name: n, exports: [P + key], input: j(input), path: "chat frame", expect, ...extra });
	const store = { token: "store-token-2c77", ...storeBody };
	body("store-valid", "validatePwExtCredentialStore", store, true, { secrets: ["store-token-2c77", storeBody.value] });
	body("store-token-empty", "validatePwExtCredentialStore", { ...store, token: "" }, false, { secrets: [storeBody.value] });
	body("store-request-id-too-long", "validatePwExtCredentialStore", { ...store, requestId: "r".repeat(129) }, false, { secrets: ["store-token-2c77", storeBody.value] });
	body("store-request-id-at-limit", "validatePwExtCredentialStore", { ...store, requestId: "r".repeat(128) }, true, { secrets: ["store-token-2c77", storeBody.value] });
	body("store-site-invalid", "validatePwExtCredentialStore", { ...store, site: "Bad Site" }, false, { secrets: ["store-token-2c77", storeBody.value] });
	body("store-value-empty", "validatePwExtCredentialStore", { ...store, value: "" }, false, { secrets: ["store-token-2c77"] });
	body("store-value-number", "validatePwExtCredentialStore", { ...store, value: 5 }, false, { secrets: ["store-token-2c77"] });
	body("store-meta-secret-key", "validatePwExtCredentialStore", { ...store, meta: { password: "x" } }, false, { secrets: ["store-token-2c77", storeBody.value] });
	body("store-meta-array", "validatePwExtCredentialStore", { ...store, meta: [] }, false, { secrets: ["store-token-2c77", storeBody.value] });
	const stored = { requestId: "r-1", ok: true, name: "pw/example.org/login" };
	body("stored-valid", "validatePwExtCredentialStored", stored, true);
	body("stored-error-valid", "validatePwExtCredentialStored", { requestId: "r-1", ok: false, error: "no" }, true);
	body("stored-request-id-empty", "validatePwExtCredentialStored", { ...stored, requestId: "" }, false);
	body("stored-ok-missing", "validatePwExtCredentialStored", { requestId: "r-1" }, false);
	body("stored-error-empty", "validatePwExtCredentialStored", { ...stored, error: "" }, false);
	body("stored-name-number", "validatePwExtCredentialStored", { ...stored, name: 5 }, false);
	const read = { token: "read-token-6e41", requestId: "r-1", name: "pw/example.org/login", site: "example.org" };
	body("read-valid", "validatePwExtCredentialRead", read, true, { secrets: ["read-token-6e41"] });
	body("read-check-true", "validatePwExtCredentialRead", { ...read, check: true }, true, { secrets: ["read-token-6e41"] });
	body("read-check-false", "validatePwExtCredentialRead", { ...read, check: false }, false, { secrets: ["read-token-6e41"] });
	body("read-name-not-stored", "validatePwExtCredentialRead", { ...read, name: "login" }, false, { secrets: ["read-token-6e41"] });
	body("read-site-invalid", "validatePwExtCredentialRead", { ...read, site: "Bad" }, false, { secrets: ["read-token-6e41"] });
	body("read-request-id-too-long", "validatePwExtCredentialRead", { ...read, requestId: "r".repeat(129) }, false, { secrets: ["read-token-6e41"] });
	const val = { requestId: "r-1", ok: true, value: "value-secret-0a9b" };
	body("value-ok", "validatePwExtCredentialValue", val, true, { secrets: ["value-secret-0a9b"] });
	body("value-checked", "validatePwExtCredentialValue", { requestId: "r-1", ok: true, checked: true }, true);
	body("value-error", "validatePwExtCredentialValue", { requestId: "r-1", ok: false, error: "missing" }, true);
	body("value-ok-with-error", "validatePwExtCredentialValue", { ...val, error: "x" }, false, { secrets: ["value-secret-0a9b"] });
	body("value-checked-with-value", "validatePwExtCredentialValue", { ...val, checked: true }, false, { secrets: ["value-secret-0a9b"] });
	body("value-checked-false", "validatePwExtCredentialValue", { requestId: "r-1", ok: true, checked: false }, false);
	body("value-ok-without-value", "validatePwExtCredentialValue", { requestId: "r-1", ok: true }, false);
	body("value-ok-empty-value", "validatePwExtCredentialValue", { requestId: "r-1", ok: true, value: "" }, false);
	body("value-not-ok-with-value", "validatePwExtCredentialValue", { requestId: "r-1", ok: false, value: "value-secret-0a9b" }, false, { secrets: ["value-secret-0a9b"] });
	body("value-not-ok-without-error", "validatePwExtCredentialValue", { requestId: "r-1", ok: false }, false);
	body("value-ok-missing", "validatePwExtCredentialValue", { requestId: "r-1" }, false);
	return specs;
}

function credentialsCliSpecs(): Spec[] {
	const key = "credentials-format/validateCredentialsCliRequest";
	const specs: Spec[] = [];
	const add = (name: string, request: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [key], input: typeof request === "string" ? request : j(request), expect, ...extra });
	const base = { type: "cli-credentials-request", requestId: "r1" };
	const exec = { bindings: [{ name: "db/pg1", env: "PGPASSWORD" }], argv: ["/bin/true"], cwd: "/tmp", env: { LANG: "C" } };
	const fields7 = ["a", "b", "c", "d", "e", "f", "g"];
	const mac = "0".repeat(64);
	add("cli-set-valid", { ...base, operation: "set", name: "consumer/example", value: "fixture-value", meta: { provider: "example" } }, true);
	add("cli-get-valid", { ...base, operation: "get", name: "Consumer/Example" }, true);
	add("cli-list-valid", { ...base, operation: "list" }, true);
	add("cli-delete-valid", { ...base, operation: "delete", name: "a/b" }, true);
	add("cli-grant-valid", { ...base, operation: "grant", prefix: "interop" }, true);
	add("cli-revoke-valid", { ...base, operation: "revoke", prefix: "interop" }, true);
	add("cli-grant-list-valid", { ...base, operation: "grant-list" }, true);
	add("cli-intake-valid", { ...base, operation: "intake", name: "a/b", meta: { provider: "example" } }, true);
	add("cli-exec-valid", { ...base, operation: "exec", exec }, true);
	add("cli-approval-sign-valid", { ...base, operation: "approval-sign", purpose: "approval", fields: fields7 }, true);
	add("cli-statcache-sign-valid", { ...base, operation: "approval-sign", purpose: "statcache", fields: ["a", "b", "c"] }, true);
	add("cli-approval-verify-valid", { ...base, operation: "approval-verify", purpose: "approval", fields: fields7, mac }, true);
	add("cli-grant-auth-valid", { ...base, operation: "get", name: "a/b", grant: { prefix: "a", token: "fixture-token" } }, true);
	add("cli-protocol-version-valid", { ...base, operation: "list", protocolVersion: 1 }, true);
	add("cli-not-a-record", "[]", false);
	add("cli-null", "null", false);
	add("cli-absent", "null", false, { absent: true });
	add("cli-wrong-type", { type: "other", requestId: "r1", operation: "list" }, false);
	add("cli-unknown-operation", { ...base, operation: "shout" }, false);
	add("cli-missing-operation", { ...base }, false);
	add("cli-unsupported-field", { ...base, operation: "list", name: "a/b" }, false);
	add("cli-request-id-blank", { ...base, requestId: "  ", operation: "list" }, false);
	add("cli-request-id-too-long", { ...base, requestId: "r".repeat(129), operation: "list" }, false);
	add("cli-request-id-number", { ...base, requestId: 5, operation: "list" }, false);
	add("cli-protocol-version-two", { ...base, operation: "list", protocolVersion: 2 }, false);
	add("cli-name-invalid", { ...base, operation: "get", name: "Bad Name" }, false);
	add("cli-name-missing", { ...base, operation: "delete" }, false);
	add("cli-prefix-invalid", { ...base, operation: "grant", prefix: "Bad Prefix" }, false);
	add("cli-set-value-empty", { ...base, operation: "set", name: "a/b", value: "", meta: {} }, false);
	add("cli-set-meta-secret-key", { ...base, operation: "set", name: "a/b", value: "fixture-value", meta: { apiToken: "x" } }, false);
	add("cli-intake-fill-sites", { ...base, operation: "intake", name: "a/b", meta: { fillSites: "example.org" } }, false);
	add("cli-grant-auth-missing-token", { ...base, operation: "get", name: "a/b", grant: { prefix: "a" } }, false);
	add("cli-exec-no-bindings", { ...base, operation: "exec", exec: { ...exec, bindings: [] } }, false);
	add("cli-exec-bad-env-name", { ...base, operation: "exec", exec: { ...exec, bindings: [{ name: "a/b", env: "bad name" }] } }, false);
	add("cli-exec-relative-cwd", { ...base, operation: "exec", exec: { ...exec, cwd: "tmp" } }, false);
	add("cli-exec-empty-argv", { ...base, operation: "exec", exec: { ...exec, argv: [] } }, false);
	add("cli-exec-env-not-string", { ...base, operation: "exec", exec: { ...exec, env: { LANG: 1 } } }, false);
	add("cli-exec-extra-key", { ...base, operation: "exec", exec: { ...exec, shell: true } }, false);
	add("cli-approval-bad-purpose", { ...base, operation: "approval-sign", purpose: "nonsense", fields: [] }, false);
	add("cli-approval-field-count", { ...base, operation: "approval-sign", purpose: "approval", fields: ["a"] }, false);
	add("cli-approval-field-nul", { ...base, operation: "approval-sign", purpose: "statcache", fields: ["a", "b", "c\u0000"] }, false);
	add("cli-approval-verify-bad-mac", { ...base, operation: "approval-verify", purpose: "approval", fields: fields7, mac: "ABC" }, false);
	return specs;
}

function credentialHelperSpecs(): Spec[] {
	const K = "credentials-format/";
	const specs: Spec[] = [];
	const add = (name: string, exp: string, input: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [K + exp], input: j(input), expect, ...extra });
	const grant = (name: string, text: string, expect: boolean) => add(name, "CREDENTIAL_GRANT_PREFIX_PATTERN", text, expect);
	grant("grant-prefix-valid", "interop", true);
	grant("grant-prefix-punctuation", "a.b_c-d", true);
	grant("grant-prefix-at-limit", "a".repeat(64), true);
	grant("grant-prefix-over-limit", "a".repeat(65), false);
	grant("grant-prefix-final-line-feed", "interop\n", false);
	grant("grant-prefix-non-ascii-digit", "interop\u0661", false);
	grant("grant-prefix-fullwidth-digit", "a\uff11", false);
	grant("grant-prefix-leading-line-feed", "\ninterop", false);
	grant("grant-prefix-uppercase", "Interop", false);
	grant("grant-prefix-slash", "a/b", false);
	grant("grant-prefix-leading-dot", ".a", false);
	grant("grant-prefix-empty", "", false);
	const hex = "0123456789abcdef".repeat(4);
	for (const exp of ["APPROVAL_MAC", "APPROVAL_KEY"]) {
		const tag = exp === "APPROVAL_MAC" ? "approval-mac" : "approval-key";
		add(`${tag}-valid`, exp, hex, true);
		add(`${tag}-uppercase`, exp, hex.toUpperCase(), false);
		add(`${tag}-short`, exp, hex.slice(1), false);
		add(`${tag}-long`, exp, `${hex}0`, false);
		add(`${tag}-final-line-feed`, exp, `${hex}\n`, false);
		add(`${tag}-non-hex`, exp, `g${hex.slice(1)}`, false);
		add(`${tag}-fullwidth-digit`, exp, `\uff10${hex.slice(1)}`, false);
		add(`${tag}-empty`, exp, "", false);
	}
	const env = (name: string, text: string, expect: boolean) => add(name, "isInjectionEnvName", text, expect);
	env("injection-loader-prefix", "LD_PRELOAD", true);
	env("injection-loader-prefix-lowercase", "ld_preload", true);
	env("injection-loader-prefix-alone", "LD_", true);
	env("injection-tool-prefix", "GIT_SSH_COMMAND", true);
	env("injection-runtime-prefix", "PYTHONPATH", true);
	env("injection-runtime-prefix-lowercase", "bun_install", true);
	env("injection-exact-path", "PATH", true);
	env("injection-exact-path-lowercase", "path", true);
	env("injection-exact-env", "ENV", true);
	env("injection-exact-node-options", "NODE_OPTIONS", true);
	env("injection-http-proxy", "HTTP_PROXY", true);
	env("injection-https-proxy-lowercase", "https_proxy", true);
	env("injection-path-suffix", "PATHEXT", false);
	env("injection-env-suffix", "ENVIRONMENT", false);
	env("injection-path-final-line-feed", "PATH\n", false);
	env("injection-path-leading-space", " PATH", false);
	env("injection-plain-secret-name", "PGPASSWORD", false);
	env("injection-plain-locale", "LANG", false);
	env("injection-long-s", "\u017fHELLOPTS", false);
	env("injection-dotless-i", "\u0131FS", false);
	env("injection-kelvin", "SSL\u212aEYLOGFILE", false);
	env("injection-empty", "", false);
	const reserved = (name: string, text: string, expect: boolean) => add(name, "isReservedCredentialPrefix", text, expect);
	reserved("reserved-pw", "pw", true);
	reserved("reserved-uppercase", "PW", true);
	reserved("reserved-mixed-case", "Dg", true);
	reserved("reserved-phone-vault", "phone-vault", true);
	reserved("reserved-plural", "extensions", false);
	reserved("reserved-with-slash", "pw/", false);
	reserved("reserved-other", "jobs", false);
	reserved("reserved-empty", "", false);
	const inPrefix = (name: string, credential: string, prefix: string, expect: boolean) =>
		add(name, "credentialNameInPrefix", { name: credential, prefix }, expect);
	inPrefix("in-prefix-valid", "jobs/x", "jobs", true);
	inPrefix("in-prefix-ignores-case", "Jobs/X", "JOBS", true);
	inPrefix("in-prefix-kelvin-folds", "\u212aey/a", "key", true);
	inPrefix("in-prefix-dotted-capital-i-both", "\u0130x/a", "\u0130x", true);
	inPrefix("in-prefix-dotted-capital-i-name-only", "\u0130x/a", "ix", false);
	inPrefix("in-prefix-nested-prefix", "a/b/c", "a/b", true);
	inPrefix("in-prefix-empty-prefix", "/a", "", true);
	inPrefix("in-prefix-no-slash-boundary", "jobsx/a", "jobs", false);
	inPrefix("in-prefix-bare-prefix", "jobs", "jobs", false);
	const sites = (name: string, meta: unknown, expect: boolean) => add(name, "fillSitesOf", meta, expect);
	sites("fill-sites-list", { fillSites: "a.org, b.org" }, true);
	sites("fill-sites-padded", { fillSites: " a.org \t,, \u00a0b.org\ufeff ," }, true);
	sites("fill-sites-unchecked", { fillSites: "Not A Site" }, true);
	sites("fill-sites-absent", {}, false);
	sites("fill-sites-array", { fillSites: ["a.org"] }, false);
	sites("fill-sites-number", { fillSites: 5 }, false);
	sites("fill-sites-empty", { fillSites: "" }, false);
	sites("fill-sites-only-commas", { fillSites: " , ," }, false);
	sites("fill-sites-meta-array", [], false);
	const name = (row: string, input: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		add(row, "validateCredentialName", input, expect, extra);
	name("name-plain", "a/b", true);
	name("name-folds-ascii", "Consumer/Example", true);
	name("name-folds-kelvin", "\u212aey/x", true);
	name("name-at-limit-folded", "A".repeat(128), true);
	name("name-over-limit", "A".repeat(129), false);
	name("name-dotted-capital-i", "\u0130d/x", false);
	name("name-space", "Bad Name", false);
	name("name-final-line-feed", "a/b\n", false);
	name("name-empty", "", false);
	name("name-number", 5, false);
	name("name-absent", null, false, { absent: true });
	const prefix = (row: string, input: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		add(row, "validateCredentialGrantPrefix", input, expect, extra);
	prefix("prefix-plain", "a.b_c-d", true);
	prefix("prefix-folds-ascii", "Interop", true);
	prefix("prefix-folds-kelvin", "\u212aey", true);
	prefix("prefix-at-limit-folded", "A".repeat(64), true);
	prefix("prefix-over-limit", "A".repeat(65), false);
	prefix("prefix-dotted-capital-i", "\u0130", false);
	prefix("prefix-slash", "a/b", false);
	prefix("prefix-final-line-feed", "a\n", false);
	prefix("prefix-number", 5, false);
	prefix("prefix-absent", null, false, { absent: true });
	return specs;
}

function credentialSpecs(): Spec[] {
	const K = "credentials-format/";
	const specs: Spec[] = [];
	const pat = (name: string, text: string, expect: boolean) =>
		specs.push({ name, exports: [K + "CREDENTIAL_NAME_PATTERN"], input: j(text), expect });
	pat("credential-name-valid", "pw/example.org/login", true);
	pat("credential-name-final-line-feed", "pw/example.org/login\n", false);
	pat("credential-name-non-ascii-digit", "pw/example١.org/login", false);
	pat("credential-name-final-non-ascii-digit", "pw/example.org/login١", false);
	pat("credential-name-fullwidth-digit", "pw/example.org/login\uff11", false);
	pat("credential-name-final-carriage-return-line-feed", "pw/example.org/login\r\n", false);
	pat("credential-name-leading-line-feed", "\npw/example.org/login", false);
	pat("credential-name-uppercase", "Pw/x", false);
	pat("credential-name-leading-slash", "/pw", false);
	pat("credential-name-at-limit", "a".repeat(128), true);
	pat("credential-name-over-limit", "a".repeat(129), false);
	pat("credential-name-empty", "", false);
	const meta = (name: string, value: unknown, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [K + "validateCredentialMeta"], input: typeof value === "string" ? value : j(value), expect, ...extra });
	meta("meta-valid-empty", {}, true);
	meta("meta-valid-full", { provider: "p", site: "example.org", createdBy: "u", note: "n", scopes: ["a", "b"], fillSites: "a.org, b.org", expiresAt: "2030-01-05T10:00:00Z", extra: { deep: [1, { ok: true }] } }, true);
	meta("meta-not-object", [], false);
	meta("meta-secret-value-key", { Value: "x" }, false);
	meta("meta-secret-nested-key", { a: { b: { tokenId: "x" } } }, false);
	meta("meta-secret-array-key", { a: [1, { PassWord: "x" }] }, false);
	meta("meta-secret-key-after-clean-array", { list: [[1], [{}], { fine: 1 }], inner: { secretive: 1 } }, false);
	meta("meta-key-with-long-s", { "\u017fecret": 1 }, true);
	meta("meta-key-with-kelvin", { "to\u212aen": 1 }, true);
	meta("meta-provider-number", { provider: 5 }, false);
	meta("meta-note-lone-surrogate", `{"note":"\\ud800"}`, false);
	meta("meta-scopes-string", { scopes: "a" }, false);
	meta("meta-scopes-number-item", { scopes: ["a", 1] }, false);
	meta("meta-fill-sites-empty", { fillSites: "" }, false);
	meta("meta-fill-sites-nine", { fillSites: Array.from({ length: 9 }, (_, i) => `s${i}.org`).join(",") }, false);
	meta("meta-fill-sites-eight", { fillSites: Array.from({ length: 8 }, (_, i) => `s${i}.org`).join(",") }, true);
	meta("meta-fill-sites-uppercase", { fillSites: "A.org" }, false);
	meta("meta-fill-sites-empty-part", { fillSites: "a.org,,b.org" }, false);
	meta("meta-fill-sites-trailing-comma", { fillSites: "a.org," }, false);
	meta("meta-fill-sites-padded", { fillSites: " a.org \t, b.org\u00a0" }, true);
	const expiry = (name: string, text: unknown, expect: boolean) => meta(name, { expiresAt: text }, expect);
	const legacy = (name: string, text: string) =>
		meta(name, { expiresAt: text }, true, { divergence: NATIVE_ISO_ONLY });
	legacy("meta-expires-legacy-month-name", "Jan 5 2030");
	legacy("meta-expires-legacy-slashes", "2030/01/05");
	legacy("meta-expires-legacy-space-time", "2030-01-05 10:00:00");
	legacy("meta-expires-legacy-unpadded", "2030-1-5");
	legacy("meta-expires-legacy-lowercase-t-z", "2030-01-05t10:00:00z");
	legacy("meta-expires-legacy-leading-space", "  2030-01-05");
	legacy("meta-expires-legacy-date-z", "2030-01-05Z");
	legacy("meta-expires-legacy-negative-zero-year", "-000000-01-01");
	legacy("meta-expires-legacy-bare-number", "12345");
	expiry("meta-expires-iso-z", "2030-01-05T10:00:00Z", true);
	expiry("meta-expires-iso-offset", "2030-01-05T10:00:00+01:00", true);
	expiry("meta-expires-iso-compact-offset", "2030-01-05T10:00:00+0100", true);
	expiry("meta-expires-iso-fraction", "2030-01-05T10:00:00.1234Z", true);
	expiry("meta-expires-iso-no-seconds", "2030-01-05T10:00Z", true);
	expiry("meta-expires-iso-local", "2030-01-05T10:00:00", true);
	expiry("meta-expires-date-only", "2030-01-05", true);
	expiry("meta-expires-year-month", "2030-01", true);
	expiry("meta-expires-year", "2030", true);
	expiry("meta-expires-day-31-in-february", "2030-02-31", true);
	expiry("meta-expires-day-32", "2030-02-32", false);
	expiry("meta-expires-month-13", "2030-13-10", false);
	expiry("meta-expires-month-00", "2030-00-10", false);
	expiry("meta-expires-day-00", "2030-01-00", false);
	expiry("meta-expires-hour-24", "2030-01-05T24:00:00Z", true);
	expiry("meta-expires-hour-24-and-one-second", "2030-01-05T24:00:01Z", false);
	expiry("meta-expires-hour-24-tiny-fraction", "2030-01-05T24:00:00.0001Z", false);
	expiry("meta-expires-hour-24-zero-fraction-six-digits", "2030-01-05T24:00:00.000000Z", true);
	expiry("meta-expires-hour-24-half-second", "2030-01-05T24:00:00.5Z", false);
	expiry("meta-expires-minute-60", "2030-01-05T10:60:00Z", false);
	expiry("meta-expires-second-60", "2030-01-05T10:00:60Z", false);
	expiry("meta-expires-offset-24", "2030-01-05T10:00:00+24:00", false);
	expiry("meta-expires-offset-short", "2030-01-05T10:00:00+01", false);
	expiry("meta-expires-comma-fraction", "2030-01-05T10:00:00,5Z", false);
	expiry("meta-expires-fraction-empty", "2030-01-05T10:00:00.Z", false);
	expiry("meta-expires-t-only", "2030-01-05T", false);
	expiry("meta-expires-hour-only", "2030-01-05T10", false);
	expiry("meta-expires-expanded-year", "+002030-01-05", true);
	expiry("meta-expires-negative-expanded-year", "-000001-01-01", true);
	expiry("meta-expires-last-whole-year", "+275759-12-31T23:59:59Z", true);
	expiry("meta-expires-max-time", "+275760-09-13T00:00:00Z", true);
	expiry("meta-expires-max-time-date-only", "+275760-09-13", true);
	expiry("meta-expires-max-time-with-offset", "+275760-09-13T01:00:00+01:00", true);
	expiry("meta-expires-max-time-hour-24", "+275760-09-12T24:00:00Z", true);
	expiry("meta-expires-max-time-fraction", "+275760-09-13T00:00:00.999Z", false);
	expiry("meta-expires-max-time-negative-offset", "+275760-09-13T00:00:00-00:01", false);
	expiry("meta-expires-min-time", "-271821-04-20T00:00:00Z", true);
	expiry("meta-expires-before-min-time", "-271821-04-19T23:59:59Z", false);
	expiry("meta-expires-far-negative-year", "-275759-01-01", false);
	expiry("meta-expires-year-zero-expanded", "+000000-01-01", true);
	expiry("meta-expires-fraction-one-digit-local", "2030-01-05T10:00:00.5", true);
	expiry("meta-expires-past-max-time", "+275760-09-13T00:00:01Z", false);
	expiry("meta-expires-garbage", "abc", false);
	expiry("meta-expires-empty", "", false);
	expiry("meta-expires-number", 5, false);
	const nest = (depth: number): string => `${'{"a":'.repeat(depth)}1${"}".repeat(depth)}`;
	meta("meta-nesting-valid", nest(1000), true);
	meta("meta-nesting-over-byte-limit", nest(1700), false);
	meta("meta-bytes-at-limit", `{"note":"${"a".repeat(8192 - 11)}"}`, true);
	meta("meta-bytes-over-limit", `{"note":"${"a".repeat(8192 - 10)}"}`, false);
	meta("meta-bytes-multibyte-over-limit", `{"note":"${"é".repeat(4096)}"}`, false);
	const value = (name: string, input: string, expect: boolean, extra: Partial<Spec> = {}) =>
		specs.push({ name, exports: [K + "validateCredentialValue"], input, expect, ...extra });
	value("value-valid", j("secret-value-valid-5d3a"), true, { secrets: ["secret-value-valid-5d3a"] });
	value("value-empty", j(""), false);
	value("value-number", "5", false);
	value("value-object-with-secret", j({ value: "secret-value-object-8e2c" }), false, { secrets: ["secret-value-object-8e2c"] });
	value("value-whitespace-only", j("   "), true);
	value("value-at-limit", j("@@PAD@@"), true, { pad: { unit: "a", count: 65536 } });
	value("value-over-limit", j("@@PAD@@"), false, { pad: { unit: "a", count: 65537 } });
	value("value-multibyte-at-limit", j("@@PAD@@"), true, { pad: { unit: "é", count: 32768 } });
	value("value-multibyte-over-limit", j("@@PAD@@"), false, { pad: { unit: "é", count: 32769 } });
	value("value-lone-surrogate", `"\\ud800"`, true);
	value("value-absent", "null", false, { absent: true });
	specs.push(...credentialsCliSpecs());
	specs.push(...credentialHelperSpecs());
	specs.push({ name: "meta-absent", exports: ["credentials-format/validateCredentialMeta"], input: "null", absent: true });
	return specs;
}

function protoSpecs(): Spec[] {
	const K = "proto-format/validateProtoIdentifier";
	const specs: Spec[] = [];
	const id = (name: string, text: unknown, expect: boolean, path?: string) =>
		specs.push({ name, exports: [K], input: j(text), expect, ...(path ? { path } : {}) });
	id("proto-identifier-valid", "abc-DEF_9", true);
	id("proto-identifier-final-line-feed", "abc\n", false);
	id("proto-identifier-non-ascii-digit", "a١", false);
	id("proto-identifier-final-non-ascii-digit", "abc١", false);
	id("proto-identifier-fullwidth-digit", "a\uff11", false);
	id("proto-identifier-final-carriage-return-line-feed", "abc\r\n", false);
	id("proto-identifier-leading-line-feed", "\nabc", false);
	id("proto-identifier-leading-underscore", "_a", false);
	id("proto-identifier-leading-hyphen", "-a", false);
	id("proto-identifier-single", "a", true);
	id("proto-identifier-at-limit", "a".repeat(128), true);
	id("proto-identifier-over-limit", "a".repeat(129), false);
	id("proto-identifier-empty", "", false);
	id("proto-identifier-space", "a b", false);
	id("proto-identifier-number", 5, false);
	id("proto-identifier-custom-path", "bad slug", false, "slug");
	id("proto-identifier-custom-path-valid", "good", true, "slug");
	return specs;
}

function sectioned(file: string, specs: Spec[], autoSecrets = false): Record<string, unknown> {
	const names = new Set<string>();
	const rows = specs.map((spec) => {
		if (names.has(spec.name)) throw new Error(`${file}: duplicate row name ${spec.name}`);
		names.add(spec.name);
		return emitRow(spec, autoSecrets);
	});
	return { rows };
}

function manifestOf(rowFiles: Record<string, Array<Record<string, unknown>>>): Record<string, unknown> {
	const covered = new Map<string, { valid: boolean; invalid: boolean }>();
	for (const rows of Object.values(rowFiles)) {
		for (const row of rows) {
			for (const key of row.exports as string[]) {
				const entry = covered.get(key) ?? { valid: false, invalid: false };
				if (row.valid) entry.valid = true;
				else entry.invalid = true;
				covered.set(key, entry);
			}
		}
	}
	const modules: Record<string, Record<string, Mark>> = {};
	for (const [name, { module, marks }] of Object.entries(REGISTRY)) {
		const out: Record<string, Mark> = {};
		for (const key of Object.keys(module)) {
			const mark = marks[key];
			if (mark === undefined) throw new Error(`${name}/${key} has no mark; add it to the registry of scripts/daemon-wire-fixtures.ts`);
			if (mark.mark === "validator") {
				const seen = covered.get(`${name}/${key}`);
				if (!seen?.valid || !seen.invalid) throw new Error(`${name}/${key} is marked validator but lacks a valid and an invalid fixture`);
				out[key] = { mark: "validator" };
			} else if (mark.mark === "constant") {
				out[key] = { mark: "constant", value: JSON.parse(JSON.stringify(module[key])) };
			} else {
				out[key] = mark;
			}
		}
		for (const key of Object.keys(marks)) {
			if (!(key in module)) throw new Error(`${name}/${key} is marked but the module has no such export`);
		}
		modules[name] = out;
	}
	for (const key of BORROWED) {
		const seen = covered.get(key);
		if (!seen?.valid || !seen.invalid) throw new Error(`${key} is borrowed but lacks a valid and an invalid fixture`);
	}
	return {
		frameTypes: [...(handRules.frameTypes as Set<string>)],
		inboundTypes: [...(handRules.inboundTypes as Set<string>)],
		modules,
	};
}

export function wireFixtureFiles(): Record<string, string> {
	const rowFiles: Record<string, Record<string, unknown>> = {
		assert: sectioned("assert", assertSpecs()),
		"chat-format": sectioned("chat-format", chatFormatSpecs()),
		"credentials-format": sectioned("credentials-format", credentialSpecs()),
		frames: sectioned("frames", frameSpecs(), true),
		"proto-format": sectioned("proto-format", protoSpecs()),
		"pw-ext-credential-format": sectioned("pw-ext-credential-format", pwExtSpecs()),
		"session-connect": sectioned("session-connect", sessionConnectSpecs()),
	};
	const manifest = manifestOf(Object.fromEntries(Object.entries(rowFiles).map(([k, v]) => [k, v.rows as Array<Record<string, unknown>>])));
	const files: Record<string, string> = { "wire/chat/manifest.json": render(manifest) };
	for (const [name, content] of Object.entries(rowFiles)) files[`wire/chat/${name}.json`] = render(content);
	return files;
}

export const wireArea: FixtureArea = {
	name: "wire",
	dirs: ["wire/chat"],
	files: () => wireFixtureFiles(),
};

type PwSpec = {
	name: string;
	exports: string[];
	input: string;
	pad?: { unit: string; count: number };
	path?: string;
	secrets?: string[];
	edge?: string[];
	validator?: string;
	expect?: boolean;
};

const PW_REGISTRY: Record<string, Registered> = {
	"pw-ext-format": {
		module: pwExtFormat,
		marks: {
			PW_EXT_DEFAULT_TIMEOUT_MS: C,
			PW_EXT_FETCH_MAX_BODY_BYTES: C,
			PW_EXT_FETCH_MAX_HEADERS: C,
			PW_EXT_MAX_CALL_ARGS_BYTES: C,
			PW_EXT_MAX_IMAGE_CHARS: C,
			PW_EXT_MAX_KEY_CHARS: C,
			PW_EXT_MAX_PATH_CHARS: C,
			PW_EXT_MAX_STEP_CHARS: C,
			PW_EXT_MAX_TAB_ID: C,
			PW_EXT_MAX_TARGET_BYTES: C,
			PW_EXT_MAX_TEXT_CHARS: C,
			PW_EXT_MAX_TIMEOUT_MS: C,
			PW_EXT_MAX_TOOLS: C,
			PW_EXT_MAX_TOOL_NAME_CHARS: C,
			PW_EXT_MAX_UPLOAD_BYTES: C,
			PW_EXT_MAX_URL_CHARS: C,
			PW_EXT_MAX_VALUE_BYTES: C,
			PW_EXT_MIN_EXTENSION_VERSION: C,
			PW_EXT_MIN_SECRET_CHARS: C,
			PW_EXT_NO_TAB_ERROR: notPorted("the CLI prints this text; the daemon never sends it"),
			PW_EXT_READ_GRANT_VERBS: notPorted("the extension gate and the passkey page read the list; the daemon never checks it"),
			PW_EXT_READ_ONLY_LEAD: notPorted("the extension writes the read-only refusal; the daemon never sends it"),
			PW_EXT_READ_ONLY_TAIL: notPorted("the extension writes the read-only refusal; the daemon never sends it"),
			PW_EXT_READ_VERBS: notPorted("the CLI and the extension read the verb lists; PwExtFormat dispatches on its field table and pw-ext-verbs.json"),
			PW_EXT_STEP_EXTENSION_VERSION: C,
			PW_EXT_UNMASK_DEFAULT_MINUTES: C,
			PW_EXT_UNMASK_MAX_MINUTES: C,
			PW_EXT_DG_SITE_MODES: notPorted("the daemon reads the mode through its dg-site rule; only the Bun side lists it"),
			DG_SITE_BUSY: notPorted("the pw daemon and the extension share this refusal text; the daemon only relays it"),
			dgSiteAnswer: notPorted("the extension builds and the pw daemon compares this answer text; the daemon relays it as text"),
			PW_EXT_DG_VERBS: notPorted("the CLI and the extension read the verb lists; PwExtFormat dispatches on its field table and pw-ext-verbs.json"),
			PW_EXT_WEBMCP_VERBS: notPorted("the CLI and the extension read the verb lists; PwExtFormat dispatches on its field table and pw-ext-verbs.json"),
			PW_EXT_WIRE: V,
			PW_EXT_WRITE_VERBS: notPorted("the CLI and the extension read the verb lists; PwExtFormat dispatches on its field table and pw-ext-verbs.json"),
			isPwExtCliResult: notPorted("the CLI matches its own result frame; the daemon writes the result"),
			isPwExtModuleVerb: V,
			isPwExtSecretTooShort: V,
			isPwExtWebUrl: V,
			pwExtReadGrantCovers: notPorted("the extension gate decides what a read-only site grant covers; the daemon never sends it"),
			pwExtStep: notPorted("re-export of pw-ext-step/pwExtStep; that module holds the rows"),
			requireTabId: notPorted("re-export of pw-ext-limits/requireTabId; that module holds the mark"),
			validatePwExtCliCancel: V,
			validatePwExtCliRequest: V,
			validatePwExtRequest: V,
			validatePwExtRequestId: V,
			validatePwExtResponse: V,
			validatePwExtTimeout: V,
		},
	},
	"pw-ext-step": { module: pwExtStep, marks: { PW_EXT_MAX_STEP_CHARS: C, pwExtStep: V } },
	"pw-ext-network": {
		module: pwExtNetwork,
		marks: {
			PW_EXT_NETWORK_DEFAULT_LIMIT: C,
			PW_EXT_NETWORK_MAX_BODY_CHARS: C,
			PW_EXT_NETWORK_MAX_ENTRIES: C,
			PW_EXT_NETWORK_MAX_FILTER_CHARS: C,
			PW_EXT_NETWORK_MAX_HEADERS: C,
			PW_EXT_NETWORK_MAX_HEADER_VALUE_CHARS: C,
			PW_EXT_NETWORK_MAX_LIMIT: C,
			PW_EXT_NETWORK_MAX_SHAPE_DEPTH: C,
			PW_EXT_NETWORK_MAX_SHAPE_KEYS: C,
			PW_EXT_NETWORK_MAX_SHAPE_NODES: C,
			PW_EXT_NETWORK_MAX_URL_CHARS: C,
			PW_EXT_STORAGE_MAX_KEYS: C,
			formatNetwork: notPorted("the extension formats network output; the daemon forwards the response text"),
			formatStorage: notPorted("the extension formats storage output; the daemon forwards the response text"),
			isSensitiveHeader: notPorted("the extension masks header values before the response leaves the page"),
			looksLikeOpaqueId: notPorted("the extension shapes network URLs before the response leaves the page"),
			looksLikeToken: notPorted("the extension masks storage values before the response leaves the page"),
			maskCredentialFields: notPorted("the extension masks network bodies before the response leaves the page"),
			maskStorageValue: notPorted("the extension masks storage values before the response leaves the page"),
			networkUrlShape: notPorted("the extension shapes network URLs before the response leaves the page"),
			renderNetworkShape: notPorted("the extension formats network output; the daemon forwards the response text"),
			shownContentType: notPorted("the extension formats network output; the daemon forwards the response text"),
			validateNetworkEntries: notPorted("the extension validates its own network buffer"),
			validateStorageResult: notPorted("the extension validates its own storage read"),
		},
	},
	"pw-ext-limits": {
		module: pwExtLimits,
		marks: {
			PW_EXT_MAX_KEY_CHARS: C,
			PW_EXT_MAX_TAB_ID: C,
			PW_EXT_MAX_TARGET_BYTES: C,
			PW_EXT_MAX_VALUE_BYTES: C,
			requireTabId: V,
		},
	},
	"keyboard-keys": {
		module: keyboardKeys,
		marks: {
			KEY_MODIFIERS: C,
			normalizeKey: notPorted("ported as KeyboardKeys.NormalizeKey; a total function with no rejected input, so the keys rows hold its results"),
			parseKeyChord: V,
		},
	},
	"webmcp-format": {
		module: webmcpFormat,
		marks: {
			BUILT_IN_SCRIPTS: notPorted("the extension owns the Web MCP script registry"),
			DG_TOOL_NAME: V,
			WEBMCP_MAX_MATCHES: C,
			WEBMCP_MAX_SCRIPTS: C,
			WEBMCP_ORIGIN_MAX_CHARS: C,
			WEBMCP_SCRIPT_MAX_BYTES: C,
			WEBMCP_SCRIPT_SOURCES: notPorted("the extension owns the Web MCP script registry"),
			WEBMCP_TOOL_AREAS: notPorted("the extension asks for Web MCP approvals"),
			WEBMCP_TOOL_CLASSES: notPorted("the extension asks for Web MCP approvals"),
			approvalAreaOf: notPorted("the extension asks for Web MCP approvals"),
			approvalClassOf: notPorted("the extension asks for Web MCP approvals"),
			isDgToolName: V,
			mailboxToolAllowed: notPorted("the extension gates the mailbox tools"),
			matchesCoverOrigin: notPorted("the extension matches script origins"),
			validateWebMcpScriptRecord: notPorted("the extension validates its own script records"),
		},
	},
	"phi-sites": {
		module: phiSites,
		marks: {
			PHI_HIDDEN: notPorted("the extension prints this text and the snipe run reads it; the daemon has no caller"),
			PHI_SITES_MAX: C,
			isPhiSite: notPorted("the extension matches pages against the site keys; the daemon has no caller"),
			isSiteKey: V,
			phiAddress: notPorted("the extension and local mode cut an address to its origin; the daemon has no caller"),
			phiPageAddress: notPorted("only the extension and the Bun skills decide which address a page counts as; the daemon has no caller"),
			withoutTextDirective: notPorted("the extension and the Bun skills cut the directive before they navigate; the daemon forwards the address as it was given"),
			withoutFinalDots: notPorted("the extension and the Bun skills fold a final dot of a host into the host; the daemon has no caller"),
			phiHostListed: notPorted("only the Bun skills decide if a local browser address is on a listed host; the daemon has no caller"),
			phiCookieDomainListed: notPorted("only the Bun skills filter the cookies of a local browser; the daemon has no caller"),
			phiHostRules: notPorted("only the Bun skills start a local browser, and the flag is theirs; the daemon has no caller"),
			PHI_RULES_MAX_BYTES: notPorted("the config validator of Dg.Core has the same limit, and its own test holds the number"),
			phiRulesTooLong: notPorted("the config validator of Dg.Core counts the same bytes in SiteKey.RuleBytes; the wire has no caller"),
			phiHostsMissing: notPorted("only the Bun skills compare the live list with the list a local browser started with; the daemon has no caller"),
			phiListedHosts: notPorted("only the Bun skills turn the list into host names for a local browser; the daemon has no caller"),
			phiSpellings: notPorted("only the Bun skills list the host strings a local browser sends for a listed host; the daemon has no caller"),
			isBrowserPage: notPorted("only the Bun skills and the local demo check refuse a page of the browser itself; the daemon has no caller"),
			phiSitesDropped: notPorted("the config writers refuse a narrowed list on the Bun side, and the C# config writer has its own rule"),
		},
	},
	"relay-features": {
		module: relayFeatures,
		marks: {
			INBOX_RELAY: slice(12, "the inbox relay entry is ported with the inbox wire"),
			PROTO_RELAY: slice(12, "the proto relay entry is ported with the proto wire"),
			PW_EXT_RELAY: V,
			RELAY_FEATURES: slice(12, "the table gains the inbox and proto entries in the proto and inbox slice"),
		},
	},
	"relay-format": {
		module: relayFormat,
		marks: {
			defineRelayFeature: notPorted("a TS typing helper; RelayFeatures holds the feature table as data"),
			relayFrameTypes: notPorted("ported as the hand switch RelayWire.IsRelayType and RelayWire.IsInbound"),
			relayValidators: notPorted("ported as the hand switch RelayWire.Validate"),
		},
	},
};

const PW_RESULT_EXPORTS = new Set([
	"pw-ext-step/pwExtStep",
	"keyboard-keys/parseKeyChord",
	"keyboard-keys/normalizeKey",
	"pw-ext-format/isPwExtSecretTooShort",
	"pw-ext-format/isPwExtWebUrl",
	"phi-sites/isSiteKey",
	"relay-features/PW_EXT_RELAY",
]);

const PW_CALLED = new Set([
	"pw-ext-format/validatePwExtRequest",
	"pw-ext-format/validatePwExtCliRequest",
	"pw-ext-format/validatePwExtCliCancel",
]);

function runPw(key: string, value: any, spec: PwSpec): Outcome {
	const [moduleName, exportName] = key.split("/") as [string, string];
	const module = PW_REGISTRY[moduleName]?.module as Record<string, any>;
	if (PW_CALLED.has(key)) return attempt(() => module[exportName](value, ...(spec.path === undefined ? [] : [spec.path])));
	switch (key) {
		case "pw-ext-step/pwExtStep":
			return attempt(() => pwExtStep.pwExtStep(value));
		case "keyboard-keys/parseKeyChord": {
			const chord = keyboardKeys.parseKeyChord(value);
			return { ok: chord !== undefined, result: chord ?? null };
		}
		case "keyboard-keys/normalizeKey":
			return { ok: true, result: keyboardKeys.normalizeKey(value) };
		case "pw-ext-format/isPwExtSecretTooShort":
		case "pw-ext-format/isPwExtWebUrl":
		case "phi-sites/isSiteKey":
			return predicate(module[exportName](value));
		case "relay-features/PW_EXT_RELAY": {
			const { name, frames, inbound } = relayFeatures.PW_EXT_RELAY;
			return { ok: true, result: { name, frames, inbound } };
		}
		default:
			if (module === undefined || !(exportName in module)) throw new Error(`no pw-ext runner case for ${key}`);
			return { ok: true, result: JSON.parse(JSON.stringify(module[exportName])) };
	}
}

function runRelay(spec: PwSpec, value: any): Outcome {
	if (spec.validator === "chat-frame") return attempt(() => chatFrame.validateChatFrame(value));
	if (spec.validator === "cli-request:pw-ext") return attempt(() => relayFeatures.PW_EXT_RELAY.validateCliRequest(value));
	if (spec.validator === "cli-cancel:pw-ext") return attempt(() => relayFeatures.PW_EXT_RELAY.validateCliCancel(value));
	throw new Error(`${spec.name}: no relay validator ${String(spec.validator)}`);
}

const PAYLOAD_KEYS = ["value", "body", "headers", "args", "text"];

function payloadStrings(value: unknown, inPayload = false): string[] {
	if (typeof value === "string") return inPayload ? [value] : [];
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, inner]) => payloadStrings(inner, inPayload || PAYLOAD_KEYS.includes(key)));
}

function carriesPayload(value: unknown): boolean {
	return typeof value === "object" && value !== null
		? Object.entries(value).some(([key, inner]) => (PAYLOAD_KEYS.includes(key) && inner !== undefined) || carriesPayload(inner))
		: false;
}

function emitPwRow(spec: PwSpec, relay: boolean): Record<string, unknown> {
	const text = spec.pad ? spec.input.replaceAll("@@PAD@@", spec.pad.unit.repeat(spec.pad.count)) : spec.input;
	const parsed = JSON.parse(text);
	const outcome = relay ? runRelay(spec, parsed) : runPw(spec.exports[0] as string, parsed, spec);
	const row: Record<string, unknown> = { name: spec.name };
	if (spec.validator !== undefined) row.validator = spec.validator;
	row.exports = spec.exports;
	row.input = spec.input;
	if (spec.pad) row.pad = spec.pad;
	if (spec.path !== undefined) row.path = spec.path;
	row.valid = outcome.ok;
	if (!outcome.ok && outcome.error !== undefined) row.error = outcome.error;
	if (!relay && PW_RESULT_EXPORTS.has(spec.exports[0] as string)) row.result = outcome.result;
	if (!relay && CONSTANT_EXPORTS.includes(spec.exports[0] as string)) row.result = outcome.result;
	if (spec.expect !== undefined && spec.expect !== outcome.ok)
		throw new Error(`${spec.name}: expected valid=${spec.expect} but Bun said ${outcome.ok} (${String(outcome.error)})`);
	let secrets = spec.secrets ?? [];
	if (secrets.length === 0 && !outcome.ok && carriesPayload(parsed)) {
		secrets = [...new Set(payloadStrings(parsed).filter((secret) => secret.length >= 6))];
		if (secrets.length === 0) throw new Error(`${spec.name}: an invalid row with a payload field needs a string secret of 6 or more characters`);
	}
	for (const secret of secrets) {
		if (typeof row.error === "string" && row.error.includes(secret)) throw new Error(`${spec.name}: the error text holds a secret`);
	}
	if (secrets.length > 0) row.secrets = secrets;
	if (spec.edge) row.edge = spec.edge;
	return row;
}

const REQUEST = "pw-ext-format/validatePwExtRequest";
const CLI_REQUEST = "pw-ext-format/validatePwExtCliRequest";
const CLI_CANCEL = "pw-ext-format/validatePwExtCliCancel";
const MODULE_VERB = "pw-ext-format/isPwExtModuleVerb";
const TAB_ID = "pw-ext-limits/requireTabId";

type VerbData = { verbs: string[] };
const moduleVerbs = (): string[] => Object.values(pwExtVerbs as Record<string, VerbData>).flatMap(({ verbs }) => verbs);

function requestSpecs(): PwSpec[] {
	const specs: PwSpec[] = [];
	const isModule = (verb: unknown) => typeof verb === "string" && moduleVerbs().includes(verb);
	const req = (name: string, request: Record<string, unknown>, expect: boolean, extra: Partial<PwSpec> = {}) => {
		const exports = [REQUEST];
		if (isModule(request.verb)) exports.push(MODULE_VERB);
		if ("tabId" in request) exports.push(TAB_ID);
		specs.push({ name, exports: [...exports, ...(extra.exports ?? [])], input: j(request), expect, ...omitExports(extra) });
	};
	const raw = (name: string, input: string, expect: boolean, extra: Partial<PwSpec> = {}) =>
		specs.push({ name, exports: [REQUEST, ...(extra.exports ?? [])], input, expect, ...omitExports(extra) });

	req("check", { verb: "check", target: "#agree" }, true);
	req("check-target-missing", { verb: "check" }, false);
	req("uncheck", { verb: "uncheck", target: "#a", tabId: 3 }, true);
	req("uncheck-tab-id-negative", { verb: "uncheck", target: "#a", tabId: -1 }, false);
	req("type", { verb: "type", text: "hello there", submit: true, trusted: true }, true);
	req("type-submit-false", { verb: "type", text: "type-secret-5520", submit: false }, false);
	req("type-text-blank", { verb: "type", text: "   " }, false, { secrets: ["   "] });
	req("keydown", { verb: "keydown", key: "Shift" }, true);
	req("keydown-chord", { verb: "keydown", key: "Shift+a" }, false);
	req("keyup", { verb: "keyup", key: "a" }, true);
	req("keyup-key-empty", { verb: "keyup", key: "" }, false);
	req("go-back", { verb: "go-back" }, true);
	req("go-back-tab-id-string", { verb: "go-back", tabId: "1" }, false);
	req("go-forward", { verb: "go-forward", tabId: 7 }, true);
	req("go-forward-unknown-field", { verb: "go-forward", extra: 1 }, false);
	req("reload", { verb: "reload", tabId: 2147483647 }, true);
	req("reload-tab-id-over-max", { verb: "reload", tabId: 2147483648 }, false);
	raw("reload-tab-id-null", `{"verb":"reload","tabId":null}`, false, { edge: ["null-is-not-absent"], exports: [MODULE_VERB, TAB_ID] });
	req("eval", { verb: "eval", expression: "document.title" }, true);
	req("eval-expression-blank", { verb: "eval", expression: "   " }, false);
	raw("eval-expression-at-limit", `{"verb":"eval","expression":"@@PAD@@"}`, true, { pad: { unit: "é", count: 8192 }, edge: ["byte-limit-at"], exports: [MODULE_VERB] });
	raw("eval-expression-one-over", `{"verb":"eval","expression":"a@@PAD@@"}`, false, { pad: { unit: "é", count: 8192 }, edge: ["byte-limit-one-over"], exports: [MODULE_VERB] });
	req("tab-select", { verb: "tab-select", tabId: 2 }, true);
	req("tab-select-tab-id-missing", { verb: "tab-select" }, false);
	req("resize", { verb: "resize", width: 200, height: 10000 }, true);
	req("resize-width-below-min", { verb: "resize", width: 199, height: 400 }, false);
	raw("resize-one-point-zero", `{"verb":"resize","width":800.0,"height":600.0,"tabId":1.0}`, true, { edge: ["number-1-point-0"], exports: [MODULE_VERB, TAB_ID] });
	req("resize-fraction", { verb: "resize", width: 800.5, height: 600 }, false);
	req("hover", { verb: "hover", target: "getByText('Save')" }, true);
	req("hover-target-missing", { verb: "hover" }, false);
	req("dblclick-at", { verb: "dblclick", trusted: true, at: [10, 20] }, true);
	req("dblclick-at-without-trusted", { verb: "dblclick", at: [1, 2] }, false);
	req("dblclick-at-with-target", { verb: "dblclick", trusted: true, at: [1, 2], target: "#a" }, false);
	req("dblclick-at-out-of-range", { verb: "dblclick", trusted: true, at: [1, 100001] }, false);
	req("drag", { verb: "drag", target: "#a", to: "#b" }, true);
	req("drag-to-missing", { verb: "drag", target: "#a" }, false);
	req("mousedown", { verb: "mousedown", button: "left" }, true);
	req("mousedown-bad-button", { verb: "mousedown", button: "side" }, false);
	req("mouseup", { verb: "mouseup" }, true);
	req("mouseup-unknown-field", { verb: "mouseup", x: 1 }, false);
	req("mousemove", { verb: "mousemove", x: 0, y: 100000 }, true);
	req("mousemove-over-max", { verb: "mousemove", x: 0, y: 100001 }, false);
	req("mousewheel", { verb: "mousewheel", dx: -100000, dy: 5, target: "#list" }, true);
	req("mousewheel-dx-string", { verb: "mousewheel", dx: "1", dy: 0 }, false);
	req("mousewheel-trusted-false", { verb: "mousewheel", dx: 1, dy: 0, trusted: false }, false);
	req("localstorage-set", { verb: "localstorage-set", key: "theme", value: "dark" }, true);
	req("localstorage-set-key-empty", { verb: "localstorage-set", key: "", value: "stored-secret-1188" }, false);
	req("localstorage-delete", { verb: "localstorage-delete", key: "theme" }, true);
	req("localstorage-delete-with-value", { verb: "localstorage-delete", key: "t", value: "del-secret-2231" }, false);
	req("localstorage-clear", { verb: "localstorage-clear" }, true);
	req("localstorage-clear-with-key", { verb: "localstorage-clear", key: "x" }, false);
	raw("sessionstorage-set-at-limit", `{"verb":"sessionstorage-set","key":"k","value":"sess-secret-77@@PAD@@"}`, true, {
		pad: { unit: "é", count: 2041 },
		edge: ["byte-limit-at"],
		exports: [MODULE_VERB],
	});
	raw("sessionstorage-set-one-over", `{"verb":"sessionstorage-set","key":"k","value":"sess-secret-77@@PAD@@a"}`, false, {
		pad: { unit: "é", count: 2041 },
		edge: ["byte-limit-one-over"],
		secrets: ["sess-secret-77"],
		exports: [MODULE_VERB],
	});
	req("sessionstorage-delete", { verb: "sessionstorage-delete", key: "k", tabId: 0 }, true);
	req("sessionstorage-delete-key-missing", { verb: "sessionstorage-delete" }, false);
	req("sessionstorage-clear", { verb: "sessionstorage-clear" }, true);
	req("sessionstorage-clear-with-value", { verb: "sessionstorage-clear", value: "clr-secret-3341" }, false);
	req("storage-key-too-long", { verb: "localstorage-delete", key: "k".repeat(513) }, false);

	req("current", { verb: "current" }, true);
	req("snapshot", { verb: "snapshot", tabId: 4 }, true);
	req("snapshot-with-step", { verb: "snapshot", step: "Reading the page" }, true);
	req("snapshot-step-blank", { verb: "snapshot", step: " " }, false);
	req("snapshot-step-too-long", { verb: "snapshot", step: "s".repeat(81) }, false);
	req("screenshot", { verb: "screenshot" }, true);
	req("selection", { verb: "selection" }, true);
	req("console", { verb: "console" }, true);
	req("tabs", { verb: "tabs" }, true);
	req("tabs-with-tab-id", { verb: "tabs", tabId: 1 }, false);
	req("open", { verb: "open", url: "https://example.org/a" }, true);
	req("open-not-web", { verb: "open", url: "chrome://settings" }, false);
	req("open-url-too-long", { verb: "open", url: `https://example.org/${"a".repeat(2030)}` }, false);
	req("open-url-missing", { verb: "open" }, false);
	req("open-arabic-host", { verb: "open", url: "https://\u0645\u062b\u0627\u0644.\u0625\u062e\u062a\u0628\u0627\u0631/a" }, true);
	req("open-arabic-punycode-host", { verb: "open", url: "https://xn--mgbh0fb.xn--kgbechtv/a" }, true);
	req("open-punycode-overflow-host", { verb: "open", url: "http://xn--k316146o/" }, false);
	req("new", { verb: "new" }, true);
	req("new-with-url", { verb: "new", url: "http://localhost:8080/" }, true);
	req("new-with-tab-id", { verb: "new", tabId: 3 }, false);
	raw("select-one-point-zero", `{"verb":"select","tabId":1.0}`, true, { edge: ["number-1-point-0"], exports: [TAB_ID] });
	req("select-tab-id-missing", { verb: "select" }, false);
	req("close", { verb: "close", tabId: 9 }, true);
	req("close-group", { verb: "close", group: true }, true);
	req("close-group-false", { verb: "close", group: false }, false);
	req("close-group-with-tab-id", { verb: "close", group: true, tabId: 2 }, false);
	req("click", { verb: "click", target: "#submit" }, true);
	req("click-at", { verb: "click", trusted: true, at: [5, 5] }, true);
	req("click-target-missing", { verb: "click" }, false);
	raw("click-target-at-limit", `{"verb":"click","target":"@@PAD@@"}`, true, { pad: { unit: "é", count: 256 }, edge: ["byte-limit-at"] });
	raw("click-target-one-over", `{"verb":"click","target":"@@PAD@@a"}`, false, { pad: { unit: "é", count: 256 }, edge: ["byte-limit-one-over"] });
	raw("click-target-feff", `{"verb":"click","target":"\\ufeff"}`, false, { edge: ["u-feff"] });
	raw("click-target-u-0085", `{"verb":"click","target":"\\u0085"}`, true, { edge: ["u-0085"] });
	req("count", { verb: "count", target: "li" }, true);
	req("count-target-number", { verb: "count", target: 5 }, false);
	req("fill", { verb: "fill", target: "#q", value: "search text" }, true);
	req("fill-secret", { verb: "fill", target: "#pw", value: "hunter2-secret", secret: true }, true);
	req("fill-secret-false", { verb: "fill", target: "#pw", value: "fill-secret-9921", secret: false }, false);
	req("fill-credential", { verb: "fill", target: "#pw", credential: "pw/example.org/login" }, true);
	req("fill-credential-bad", { verb: "fill", target: "#pw", credential: "example.org/login" }, false);
	req("fill-credential-with-value", { verb: "fill", target: "#pw", credential: "pw/example.org/login", value: "cred-secret-4471" }, false);
	raw("fill-value-at-limit", `{"verb":"fill","target":"#a","value":"@@PAD@@"}`, true, { pad: { unit: "a", count: 4096 }, edge: ["byte-limit-at"] });
	raw("fill-value-one-over", `{"verb":"fill","target":"#a","value":"fill-secret-77@@PAD@@"}`, false, {
		pad: { unit: "a", count: 4083 },
		edge: ["byte-limit-one-over"],
		secrets: ["fill-secret-77"],
	});
	raw("fill-value-lone-surrogate", `{"verb":"fill","target":"#a","value":"lone-secret-3\\ud800"}`, false, { secrets: ["lone-secret-3"] });
	req("press", { verb: "press", key: "Shift+Tab" }, true);
	req("press-bad-chord", { verb: "press", key: "Hyper+a" }, false);
	req("unmask", { verb: "unmask", minutes: 15 }, true);
	req("unmask-off", { verb: "unmask", off: true }, true);
	req("unmask-minutes-over", { verb: "unmask", minutes: 61 }, false);
	req("unmask-off-with-minutes", { verb: "unmask", off: true, minutes: 5 }, false);
	req("trusted", { verb: "trusted", off: true }, true);
	req("trusted-without-off", { verb: "trusted" }, false);
	req("pick", { verb: "pick", target: "select#size", value: "large" }, true);
	req("pick-value-empty", { verb: "pick", target: "select#size", value: "", trusted: true }, false, { secrets: ["select#size"] });
	req(
		"upload",
		{
			verb: "upload",
			target: "input[type=file]",
			assetId: "0123abcd-0123-4abc-8def-0123456789ab",
			fileName: "report.pdf",
			fileSize: 1024,
			fileType: "application/pdf",
			filePath: "/tmp/report.pdf",
		},
		true,
	);
	req(
		"upload-bad-file-name",
		{
			verb: "upload",
			target: "input",
			assetId: "0123abcd-0123-4abc-8def-0123456789ab",
			fileName: "a/b.pdf",
			fileSize: 1,
			fileType: "application/pdf",
			filePath: "/tmp/b.pdf",
		},
		false,
	);
	req(
		"upload-size-over",
		{
			verb: "upload",
			target: "input",
			assetId: "0123abcd-0123-4abc-8def-0123456789ab",
			fileName: "big.bin",
			fileSize: 26214401,
			fileType: "application/octet-stream",
			filePath: "/tmp/big.bin",
		},
		false,
	);
	req("upload-bad-asset-id", { verb: "upload", target: "input", assetId: "0123ABCD-0123-4abc-8def-0123456789ab" }, false);
	req("tools", { verb: "tools" }, true);
	req("call", { verb: "call", tool: "search", args: { q: "call-secret-0001" } }, true, { secrets: ["call-secret-0001"] });
	req("call-args-array", { verb: "call", tool: "search", args: ["call-secret-6610"] }, false);
	req("call-args-too-big", { verb: "call", tool: "search", args: { k: `args-secret-4412${"z".repeat(16384)}` } }, false, { secrets: ["args-secret-4412"] });
	req("call-tool-too-long", { verb: "call", tool: "t".repeat(129), args: { q: "tool-arg-secret-1" } }, false);
	const WEBMCP = ["webmcp-format/isDgToolName", "webmcp-format/DG_TOOL_NAME"];
	for (const [prefix, verb, tool, exports] of [
		["call", "call", "search", []],
		["webmcp-call", "webmcp-call", "dg_x_y", WEBMCP],
	] as const) {
		const head = `{"verb":"${verb}","tool":"${tool}","args":`;
		raw(`${prefix}-args-at-limit`, `${head}{"k":"args-secret-0101@@PAD@@"}}`, true, {
			pad: { unit: "a", count: 16360 },
			edge: ["byte-limit-at"],
			secrets: ["args-secret-0101"],
			exports: [...exports],
		});
		raw(`${prefix}-args-one-over`, `${head}{"k":"args-secret-0101@@PAD@@"}}`, false, {
			pad: { unit: "a", count: 16361 },
			edge: ["byte-limit-one-over"],
			secrets: ["args-secret-0101"],
			exports: [...exports],
		});
		raw(`${prefix}-args-duplicate-key-shrinks-under-limit`, `${head}{"k":"@@PAD@@","k":"args-secret-0202"}}`, true, {
			pad: { unit: "b", count: 20000 },
			edge: ["duplicate-key-first-position-last-value"],
			secrets: ["args-secret-0202"],
			exports: [...exports],
		});
		raw(`${prefix}-args-white-space-shrinks-under-limit`, `${head}{"k":"args-secret-0303"@@PAD@@}}`, true, {
			pad: { unit: " ", count: 20000 },
			secrets: ["args-secret-0303"],
			exports: [...exports],
		});
	}
	req("webmcp-tools", { verb: "webmcp-tools" }, true);
	req("webmcp-tools-with-tab-id", { verb: "webmcp-tools", tabId: 1 }, false);
	req("webmcp-call", { verb: "webmcp-call", tool: "dg_mail_search", args: { q: "mcp-secret-0002" } }, true, {
		exports: ["webmcp-format/isDgToolName", "webmcp-format/DG_TOOL_NAME"],
		secrets: ["mcp-secret-0002"],
	});
	req("webmcp-call-not-dg-tool", { verb: "webmcp-call", tool: "dg_mail", args: { q: "mcp-arg-secret-2" } }, false, {
		exports: ["webmcp-format/isDgToolName", "webmcp-format/DG_TOOL_NAME"],
	});
	req("webmcp-call-final-line-feed", { verb: "webmcp-call", tool: "dg_mail_search\n", args: { q: "mcp-arg-secret-3" } }, false, { edge: ["pattern-final-line-feed"] });
	req("dialog", { verb: "dialog", answer: "accept", text: "yes" }, true);
	req("dialog-text-with-dismiss", { verb: "dialog", answer: "dismiss", text: "dialog-secret-7" }, false);
	req("dialog-bad-answer", { verb: "dialog", answer: "maybe" }, false);
	req("network", { verb: "network", filter: "api", limit: 200, since: 9007199254740991, values: true }, true);
	req("network-since-2-pow-53", { verb: "network", since: 9007199254740992 }, false, { edge: ["number-2-pow-53"] });
	req("network-since-clear", { verb: "network", since: "clear" }, true);
	req("network-clear-with-limit", { verb: "network", since: "clear", limit: 5 }, false);
	req("network-limit-zero", { verb: "network", limit: 0 }, false);
	req("storage", { verb: "storage", area: "local", key: "theme", values: true }, true);
	req("storage-keys-only-with-key", { verb: "storage", keysOnly: true, key: "x" }, false);
	req("storage-bad-area", { verb: "storage", area: "cookie" }, false);
	req(
		"fetch",
		{
			verb: "fetch",
			url: "/api/items",
			method: "POST",
			body: "{}",
			contentType: "application/json; charset=utf-8",
			headers: [["X-Token", "abc"]],
			auth: "page",
			values: true,
		},
		true,
	);
	req("fetch-absolute", { verb: "fetch", url: "https://api.example.org/v1" }, true);
	req("fetch-arabic-host", { verb: "fetch", url: "https://\u0645\u062b\u0627\u0644.\u0625\u062e\u062a\u0628\u0627\u0631/v1" }, true);
	req("fetch-body-with-get", { verb: "fetch", url: "/x", method: "GET", body: "body-secret-7731" }, false);
	req("fetch-method-lower", { verb: "fetch", url: "/x", method: "post" }, false);
	req("fetch-method-final-line-feed", { verb: "fetch", url: "/x", method: "POST\n" }, false, { edge: ["pattern-final-line-feed"] });
	req("fetch-header-name-final-line-feed", { verb: "fetch", url: "/x", headers: [["X-Token\n", "hdr-secret-2201"]] }, false, {
		edge: ["pattern-final-line-feed"],
	});
	req("fetch-header-pair-short", { verb: "fetch", url: "/x", headers: [["X-Token"]] }, false, { secrets: ["X-Token"] });
	req("fetch-bad-url", { verb: "fetch", url: "ftp://x" }, false);
	req("fetch-content-type-bad", { verb: "fetch", url: "/x", contentType: "json" }, false);
	raw("fetch-header-lone-surrogate-at-limit", `{"verb":"fetch","url":"/x","headers":[["X-A","\\ud800hdr-secret-9@@PAD@@"]]}`, true, {
		pad: { unit: "a", count: 4081 },
		edge: ["lone-surrogate-three-bytes", "byte-limit-at"],
	});
	raw("fetch-header-lone-surrogate-one-over", `{"verb":"fetch","url":"/x","headers":[["X-A","\\ud800hdr-secret-9@@PAD@@"]]}`, false, {
		pad: { unit: "a", count: 4082 },
		edge: ["lone-surrogate-three-bytes", "byte-limit-one-over"],
		secrets: ["hdr-secret-9"],
	});
	raw("fetch-body-at-limit", `{"verb":"fetch","url":"/x","method":"PUT","body":"@@PAD@@"}`, true, { pad: { unit: "é", count: 8192 } });
	raw("fetch-body-one-over", `{"verb":"fetch","url":"/x","method":"PUT","body":"body-secret-5@@PAD@@"}`, false, {
		pad: { unit: "é", count: 8186 },
		secrets: ["body-secret-5"],
	});
	req("credential", { verb: "credential", name: "api", source: "header", key: "Authorization", path: "auth.token" }, true);
	req("credential-path-final-line-feed", { verb: "credential", name: "api", source: "local", key: "k", path: "auth.token\n" }, false, {
		edge: ["pattern-final-line-feed"],
	});
	req("credential-path-arabic-indic-digit", { verb: "credential", name: "api", source: "local", key: "k", path: "token١" }, false, {
		edge: ["arabic-indic-digits"],
	});
	req("credential-name-arabic-indic-digit", { verb: "credential", name: "api١", source: "cookie", key: "sid" }, false, {
		edge: ["arabic-indic-digits"],
	});
	const dgSite = { verb: "dg-site", url: "https://ehr.example.org", session: "default", id: "0123456789abcdef", instance: 1, mode: "ask" };
	req("dg-site-ask", dgSite, true);
	req("dg-site-login", { ...dgSite, mode: "login", site: "https://portal.example.org" }, true);
	req("dg-site-alive", { verb: "dg-site", session: "default", mode: "alive" }, true);
	req("dg-site-alive-with-url", { verb: "dg-site", session: "default", mode: "alive", url: "https://ehr.example.org" }, false);
	req("dg-site-mode-unknown", { ...dgSite, mode: "grant" }, false);
	req("dg-site-mode-missing", { verb: "dg-site", session: "default" }, false);
	req("dg-site-session-bad", { ...dgSite, session: "../x" }, false);
	req("dg-site-url-not-a-site-key", { ...dgSite, url: "https://ehr.example.org/path" }, false);
	req("dg-site-id-short", { ...dgSite, id: "abc" }, false);
	req("dg-site-instance-negative", { ...dgSite, instance: -1 }, false);
	req("dg-site-instance-fraction", { ...dgSite, instance: 1.5 }, false);
	req("dg-site-login-without-site", { ...dgSite, mode: "login" }, false);
	req("dg-site-ask-with-site", { ...dgSite, site: "https://portal.example.org" }, false);
	req("dg-site-extra-member", { ...dgSite, tabId: 1 }, false);
	req("credential-header-key-bad", { verb: "credential", name: "api", source: "header", key: "Bad Header" }, false);
	req("credential-bad-source", { verb: "credential", name: "api", source: "env", key: "k" }, false);

	raw("integer-like-keys-before-unknown-key", `{"verb":"snapshot","zzz":1,"10":1,"2":1}`, false, { edge: ["integer-like-keys-before-unknown-key"] });
	raw("integer-like-keys-in-module-verb", `{"verb":"reload","zzz":1,"7":1}`, false, {
		edge: ["integer-like-keys-before-unknown-key"],
		exports: [MODULE_VERB],
	});
	raw("duplicate-key-first-position-last-value", `{"verb":"snapshot","y":1,"x":2,"y":3,"verb":"reload"}`, false, {
		edge: ["duplicate-key-first-position-last-value"],
		exports: [MODULE_VERB],
	});
	raw("duplicate-key-last-value-valid", `{"verb":"reload","tabId":"x","tabId":3}`, true, { edge: ["duplicate-key-first-position-last-value"], exports: [MODULE_VERB, TAB_ID] });
	raw("tab-id-null", `{"verb":"current","tabId":null}`, false, { edge: ["null-is-not-absent"], exports: [TAB_ID] });
	raw("tab-id-1e400", `{"verb":"current","tabId":1e400}`, false, { edge: ["number-1e400"], exports: [TAB_ID] });
	raw("pointer-coord-1e400", `{"verb":"mousemove","x":1e400,"y":0}`, false, { edge: ["number-1e400"], exports: [MODULE_VERB] });
	raw("tab-id-2-pow-53", `{"verb":"current","tabId":9007199254740992}`, false, { edge: ["number-2-pow-53"], exports: [TAB_ID] });
	raw("unmask-minutes-1-point-0", `{"verb":"unmask","minutes":1.0}`, true, { edge: ["number-1-point-0"] });
	req("unknown-verb", { verb: "bogus" }, false, { exports: ["pw-ext-step/pwExtStep"] });
	req("verb-missing", { tabId: 1 }, false);
	req("not-an-object", [] as unknown as Record<string, unknown>, false);
	raw("verb-array-of-a-hand-verb", `{"verb":["snapshot"]}`, true);
	raw("verb-number", `{"verb":5}`, false);
	req("phi-sites", { verb: "snapshot", phiSites: ["https://ehr.example.org", "http://localhost:8080", "http://[::1]:8443"] }, true);
	req("phi-sites-arabic-punycode", { verb: "snapshot", phiSites: ["https://xn--mgbh0fb.xn--kgbechtv"] }, true);
	req("phi-sites-arabic-unicode", { verb: "snapshot", phiSites: ["https://\u0645\u062b\u0627\u0644.\u0625\u062e\u062a\u0628\u0627\u0631"] }, false);
	req("phi-sites-not-a-key", { verb: "snapshot", phiSites: ["ehr.example.org"] }, false);
	req("phi-sites-not-a-list", { verb: "snapshot", phiSites: "https://a.org" }, false);
	req("phi-sites-too-many", { verb: "snapshot", phiSites: Array.from({ length: 257 }, (_, i) => `https://s${i}.org`) }, false);
	req("phi-sites-module-verb", { verb: "reload", phiSites: ["https://a.org"], step: "Reloading" }, true);
	req("phi-sites-after-verb-error", { verb: "reload", phiSites: ["bad"], tabId: -1 }, false);

	const cli = (name: string, frame: Record<string, unknown>, expect: boolean, extra: Partial<PwSpec> = {}) =>
		specs.push({
			name,
			exports: [CLI_REQUEST, "pw-ext-format/validatePwExtRequestId", "pw-ext-format/validatePwExtTimeout", ...(extra.exports ?? [])],
			input: j(frame),
			expect,
			...omitExports(extra),
		});
	const cliFrame = { type: "cli-pw-ext-request", requestId: "req-1", request: { verb: "snapshot" }, timeoutMs: 30000, protocolVersion: 1 };
	cli("cli-request", cliFrame, true);
	cli("cli-request-no-timeout", omit(cliFrame, "timeoutMs"), true);
	cli("cli-request-timeout-zero", { ...cliFrame, timeoutMs: 0 }, false);
	cli("cli-request-timeout-over", { ...cliFrame, timeoutMs: 300001 }, false);
	cli("cli-request-timeout-fraction", { ...cliFrame, timeoutMs: 1.5 }, false);
	cli("cli-request-wrong-type", { ...cliFrame, type: "cli-pw-ext-cancel" }, false);
	cli("cli-request-unknown-field", { ...cliFrame, extra: true }, false);
	cli("cli-request-request-id-too-long", { ...cliFrame, requestId: "r".repeat(129) }, false);
	cli("cli-request-request-id-empty", { ...cliFrame, requestId: "" }, false);
	cli("cli-request-inner-invalid", { ...cliFrame, request: { verb: "fill", target: "#a", value: "inner-secret-8812", secret: "yes" } }, false);
	cli("cli-request-inner-unknown", { ...cliFrame, request: { verb: "type", text: "text-secret-5520", unknown: true } }, false);
	const cancel = (name: string, frame: Record<string, unknown>, expect: boolean) =>
		specs.push({ name, exports: [CLI_CANCEL, "pw-ext-format/validatePwExtRequestId"], input: j(frame), expect });
	cancel("cli-cancel", { type: "cli-pw-ext-cancel", requestId: "req-1", protocolVersion: 1 }, true);
	cancel("cli-cancel-unknown-field", { type: "cli-pw-ext-cancel", requestId: "req-1", extra: 1 }, false);
	cancel("cli-cancel-wrong-type", { type: "cli-pw-ext-request", requestId: "req-1" }, false);
	cancel("cli-cancel-request-id-missing", { type: "cli-pw-ext-cancel" }, false);
	return specs;
}

function omitExports(extra: Partial<PwSpec>): Partial<PwSpec> {
	const { exports: _exports, ...rest } = extra;
	return rest;
}

function stepSpecs(): PwSpec[] {
	const K = "pw-ext-step/pwExtStep";
	const specs: PwSpec[] = [];
	const step = (name: string, request: Record<string, unknown>) => specs.push({ name, exports: [K], input: j(request), expect: true });
	const labeled: Record<string, Record<string, unknown>> = {
		hover: { verb: "hover", target: "getByText('Save draft')" },
		dblclick: { verb: "dblclick", trusted: true, at: [1, 2] },
		type: { verb: "type", text: "never shown", target: 'getByLabel("  Email​ address ")' },
		check: { verb: "check", target: "#agree" },
		uncheck: { verb: "uncheck", target: 'getByTitle("Newsletter\u0085")' },
	};
	for (const verb of moduleVerbs()) step(`step-${verb}`, labeled[verb] ?? { verb });
	for (const verb of [
		"current",
		"snapshot",
		"screenshot",
		"selection",
		"console",
		"tools",
		"tabs",
		"count",
		"network",
		"storage",
		"press",
		"upload",
		"call",
		"select",
		"unmask",
		"dialog",
		"fetch",
		"credential",
		"trusted",
		"pick",
		"webmcp-tools",
		"webmcp-call",
	])
		step(`step-${verb}`, { verb });
	step("step-open-host", { verb: "open", url: "https://Example.org:8443/a" });
	step("step-open-default-port", { verb: "open", url: "http://example.org:80/a" });
	step("step-new-no-url", { verb: "new" });
	step("step-new-host", { verb: "new", url: "https://bücher.example/" });
	step("step-close", { verb: "close", tabId: 1 });
	step("step-close-group", { verb: "close", group: true });
	step("step-click-label", { verb: "click", target: "getByAltText( 'Logo' )" });
	step("step-click-at", { verb: "click", trusted: true, at: [3, 4] });
	step("step-click-plain-target", { verb: "click", target: "#submit" });
	step("step-click-unclosed-quote", { verb: "click", target: "getByText('Save" });
	step("step-click-feff-label", { verb: "click", target: "getByText('﻿﻿')" });
	step("step-fill-label", { verb: "fill", target: "getByPlaceholder(\"Search\nthe\tsite\")", value: "never shown" });
	step("step-click-long-label", { verb: "click", target: `getByText('${"Long label ".repeat(10)}')` });
	return specs;
}

function keySpecs(): PwSpec[] {
	const P = "keyboard-keys/parseKeyChord";
	const N = "keyboard-keys/normalizeKey";
	const specs: PwSpec[] = [];
	const chord = (name: string, text: string, expect: boolean) => specs.push({ name, exports: [P], input: j(text), expect });
	chord("chord-enter", "Enter", true);
	chord("chord-shift-tab", "Shift+Tab", true);
	chord("chord-control-a", "Control+a", true);
	chord("chord-control-shift-f5", "Control+Shift+F5", true);
	chord("chord-modifier-alone", "Shift", true);
	chord("chord-plus", "+", true);
	chord("chord-shift-plus", "Shift++", true);
	chord("chord-double-plus", "++", false);
	chord("chord-trailing-plus", "Shift+", false);
	chord("chord-empty", "", false);
	chord("chord-unknown-key", "Foo", false);
	chord("chord-unknown-modifier", "Hyper+a", false);
	chord("chord-duplicate-modifier", "Shift+Shift+a", false);
	chord("chord-modifier-repeated-as-key", "Shift+Shift", false);
	chord("chord-two-plain-keys", "a+b", false);
	chord("chord-astral", "\u{1F600}", true);
	chord("chord-combining", "é", false);
	chord("chord-lower-case-named", "enter", false);
	chord("chord-at-length-limit", `${"Shift+".repeat(10)}abcd`, false);
	chord("chord-over-length-limit", `Shift+${"x".repeat(59)}`, false);
	const normal = (name: string, text: string) => specs.push({ name, exports: [N], input: j(text), expect: true });
	normal("normalize-enter", "enter");
	normal("normalize-shift-tab", "shift+tab");
	normal("normalize-single", "a");
	normal("normalize-upper", "BACKSPACE");
	normal("normalize-function", "f12");
	normal("normalize-unknown", "hyper+x");
	normal("normalize-kelvin", "bacKspace");
	normal("normalize-dotted-capital-i", "İnsert");
	return specs;
}

function predicateSpecs(): PwSpec[] {
	const S = "pw-ext-format/isPwExtSecretTooShort";
	const W = "pw-ext-format/isPwExtWebUrl";
	const specs: PwSpec[] = [];
	const short = (name: string, text: string, edge?: string[]) => specs.push({ name, exports: [S], input: j(text), ...(edge ? { edge } : {}) });
	short("secret-short", "abc");
	short("secret-four", "abcd");
	short("secret-space-run", "a    b");
	short("secret-feff-run", "ab﻿﻿c", ["u-feff"]);
	short("secret-u-0085", "a\u0085b", ["u-0085"]);
	short("secret-line-separators", "a  \nb");
	short("secret-lone-surrogate", "ab\ud800c");
	const web = (name: string, text: string, edge?: string[]) => specs.push({ name, exports: [W], input: j(text), ...(edge ? { edge } : {}) });
	web("web-https", "https://example.org/a");
	web("web-http-ip", "http://127.0.0.1:8080/");
	web("web-ftp", "ftp://example.org/");
	web("web-chrome", "chrome://extensions");
	web("web-relative", "/a/b");
	web("web-uppercase", "HTTPS://EXAMPLE.ORG");
	web("web-bad-port", "http://example.org:99999/");
	web("web-numeric-last-label", "http://a.1/");
	web("web-arabic-indic-port", "http://example.org:٨٠/", ["arabic-indic-digits"]);
	return specs;
}

function siteSpecs(): PwSpec[] {
	const K = "phi-sites/isSiteKey";
	const specs: PwSpec[] = [];
	const site = (name: string, text: string, edge?: string[]) => specs.push({ name, exports: [K], input: j(text), ...(edge ? { edge } : {}) });
	site("site-https", "https://ehr.example.org");
	site("site-http-port", "http://localhost:8080");
	site("site-ipv6", "http://[::1]:8443");
	site("site-trailing-slash", "https://ehr.example.org/");
	site("site-uppercase", "https://EHR.example.org");
	site("site-default-port", "https://ehr.example.org:443");
	site("site-port-zero", "http://example.org:0");
	site("site-empty-label", "https://a..org");
	site("site-hyphen-label", "https://-a.org");
	site("site-no-scheme", "ehr.example.org");
	site("site-final-line-feed", "https://a.org\n", ["pattern-final-line-feed"]);
	site("site-arabic-indic-digit", "https://a١.org", ["arabic-indic-digits"]);
	site("site-numeric-host", "http://127.1");
	site("site-ip", "http://127.0.0.1");
	site("site-ftp", "ftp://a.org");
	site("site-trailing-dot", "https://a.org.");
	site("site-arabic-punycode", "https://xn--mgbh0fb.xn--kgbechtv");
	site("site-arabic-punycode-port", "http://xn--mgbh0fb:8080");
	site("site-arabic-unicode-host", "https://\u0645\u062b\u0627\u0644.\u0625\u062e\u062a\u0628\u0627\u0631", ["non-ascii-host"]);
	site("site-arabic-punycode-overflow", "http://xn--k316146o");
	site("site-punycode-compat-mapped-letter", "http://xn--hba.com");
	return specs;
}

const CONSTANT_EXPORTS = [
	"pw-ext-limits/PW_EXT_MAX_TARGET_BYTES",
	"pw-ext-limits/PW_EXT_MAX_VALUE_BYTES",
	"pw-ext-limits/PW_EXT_MAX_KEY_CHARS",
	"pw-ext-limits/PW_EXT_MAX_TAB_ID",
	"pw-ext-step/PW_EXT_MAX_STEP_CHARS",
	"pw-ext-format/PW_EXT_MIN_EXTENSION_VERSION",
	"pw-ext-format/PW_EXT_STEP_EXTENSION_VERSION",
	"pw-ext-format/PW_EXT_DEFAULT_TIMEOUT_MS",
	"pw-ext-format/PW_EXT_MAX_TIMEOUT_MS",
	"pw-ext-format/PW_EXT_MAX_TEXT_CHARS",
	"pw-ext-format/PW_EXT_MAX_IMAGE_CHARS",
	"pw-ext-format/PW_EXT_MAX_URL_CHARS",
	"pw-ext-format/PW_EXT_MAX_UPLOAD_BYTES",
	"pw-ext-format/PW_EXT_MAX_CALL_ARGS_BYTES",
	"pw-ext-format/PW_EXT_MAX_TOOL_NAME_CHARS",
	"pw-ext-format/PW_EXT_UNMASK_MAX_MINUTES",
	"pw-ext-format/PW_EXT_UNMASK_DEFAULT_MINUTES",
	"pw-ext-format/PW_EXT_MIN_SECRET_CHARS",
	"pw-ext-format/PW_EXT_FETCH_MAX_BODY_BYTES",
	"pw-ext-format/PW_EXT_FETCH_MAX_HEADERS",
	"pw-ext-format/PW_EXT_MAX_PATH_CHARS",
	"pw-ext-format/PW_EXT_MAX_TOOLS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_ENTRIES",
	"pw-ext-network/PW_EXT_NETWORK_DEFAULT_LIMIT",
	"pw-ext-network/PW_EXT_NETWORK_MAX_LIMIT",
	"pw-ext-network/PW_EXT_NETWORK_MAX_FILTER_CHARS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_URL_CHARS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_HEADERS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_HEADER_VALUE_CHARS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_BODY_CHARS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_DEPTH",
	"pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_KEYS",
	"pw-ext-network/PW_EXT_NETWORK_MAX_SHAPE_NODES",
	"pw-ext-network/PW_EXT_STORAGE_MAX_KEYS",
	"webmcp-format/WEBMCP_SCRIPT_MAX_BYTES",
	"webmcp-format/WEBMCP_MAX_SCRIPTS",
	"webmcp-format/WEBMCP_MAX_MATCHES",
	"webmcp-format/WEBMCP_ORIGIN_MAX_CHARS",
	"phi-sites/PHI_SITES_MAX",
	"relay-features/PW_EXT_RELAY",
];

function constantSpecs(): PwSpec[] {
	return CONSTANT_EXPORTS.map((key) => ({ name: key.replace("/", "-").toLowerCase(), exports: [key], input: "null", expect: true }));
}

const RELAY_EXPORTS = ["relay-features/PW_EXT_RELAY", "pw-ext-format/PW_EXT_WIRE"];

function relaySpecs(): PwSpec[] {
	const specs: PwSpec[] = [];
	const frame = (name: string, value: Record<string, unknown>, expect: boolean, extra: Partial<PwSpec> = {}) =>
		specs.push({
			name,
			validator: "chat-frame",
			exports: [...RELAY_EXPORTS, ...(extra.exports ?? [])],
			input: j(value),
			expect,
			...omitExports(extra),
		});
	const envelope = { sessionId: "s-1", protocolVersion: 1 };
	const request = { ...envelope, type: "pw-ext-browser-request", requestId: "req-1", request: { verb: "snapshot" }, timeoutMs: 30000 };
	const cancelFrame = { ...envelope, type: "pw-ext-browser-cancel", requestId: "req-1" };
	const result = { ...envelope, type: "pw-ext-browser-result", token: "t-1", requestId: "req-1", ok: true, data: { text: "page text" } };
	const failed = { ...envelope, type: "pw-ext-browser-result", token: "t-1", requestId: "req-1", ok: false, error: "no tab" };
	const RESPONSE = ["pw-ext-format/validatePwExtResponse"];
	frame("browser-request", request, true);
	frame("browser-request-with-step-and-sites", { ...request, request: { verb: "reload", step: "Reloading the page", phiSites: ["https://a.org"] } }, true);
	frame("browser-request-with-token", { ...request, token: "tok-relay-req-77" }, false, { secrets: ["tok-relay-req-77"] });
	frame("browser-request-timeout-zero", { ...request, timeoutMs: 0 }, false);
	frame("browser-request-timeout-missing", omit(request, "timeoutMs"), false);
	frame("browser-request-unknown-field", { ...request, extra: 1 }, false);
	frame("browser-request-bad-verb", { ...request, request: { verb: "bogus" } }, false);
	frame("browser-request-inner-unknown", { ...request, request: { verb: "fill", target: "#a", value: "relay-fill-secret-2", zzz: 1 } }, false);
	frame("browser-request-session-missing", omit(request, "sessionId"), false);
	frame("browser-cancel", cancelFrame, true);
	frame("browser-cancel-unknown-field", { ...cancelFrame, reason: "x" }, false);
	frame("browser-cancel-request-id-long", { ...cancelFrame, requestId: "r".repeat(129) }, false);
	frame("browser-result-ok", result, true, { exports: RESPONSE });
	frame("browser-result-error", failed, true, { exports: RESPONSE });
	frame(
		"browser-result-image-and-tools",
		{
			...result,
			data: {
				text: "shot",
				image: "data:image/png;base64,iVBORw0KGgo=",
				tools: [{ name: "search", description: "Search the page", title: "Search", inputSchema: "{}" }],
			},
		},
		true,
		{ exports: RESPONSE },
	);
	frame("browser-result-ok-without-data", omit(result, "data"), false, { exports: RESPONSE });
	frame("browser-result-ok-with-error", { ...result, error: "x" }, false, { exports: RESPONSE });
	frame("browser-result-failed-with-data", { ...failed, data: { text: "failed-data-secret-3" } }, false, { exports: RESPONSE });
	frame("browser-result-error-empty", { ...failed, error: " " }, false);
	frame("browser-result-error-too-long", { ...failed, error: "e".repeat(2049) }, false);
	frame("browser-result-ok-not-boolean", { ...result, ok: "true" }, false);
	frame("browser-result-token-missing", omit(result, "token"), false);
	frame("browser-result-unknown-field", { ...failed, extra: 1 }, false);
	frame("browser-result-data-unknown-field", { ...result, data: { text: "data-secret-6612", html: "<p>" } }, false, { exports: RESPONSE });
	frame("browser-result-image-not-data-url", { ...result, data: { text: "img-secret-0045", image: "https://x/y.png" } }, false, { exports: RESPONSE });
	frame("browser-result-image-gif", { ...result, data: { text: "img-secret-0046", image: "data:image/gif;base64,R0lGOD==" } }, false, {
		exports: RESPONSE,
	});
	frame(
		"browser-result-tool-unknown-key",
		{ ...result, data: { text: "tool-secret-1101", tools: [{ name: "a", description: "d", extra: 1 }] } },
		false,
		{ exports: RESPONSE },
	);
	frame("browser-result-text-lone-surrogate", { ...result, data: { text: "text-secret-\ud800" } }, false, {
		exports: RESPONSE,
		secrets: ["text-secret-"],
		edge: ["lone-surrogate-three-bytes"],
	});
	frame("browser-result-text-u-0085", { ...result, data: { text: "\u0085" } }, true, { exports: RESPONSE, edge: ["u-0085"] });
	frame("browser-result-error-feff", { ...failed, error: "﻿" }, false, { edge: ["u-feff"] });
	frame("browser-request-timeout-1-point-0", { ...request, timeoutMs: 1 }, true, { edge: ["number-1-point-0"] });
	specs[specs.length - 1]!.input = specs[specs.length - 1]!.input.replace('"timeoutMs":1', '"timeoutMs":1.0');
	frame("browser-request-timeout-1e400", request, false, { edge: ["number-1e400"] });
	specs[specs.length - 1]!.input = specs[specs.length - 1]!.input.replace('"timeoutMs":30000', '"timeoutMs":1e400');
	const cli = (name: string, kind: "cli-request:pw-ext" | "cli-cancel:pw-ext", value: Record<string, unknown>, expect: boolean) =>
		specs.push({
			name,
			validator: kind,
			exports: [...RELAY_EXPORTS, kind === "cli-request:pw-ext" ? CLI_REQUEST : CLI_CANCEL],
			input: j(value),
			expect,
		});
	const cliRequest = { type: "cli-pw-ext-request", requestId: "req-1", request: { verb: "snapshot" }, timeoutMs: 30000, protocolVersion: 1 };
	cli("cli-request", "cli-request:pw-ext", cliRequest, true);
	cli("cli-request-fill-secret", "cli-request:pw-ext", { ...cliRequest, request: { verb: "fill", target: "#pw", value: "cli-secret-5500", secret: true } }, true);
	cli("cli-request-fill-bad-secret-flag", "cli-request:pw-ext", { ...cliRequest, request: { verb: "fill", target: "#pw", value: "cli-secret-5501", secret: 1 } }, false);
	cli("cli-request-session-id-field", "cli-request:pw-ext", { ...cliRequest, sessionId: "s-1" }, false);
	cli("cli-cancel", "cli-cancel:pw-ext", { type: "cli-pw-ext-cancel", requestId: "req-1" }, true);
	cli("cli-cancel-timeout-field", "cli-cancel:pw-ext", { type: "cli-pw-ext-cancel", requestId: "req-1", timeoutMs: 1 }, false);
	return specs;
}

function pwSectioned(file: string, specs: PwSpec[], relay = false): { rows: Array<Record<string, unknown>> } {
	const names = new Set<string>();
	return {
		rows: specs.map((spec) => {
			if (names.has(spec.name)) throw new Error(`${file}: duplicate row name ${spec.name}`);
			names.add(spec.name);
			return emitPwRow(spec, relay);
		}),
	};
}

function pwManifest(rows: Array<Record<string, unknown>>): Record<string, unknown> {
	const covered = new Map<string, { valid: boolean; invalid: boolean }>();
	for (const row of rows) {
		for (const key of row.exports as string[]) {
			const entry = covered.get(key) ?? { valid: false, invalid: false };
			if (row.valid) entry.valid = true;
			else entry.invalid = true;
			covered.set(key, entry);
		}
	}
	const modules: Record<string, Record<string, Mark>> = {};
	for (const [name, { module, marks }] of Object.entries(PW_REGISTRY)) {
		const out: Record<string, Mark> = {};
		for (const key of Object.keys(module)) {
			const mark = marks[key];
			if (mark === undefined) throw new Error(`${name}/${key} has no mark; add it to PW_REGISTRY of scripts/daemon-wire-fixtures.ts`);
			if (mark.mark === "validator") {
				const seen = covered.get(`${name}/${key}`);
				if (!seen?.valid || !seen.invalid) throw new Error(`${name}/${key} is marked validator but lacks a valid and an invalid fixture`);
				out[key] = { mark: "validator" };
			} else if (mark.mark === "constant") {
				out[key] = { mark: "constant", value: JSON.parse(JSON.stringify(module[key])) };
			} else out[key] = mark;
		}
		for (const key of Object.keys(marks)) if (!(key in module)) throw new Error(`${name}/${key} is marked but the module has no such export`);
		modules[name] = out;
	}
	return { modules };
}

function requireVerbCoverage(requests: Array<Record<string, unknown>>, steps: Array<Record<string, unknown>>): void {
	const verbOf = (row: Record<string, unknown>): unknown => {
		const text = row.pad ? (row.input as string).replaceAll("@@PAD@@", "") : (row.input as string);
		return (JSON.parse(text) as { verb?: unknown } | null)?.verb;
	};
	for (const verb of moduleVerbs()) {
		if (!requests.some((row) => row.valid && verbOf(row) === verb)) throw new Error(`pw-ext-verbs.json verb ${verb} has no valid request fixture`);
		if (!requests.some((row) => !row.valid && verbOf(row) === verb)) throw new Error(`pw-ext-verbs.json verb ${verb} has no invalid request fixture`);
		if (steps.filter((row) => verbOf(row) === verb).length !== 1) throw new Error(`pw-ext-verbs.json verb ${verb} needs exactly one step fixture`);
	}
}

export function pwExtFixtureFiles(): Record<string, string> {
	const files = {
		constants: pwSectioned("constants", constantSpecs()),
		keys: pwSectioned("keys", keySpecs()),
		predicates: pwSectioned("predicates", predicateSpecs()),
		requests: pwSectioned("requests", requestSpecs()),
		sites: pwSectioned("sites", siteSpecs()),
		steps: pwSectioned("steps", stepSpecs()),
	};
	requireVerbCoverage(files.requests.rows, files.steps.rows);
	const relayRows = pwSectioned("pw-ext-frames", relaySpecs(), true).rows;
	const out: Record<string, string> = {
		"wire/pw-ext/manifest.json": render(pwManifest([...Object.values(files).flatMap(({ rows }) => rows), ...relayRows])),
	};
	for (const [name, content] of Object.entries(files)) out[`wire/pw-ext/${name}.json`] = render(content);
	return out;
}

export function relayFixtureFiles(): Record<string, string> {
	return { "wire/relay/pw-ext-frames.json": render(pwSectioned("pw-ext-frames", relaySpecs(), true)) };
}

type UrlSpec = { name: string; input: string; edge?: string[]; divergence?: "refuses" | "differs" };

const URL_SPECS: UrlSpec[] = [
	{ name: "uppercase-host", input: "HTTP://Example.COM/a", edge: ["uppercase-host"] },
	{ name: "uppercase-host-trailing-dot", input: "http://EXAMPLE.com./", edge: ["uppercase-host"] },
	{ name: "non-ascii-host", input: "http://bücher.example/x", edge: ["non-ascii-host"] },
	{ name: "non-ascii-host-uppercase", input: "http://BÜCHER.example/", edge: ["non-ascii-host", "uppercase-host"] },
	{ name: "non-ascii-host-greek", input: "https://αβγ.gr/", edge: ["non-ascii-host"] },
	{ name: "non-ascii-host-cjk", input: "https://日本.jp/", edge: ["non-ascii-host"] },
	{ name: "non-ascii-host-sharp-s", input: "http://faß.de/", edge: ["non-ascii-host"] },
	{ name: "punycode-host", input: "http://xn--bcher-kva.example/", edge: ["non-ascii-host"] },
	{ name: "default-port-https", input: "https://example.com:443/p", edge: ["default-port"] },
	{ name: "default-port-http", input: "http://example.com:80/", edge: ["default-port"] },
	{ name: "default-port-leading-zeros", input: "http://a.com:0080/", edge: ["default-port"] },
	{ name: "port-zero", input: "http://example.com:0/", edge: ["port-zero"] },
	{ name: "port-max", input: "http://example.com:65535/" },
	{ name: "port-over-max", input: "http://example.com:99999/" },
	{ name: "port-empty", input: "http://a.com:/" },
	{ name: "port-non-digit", input: "http://a.com:8o/" },
	{ name: "ipv6-host", input: "http://[::1]:8080/a", edge: ["ipv6-host"] },
	{ name: "ipv6-host-uppercase", input: "http://[2001:DB8::1]/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-compressed", input: "http://[0:0:0:0:0:0:0:1]/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-longest-zero-run", input: "http://[1:0:0:2:0:0:0:3]/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-ipv4-tail", input: "http://[::ffff:1.2.3.4]/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-default-port", input: "http://[::1]:80/", edge: ["ipv6-host", "default-port"] },
	{ name: "ipv6-host-unclosed", input: "http://[::1/", edge: ["ipv6-host"] },
	{ name: "ipv4-host", input: "http://127.0.0.1:8080/" },
	{ name: "ipv4-short", input: "http://127.1/" },
	{ name: "ipv4-hex", input: "http://0x7f.1/" },
	{ name: "ipv4-five-parts", input: "http://1.2.3.4.5/" },
	{ name: "ipv4-part-over", input: "http://1.2.3.256/" },
	{ name: "numeric-last-label", input: "http://a.1/" },
	{ name: "percent-encoded-path", input: "https://example.com/a%2fb%41/c d?q=1 2#frag", edge: ["percent-encoded-path", "fragment"] },
	{ name: "percent-encoded-tilde", input: "http://example.com/%7Efoo", edge: ["percent-encoded-path"] },
	{ name: "percent-non-ascii-path", input: "http://a.com/é?é", edge: ["percent-encoded-path"] },
	{ name: "percent-encode-set-path", input: 'http://a.com/^`{}|"<>~ x', edge: ["percent-encoded-path"] },
	{ name: "percent-encode-set-query", input: "http://a.com/?^`{}|\"'<>~ x", edge: ["percent-encoded-path"] },
	{ name: "percent-host", input: "http://ex%41mple.com/", edge: ["percent-encoded-path"] },
	{ name: "space-in-path", input: "https://example.com/a b?x=y z", edge: ["percent-encoded-path"] },
	{ name: "dot-segments", input: "https://example.com/a/./b/../c", edge: ["dot-segments"] },
	{ name: "dot-segments-above-root", input: "https://example.com/a/../../b", edge: ["dot-segments"] },
	{ name: "dot-segments-encoded", input: "http://a.com/%2e/b/%2E%2e/c", edge: ["dot-segments"] },
	{ name: "dot-segment-final", input: "http://a.com/b/.", edge: ["dot-segments"] },
	{ name: "fragment-only", input: "https://example.com/#frag", edge: ["fragment"] },
	{ name: "fragment-after-query", input: "http://user@a.com:8080/p?q#f", edge: ["fragment"] },
	{ name: "no-path", input: "https://EXAMPLE.com:8443", edge: ["uppercase-host"] },
	{ name: "query-without-path", input: "http://a.com?b" },
	{ name: "userinfo", input: "http://u:p@a.com/" },
	{ name: "empty-userinfo", input: "http://@a.com/" },
	{ name: "backslashes", input: "http:\\\\a.com\\b\\c" },
	{ name: "no-slashes", input: "http:example.com" },
	{ name: "tab-in-host", input: "http://a\tb.com/" },
	{ name: "surrounding-spaces", input: "  http://a.com/  " },
	{ name: "space-in-host", input: "http://exa mple.com/" },
	{ name: "caret-in-host", input: "http://a^b/" },
	{ name: "underscore-in-host", input: "http://a_b/" },
	{ name: "empty-host", input: "http://" },
	{ name: "empty-input", input: "" },
	{ name: "not-a-url", input: "not a url" },
	{ name: "ipv6-host-trailing-garbage", input: "http://[::1]x/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-two-compressions", input: "http://[1::2::3]/", edge: ["ipv6-host"] },
	{ name: "ipv6-host-ipv4-only", input: "http://[::1.2.3.4]/", edge: ["ipv6-host"] },
	{ name: "userinfo-without-host", input: "http://a:b@/" },
	{ name: "userinfo-with-port", input: "http://u@a.com:8080" },
	{ name: "port-leading-zeros", input: "http://ExAmPle.Com:08080/", edge: ["uppercase-host"] },
	{ name: "empty-query", input: "http://a.com/?" },
	{ name: "ipv4-hex-empty", input: "http://0x/" },
	{ name: "ipv4-octal-bad-digit", input: "http://09/" },
	{ name: "ipv4-fullwidth-digits", input: "http://\uff11\uff12\uff17.0.0.1/", edge: ["non-ascii-host"] },
	{ name: "soft-hyphen-host", input: "http://ex\u00adample.com/", edge: ["non-ascii-host"] },
	{ name: "ideographic-full-stop", input: "http://a\u3002com/", edge: ["non-ascii-host"] },
	{ name: "fullwidth-host", input: "http://\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45.com/", edge: ["non-ascii-host"] },
	{ name: "feff-host", input: "http://\ufeffa.com/", edge: ["non-ascii-host"] },
	{ name: "feff-path", input: "https://a.com/\ufeff", edge: ["percent-encoded-path"] },
	{ name: "u-0085-path", input: "https://a.com/\u0085", edge: ["percent-encoded-path"] },
	{ name: "punycode-empty", input: "http://xn--/" },
	{ name: "punycode-bad", input: "http://xn--a.com/" },
	{ name: "percent-in-host", input: "http://a%zz.com/" },
	{ name: "asterisk-host", input: "http://a*b/" },
	{ name: "zero-host", input: "http://0/" },
	{ name: "ipv4-max-number", input: "http://4294967295/" },
	{ name: "ipv4-over-max-number", input: "http://4294967296/" },
	{ name: "idna-hebrew", input: "https://שלום.co.il/", edge: ["non-ascii-host"] },
	{ name: "idna-hebrew-point-after-letter", input: "http://אְ/", edge: ["non-ascii-host"] },
	{ name: "idna-hebrew-leading-point", input: "http://ְa/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic", input: "https://مثال.إختبار/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-punycode", input: "https://xn--mgbh0fb.xn--kgbechtv/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-tatweel", input: "http://بـب/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-indic-digits", input: "http://ب١٢/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-mixed-digit-kinds", input: "http://ب۱٢/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-ascii-digit-end", input: "http://مثال1/", edge: ["non-ascii-host"] },
	{ name: "idna-bidi-latin-then-arabic", input: "http://aمثال/", edge: ["non-ascii-host"] },
	{ name: "idna-bidi-digit-label", input: "http://1.ب/", edge: ["non-ascii-host"] },
	{ name: "idna-bidi-latin-label", input: "http://a.מבחן/", edge: ["non-ascii-host"] },
	{ name: "idna-bidi-latin-tatweel", input: "http://aـ/", edge: ["non-ascii-host"] },
	{ name: "idna-syriac", input: "http://ܐܒ/", edge: ["non-ascii-host"] },
	{ name: "idna-syriac-mark", input: "http://ܐܑ/", edge: ["non-ascii-host"] },
	{ name: "idna-thaana", input: "http://ހށ/", edge: ["non-ascii-host"] },
	{ name: "idna-nko", input: "http://ߊ/", edge: ["non-ascii-host"] },
	{ name: "idna-thai", input: "http://ไทย.com/", edge: ["non-ascii-host"] },
	{ name: "idna-cjk-compatibility-valid", input: "http://﨎/", edge: ["non-ascii-host"] },
	{ name: "idna-hebrew-presentation-mark", input: "http://אﬞ/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-ligature-symbol", input: "http://a﷽/", edge: ["non-ascii-host"] },
	{ name: "idna-combining-half-mark", input: "http://a︠/", edge: ["non-ascii-host"] },
	{ name: "idna-small-form-disallowed", input: "http://ﹰ/", edge: ["non-ascii-host"] },
	{ name: "idna-zero-width-joiner", input: "http://a‍b/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-overflow", input: "http://xn--k316146o/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-overflow-wrapping-delta", input: "http://xn--x416146o/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-overflow-above-max-scalar", input: "http://xn--en32g/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-overflow-int-max-scalar", input: "http://xn--8016146o/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-surrogate-scalar", input: "http://xn--ib9b/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-overflow-in-second-label", input: "http://a.xn--k316146o/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-tatweel-between-latin", input: "https://a\u0640b.com/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-punycode-label-decoded", input: "http://xn--mgbh0fb/", edge: ["non-ascii-host"] },
	{ name: "idna-arabic-host-uppercase-ascii-tld", input: "https://\u0645\u062b\u0627\u0644.COM/", edge: ["non-ascii-host", "uppercase-host"] },
	{ name: "idna-thai-label", input: "http://\u0e44\u0e17\u0e22/", edge: ["non-ascii-host"] },
	{ name: "idna-hebrew-label", input: "http://\u05e9\u05dc\u05d5\u05dd/", edge: ["non-ascii-host"] },
	{ name: "idna-devanagari", input: "http://हिन्दी/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-mapped-letter", input: "http://ٵ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-presentation-form", input: "http://ﭐ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-isolated-form", input: "http://ﻡ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-cjk-compatibility-mapped", input: "http://豈/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-latin-ligature", input: "http://ﬁ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-fullwidth-sign", input: "http://￠/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-math-letter", input: "http://\u{1d400}/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-cjk-compatibility-supplement", input: "http://\u{2f800}/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-zero-width-non-joiner", input: "http://ب‌ب/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-combining-acute", input: "http://é/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-dotted-capital-i", input: "http://İ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-long-s", input: "http://ſ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-feminine-ordinal", input: "http://ª.com/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-masculine-ordinal", input: "http://º.com/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-micro-sign", input: "http://µ.com/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-latin-ij-ligature", input: "http://ĳ.com/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-latin-dz-digraph-small", input: "http://ǆ.com/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-decomposed-madda", input: "http://آ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-marks-out-of-order", input: "http://بَّ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-hebrew-two-points", input: "http://בְּ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-devanagari-nukta-letter", input: "http://क़/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-arabic-math-letter", input: "http://\u{1ee00}/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-titlecase-digraph", input: "http://ǅ/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-hangul-jamo-pair", input: "http://\u1100\u1161/", edge: ["non-ascii-host"], divergence: "refuses" },
	{ name: "idna-punycode-compat-mapped-letter", input: "http://xn--hba.com/", edge: ["non-ascii-host"] },
	{ name: "idna-punycode-hangul-jamo-pair", input: "http://xn--ypd8q/", edge: ["non-ascii-host"] },
	{ name: "non-http-scheme-ftp", input: "ftp://example.com/x", edge: ["non-http-scheme"] },
	{ name: "non-http-scheme-file", input: "file:///etc/passwd", edge: ["non-http-scheme"] },
	{ name: "non-http-scheme-javascript", input: "javascript:alert(1)", edge: ["non-http-scheme"] },
	{ name: "non-http-scheme-extension", input: "chrome-extension://abc/page.html", edge: ["non-http-scheme"] },
];

function urlRow(spec: UrlSpec): Record<string, unknown> {
	const row: Record<string, unknown> = { name: spec.name, input: spec.input };
	let url: URL | undefined;
	try {
		url = new URL(spec.input);
	} catch {
		url = undefined;
	}
	const supported = url !== undefined && (url.protocol === "http:" || url.protocol === "https:");
	row.supported = supported;
	if (supported && url !== undefined) {
		const origin = url.origin;
		url.hash = "";
		row.result = {
			href: url.href,
			origin,
			protocol: url.protocol,
			hostname: url.hostname,
			port: url.port,
			pathname: url.pathname,
			search: url.search,
		};
	}
	if (spec.edge) row.edge = spec.edge;
	if (spec.divergence !== undefined) {
		if (!supported) throw new Error(`url: ${spec.name} is a divergence row, so Bun must accept it`);
		row.divergence = spec.divergence;
	}
	return row;
}

const URL_RANGE_BLOCKS: { name: string; start: number; end: number }[] = [
	{ name: "hebrew", start: 0x0590, end: 0x05ff },
	{ name: "arabic", start: 0x0600, end: 0x06ff },
	{ name: "syriac", start: 0x0700, end: 0x074f },
	{ name: "arabic-supplement", start: 0x0750, end: 0x077f },
	{ name: "thaana", start: 0x0780, end: 0x07bf },
	{ name: "nko", start: 0x07c0, end: 0x07ff },
	{ name: "arabic-extended-a", start: 0x08a0, end: 0x08ff },
	{ name: "devanagari", start: 0x0900, end: 0x097f },
	{ name: "thai", start: 0x0e00, end: 0x0e7f },
	{ name: "hebrew-presentation-forms", start: 0xfb1d, end: 0xfb4f },
	{ name: "arabic-presentation-forms-a", start: 0xfb50, end: 0xfdff },
	{ name: "arabic-presentation-forms-b", start: 0xfe70, end: 0xfeff },
	{ name: "latin-1-supplement", start: 0x0080, end: 0x00ff },
	{ name: "latin-extended-a", start: 0x0100, end: 0x017f },
	{ name: "latin-extended-b", start: 0x0180, end: 0x024f },
	{ name: "latin-extended-additional", start: 0x1e00, end: 0x1eff },
	{ name: "letterlike-symbols", start: 0x2100, end: 0x214f },
	{ name: "linear-b-syllabary", start: 0x10000, end: 0x100ff },
	{ name: "old-italic", start: 0x10300, end: 0x1032f },
	{ name: "gothic", start: 0x10330, end: 0x1034f },
	{ name: "deseret", start: 0x10400, end: 0x1044f },
	{ name: "osage", start: 0x104b0, end: 0x104ff },
	{ name: "vithkuqi", start: 0x10570, end: 0x105bf },
	{ name: "warang-citi", start: 0x118a0, end: 0x118ff },
	{ name: "medefaidrin", start: 0x16e40, end: 0x16e9f },
	{ name: "adlam", start: 0x1e900, end: 0x1e95f },
];

function urlRangeFile(): string {
	const blocks = URL_RANGE_BLOCKS.map(({ name, start, end }) => {
		const accepted: Record<string, string> = {};
		for (let point = start; point <= end; point++) {
			if (point >= 0xd800 && point <= 0xdfff) continue;
			try {
				const url = new URL(`http://${String.fromCodePoint(point)}/`);
				accepted[point.toString(16).toUpperCase().padStart(4, "0")] = url.hostname;
			} catch {
				continue;
			}
		}
		return { name, start, end, accepted };
	});
	return render({ blocks });
}

const URL_MAPPED_BLOCKS: [number, number][] = [
	[0x0590, 0x08ff],
	[0xf900, 0xfaff],
	[0xfb00, 0xfdff],
	[0xfe10, 0xffff],
	[0x1d400, 0x1d7ff],
	[0x2f800, 0x2fa1f],
];

function nfcComposingSeconds(): Set<number> {
	const seconds = new Set<number>();
	for (let point = 0; point <= 0x10ffff; point++) {
		if (point >= 0xd800 && point <= 0xdfff) continue;
		const parts = [...String.fromCodePoint(point).normalize("NFD")];
		for (let i = 1; i < parts.length; i++) seconds.add(parts[i]!.codePointAt(0)!);
	}
	return seconds;
}

function urlLetterFile(): string {
	const seconds = nfcComposingSeconds();
	const ranges: [number, number][] = [];
	const lowered: [number, number][] = [];
	for (let point = 0x80; point <= 0x10ffff; point++) {
		if (point >= 0xd800 && point <= 0xdfff) continue;
		if (URL_MAPPED_BLOCKS.some(([start, end]) => point >= start && point <= end)) continue;
		if (seconds.has(point)) continue;
		const text = String.fromCodePoint(point);
		const lower = text.toLowerCase();
		if ([...lower].length !== 1 || !/^[\p{Ll}\p{Lo}\p{Nd}]$/u.test(lower)) continue;
		let hostname: string;
		try {
			hostname = new URL(`http://${text}/`).hostname;
		} catch {
			continue;
		}
		const kept = lower.codePointAt(0)! < 0x80 ? hostname === lower : hostname.startsWith("xn--") && domainToUnicode(hostname) === lower;
		if (!kept) continue;
		const last = ranges.at(-1);
		if (last !== undefined && last[1] === point - 1) last[1] = point;
		else ranges.push([point, point]);
		if (lower !== text) lowered.push([point, lower.codePointAt(0)!]);
	}
	return render({ ranges, lowered });
}

export function urlFixtureFiles(): Record<string, string> {
	const names = new Set<string>();
	for (const spec of URL_SPECS) {
		if (names.has(spec.name)) throw new Error(`url: duplicate row name ${spec.name}`);
		names.add(spec.name);
	}
	return {
		"wire/url/urls.json": render({ rows: URL_SPECS.map(urlRow) }),
		"wire/url/ranges.json": urlRangeFile(),
		"wire/url/letters.json": urlLetterFile(),
	};
}

export const wirePwExtArea: FixtureArea = { name: "wire-pw-ext", dirs: ["wire/pw-ext"], files: () => pwExtFixtureFiles() };

export const wireRelayArea: FixtureArea = { name: "wire-relay", dirs: ["wire/relay"], files: () => relayFixtureFiles() };

export const wireUrlArea: FixtureArea = { name: "wire-url", dirs: ["wire/url"], files: () => urlFixtureFiles() };

type PiSpec = {
	name: string;
	exports: string[];
	input: string;
	pad?: { unit: string; count: number };
	path?: string;
	absent?: boolean;
	type?: string;
	edge?: string[];
	secrets?: string[];
	expect?: boolean;
	bytes?: number;
	parse?: "fail";
};

const PROTO_INBOX_REGISTRY: Record<"proto" | "inbox", { module: string; registered: Registered }> = {
	proto: {
		module: "proto-format",
		registered: {
			module: protoFormat,
			marks: {
				PROTO_DEFAULT_TIMEOUT_MS: C,
				PROTO_MARKED_URL_MAX_LENGTH: C,
				PROTO_MARKER_URL_MAX_LENGTH: C,
				PROTO_MAX_MARKUP_CHARS: notPorted("the Bun CLI bounds a plan before it renders; the daemon never renders a plan"),
				PROTO_MAX_TIMEOUT_MS: C,
				PROTO_MAX_VARIATIONS: notPorted("the Bun CLI bounds a plan before it renders; the daemon never renders a plan"),
				PROTO_PREVIEW_MAX_CHARS: C,
				PROTO_WIRE: V,
				STYLE_GUIDE_MAX_CONTROLS: C,
				assembleAnswerPage: notPorted("the Bun CLI assembles the answer page; the daemon only relays"),
				canonicalizeStyleGuide: notPorted("the Bun CLI writes the canonical style guide; the daemon only relays"),
				escapeHtml: notPorted("the Bun CLI escapes the answer page; the daemon only relays"),
				markedUrlForTimeout: notPorted(
					"ported as ProtoFormat.MarkedUrlForTimeout; a total function with no rejected input, so the marked-url rows hold its results",
				),
				sanitizeVariationHtml: notPorted("the Bun CLI sanitizes variation markup; the daemon only relays"),
				validateProtoBrowserData: V,
				validateProtoCliRequest: V,
				validateProtoIdentifier: notPorted("ported as ChatFormat.ValidateProtoIdentifier; the wire/chat proto-format rows hold its fixtures"),
				validateProtoMarkedUrl: V,
				validateProtoNotReadyError: V,
				validateProtoPlan: notPorted("the Bun CLI validates a plan; the daemon never reads one"),
				validateProtoRenderLimits: notPorted("the Bun CLI bounds a plan before it renders; the daemon never renders a plan"),
				validateStyleGuide: V,
				validateVerdict: V,
			},
		},
	},
	inbox: {
		module: "inbox-format",
		registered: {
			module: inboxFormat,
			marks: {
				INBOX_DEFAULT_TIMEOUT_MS: C,
				INBOX_MAX_CACHE_BYTES: C,
				INBOX_MAX_MESSAGE_IDS: C,
				INBOX_MAX_PAGE_SIZE: C,
				INBOX_MAX_TIMEOUT_MS: C,
				INBOX_WIRE: V,
				validateInboxAuthCache: V,
				validateInboxBrowserRequest: V,
				validateInboxBrowserResponse: V,
				validateInboxCliRequest: V,
				validateInboxProfile: V,
				validateInboxProfileName: V,
				validateInboxProvider: V,
			},
		},
	},
};

const PI_RESULT_EXPORTS = new Set([
	"proto-format/markedUrlForTimeout",
	"proto-format/validateProtoMarkedUrl",
	"proto-format/PROTO_WIRE",
	"inbox-format/validateInboxProvider",
	"inbox-format/validateInboxProfileName",
	"inbox-format/INBOX_WIRE",
]);

const PI_TWO_ERRORS = "two-errors";

function runProtoInbox(key: string, value: any, spec: PiSpec): Outcome {
	const [moduleName, exportName] = key.split("/") as [string, string];
	const module = (moduleName === "proto-format" ? protoFormat : inboxFormat) as Record<string, any>;
	switch (exportName) {
		case "validateProtoMarkedUrl":
			return attempt(() => module.validateProtoMarkedUrl(value, spec.path));
		case "markedUrlForTimeout":
			return { ok: true, result: module.markedUrlForTimeout(value) };
		case "PROTO_WIRE":
		case "INBOX_WIRE":
			return attempt(() => {
				module[exportName].validators[spec.type as string](value, spec.path ?? "chat frame");
				const { requestId } = value;
				return (spec.type as string).endsWith("-result") ? { requestId, ok: value.ok } : { requestId };
			});
		default:
			if (typeof module[exportName] === "function") return attempt(() => module[exportName](value));
			return { ok: true, result: module[exportName] };
	}
}

function piRow(spec: PiSpec, constant: boolean): Record<string, unknown> {
	const text = spec.pad ? spec.input.replaceAll("@@PAD@@", spec.pad.unit.repeat(spec.pad.count)) : spec.input;
	const key = spec.exports[0] as string;
	const row: Record<string, unknown> = { name: spec.name, exports: spec.exports, input: spec.input };
	if (spec.pad) row.pad = spec.pad;
	if (spec.path !== undefined) row.path = spec.path;
	if (spec.absent) row.absent = true;
	if (spec.parse === "fail") {
		let threw = false;
		try {
			JSON.parse(text);
		} catch {
			threw = true;
		}
		if (!threw) throw new Error(`${spec.name}: marked parse fail but it parses`);
		return { ...row, valid: false, parse: "fail", ...(spec.type ? { type: spec.type } : {}), ...(spec.edge?.length ? { edge: spec.edge } : {}) };
	}
	const parsed = spec.absent ? undefined : JSON.parse(text);
	if (spec.bytes !== undefined && Buffer.byteLength(JSON.stringify(parsed)) !== spec.bytes) {
		throw new Error(`${spec.name}: re-serialized length ${Buffer.byteLength(JSON.stringify(parsed))} is not ${spec.bytes}`);
	}
	const outcome = runProtoInbox(key, parsed, spec);
	row.valid = outcome.ok;
	if (!outcome.ok) row.error = outcome.error;
	if (PI_RESULT_EXPORTS.has(key) || constant) {
		if (outcome.ok) row.result = outcome.result;
	}
	if (spec.expect !== undefined && spec.expect !== outcome.ok) {
		throw new Error(`${spec.name}: expected valid=${spec.expect} but the Bun validator said ${outcome.ok} (${String(outcome.error)})`);
	}
	if (spec.edge?.includes(PI_TWO_ERRORS) && outcome.ok) throw new Error(`${spec.name}: a two-errors row must fail`);
	if (spec.type) row.type = spec.type;
	if (spec.secrets?.length) row.secrets = spec.secrets;
	if (spec.edge?.length) row.edge = spec.edge;
	for (const secret of spec.secrets ?? []) {
		if (typeof row.error === "string" && row.error.includes(secret)) throw new Error(`${spec.name}: the error text holds a secret`);
	}
	return row;
}

const raw = (value: unknown, ...swaps: Array<[string, string]>): string => {
	let text = j(value);
	for (const [from, to] of swaps) {
		if (!text.includes(from)) throw new Error(`raw: ${from} is not in ${text.slice(0, 80)}`);
		text = text.replace(from, to);
	}
	return text;
};

type PiAdd = (name: string, input: string, expect: boolean, extra?: Partial<PiSpec>) => void;

function piAdder(specs: PiSpec[], key: string): PiAdd {
	return (name, input, expect, extra = {}) => specs.push({ name, exports: [key, ...(extra.exports ?? [])], input, expect, ...omitPiExports(extra) });
}

function omitPiExports(extra: Partial<PiSpec>): Partial<PiSpec> {
	const { exports: _exports, ...rest } = extra;
	return rest;
}

const PROTO_URL_EDGES: Array<[string, string, string[]]> = [
	["fragment-uppercase-host", "https://Example.COM/app#_proto=demo", ["url-fragment", "url-uppercase-host"]],
	["default-port-https", "https://example.com:443/a#h", ["url-default-port", "url-fragment"]],
	["default-port-http-query", "http://example.com:80/a?q=1#h", ["url-default-port"]],
	["other-port", "https://example.com:8443/a#h", []],
	["ipv6-host", "http://[::1]:8080/a#h", ["url-ipv6-host"]],
	["percent-encoded-path", "https://example.com/a%2Fb%20c#h", ["url-percent-encoded-path"]],
	["percent-encoded-tilde", "https://example.com/%7euser#h", ["url-percent-encoded-path"]],
	["space-in-path", "https://example.com/a b#h", ["url-percent-encoded-path"]],
	["uppercase-scheme-dot-segments", "HTTP://EXAMPLE.com/A/../B#h", ["url-uppercase-host"]],
	["no-path", "https://EXAMPLE.com", ["url-uppercase-host"]],
	["empty-fragment", "https://example.com/a#", ["url-fragment"]],
	["non-http-scheme", "ftp://example.com/a#h", ["url-non-http-scheme"]],
	["javascript-scheme", "javascript:alert(1)#h", ["url-non-http-scheme"]],
	["file-scheme", "file:///etc/passwd", ["url-non-http-scheme"]],
	["not-a-url", "not a url#h", []],
	["leading-space", " https://e.com", []],
	["final-line-feed", "https://e.com\n", ["final-line-feed"]],
];

const PROTO_MARKED = "https://example.com/app#_proto=demo";

function protoUrlSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const shown = piAdder(specs, "proto-format/markedUrlForTimeout");
	const marked = piAdder(specs, "proto-format/validateProtoMarkedUrl");
	const path = "proto cli request.markedUrl";
	for (const [name, url, edge] of PROTO_URL_EDGES) {
		shown(`timeout-${name}`, j(url), true, { edge });
		marked(`marked-${name}`, j(url), !edge.includes("url-non-http-scheme") && name !== "not-a-url", { path, edge });
	}
	shown("timeout-garbage", j("garbage"), true);
	shown("timeout-empty", j(""), true);
	marked("marked-empty", j(""), false, { path });
	marked("marked-blank", j("   "), false, { path, edge: ["white-space"] });
	marked("marked-number", "5", false, { path });
	marked("marked-absent", "null", false, { path, absent: true });
	marked("marked-scheme-only", j("https://"), false, { path });
	marked("marked-data-url", j("data:text/html,x"), false, { path, edge: ["url-non-http-scheme"] });
	const head = "https://e.com/";
	marked("marked-at-limit", j(`${head}@@PAD@@`), true, { path, pad: { unit: "a", count: protoFormat.PROTO_MARKED_URL_MAX_LENGTH - head.length } });
	marked("marked-over-limit", j(`${head}a@@PAD@@`), false, { path, pad: { unit: "a", count: protoFormat.PROTO_MARKED_URL_MAX_LENGTH - head.length } });
	marked("marked-over-limit-and-not-http", j("ftp://e.com/a@@PAD@@"), false, {
		path,
		pad: { unit: "a", count: protoFormat.PROTO_MARKED_URL_MAX_LENGTH },
		edge: [PI_TWO_ERRORS, "url-non-http-scheme"],
	});
	marked("marked-relay-path", j("mailto:a@b.c"), false, { path: "relay frame.markedUrl", edge: ["url-non-http-scheme"] });
	return specs;
}

const PROTO_CLI = { type: "cli-proto-request", requestId: "req-1", phase: "scrape", slug: "demo", markedUrl: PROTO_MARKED };

function protoCliSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const add = piAdder(specs, "proto-format/validateProtoCliRequest");
	const base = PROTO_CLI;
	add("cli-minimal", j(base), true);
	add("cli-full", j({ ...base, protocolVersion: 1, timeoutMs: 45000 }), true);
	add("cli-plant", j({ ...base, phase: "plant", timeoutMs: 900000 }), true);
	add("cli-protocol-version-unchecked", j({ ...base, protocolVersion: 2 }), true);
	add("cli-timeout-fraction", j({ ...base, timeoutMs: 1.5 }), true);
	add("cli-fragment-uppercase-host", j({ ...base, markedUrl: "https://Example.COM/app#_proto=demo" }), true, {
		edge: ["url-fragment", "url-uppercase-host"],
	});
	add("cli-null", "null", false);
	add("cli-array", "[]", false);
	add("cli-wrong-type", j({ ...base, type: "cli-inbox-request" }), false);
	add("cli-request-id-missing", j({ ...base, requestId: undefined }), false);
	add("cli-request-id-blank", j({ ...base, requestId: "　" }), false, { edge: ["white-space"] });
	add("cli-request-id-lone-surrogate", raw({ ...base, requestId: "r@@" }, ['"r@@"', '"r\\ud800"']), false, { edge: ["lone-surrogate"] });
	add("cli-request-id-at-128", j({ ...base, requestId: "r".repeat(128) }), true);
	add("cli-request-id-over-128", j({ ...base, requestId: "r".repeat(129) }), false);
	add("cli-phase-bogus", j({ ...base, phase: "bogus" }), false);
	add("cli-slug-at-128", j({ ...base, slug: "a".repeat(128) }), true, { edge: ["identifier-at-128"] });
	add("cli-slug-over-128", j({ ...base, slug: "a".repeat(129) }), false, { edge: ["identifier-over-128"] });
	add("cli-slug-final-line-feed", j({ ...base, slug: "abc\n" }), false, { edge: ["final-line-feed"] });
	add("cli-slug-non-ascii-digit", j({ ...base, slug: "a١" }), false, { edge: ["non-ascii-digit"] });
	add("cli-marked-url-empty", j({ ...base, markedUrl: "" }), false);
	add("cli-marked-url-non-http", j({ ...base, markedUrl: "ftp://example.com/a#h" }), false, { edge: ["url-non-http-scheme"] });
	add("cli-marked-url-over-limit", j({ ...base, markedUrl: "https://e.com/@@PAD@@" }), false, {
		pad: { unit: "a", count: protoFormat.PROTO_MARKED_URL_MAX_LENGTH },
	});
	add("cli-timeout-0", j({ ...base, timeoutMs: 0 }), false, { edge: ["timeout-ms-0"] });
	add("cli-timeout-minus-1", j({ ...base, timeoutMs: -1 }), false, { edge: ["timeout-ms-minus-1"] });
	add("cli-timeout-over-max", j({ ...base, timeoutMs: 900001 }), false, { edge: ["timeout-ms-over-max"] });
	add("cli-timeout-1e400", raw({ ...base, timeoutMs: 7 }, ['"timeoutMs":7', '"timeoutMs":1e400']), false, { edge: ["timeout-ms-1e400"] });
	add("cli-timeout-string", j({ ...base, timeoutMs: "5" }), false, { edge: ["timeout-ms-string"] });
	add("cli-timeout-null", j({ ...base, timeoutMs: null }), false);
	add("cli-unknown-field", j({ ...base, extra: 1 }), false);
	add("cli-integer-like-unknown-field", j({ ...base, zz: 1, 7: 1 }), false);
	add("cli-duplicate-phase-last-wins", raw(base, ['"phase":"scrape"', '"phase":"bogus","phase":"plant"']), true, { edge: ["duplicate-key"] });
	add("cli-phase-and-slug-bad", j({ ...base, phase: "x", slug: "!" }), false, { edge: [PI_TWO_ERRORS] });
	add("cli-timeout-and-unknown-field", j({ ...base, extra: 1, timeoutMs: 0 }), false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

const VERDICT = { action: "approve", slug: "demo", selectedKey: "a", ts: 1700000000000 };
const STYLE_GUIDE = {
	meta: { url: "https://example.com/", scrapedAt: 1700000000000, sameOrigin: true },
	tokens: {
		customProps: { "--brand": "#123456" },
		colors: ["#123456"],
		fontStack: "system-ui",
		typeScale: ["16px"],
		spacing: ["4px"],
		radii: ["2px"],
		shadows: [],
	},
	components: { button: { color: "#fff" }, input: {}, link: {} },
};
const PREVIEW_HEAD = "data:image/png;base64,";

function protoBrowserSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const data = piAdder(specs, "proto-format/validateProtoBrowserData");
	const verdictData = { kind: "verdict", verdict: VERDICT };
	data("data-verdict", j(verdictData), true);
	data("data-verdict-preview-png", j({ ...verdictData, previewDataUrl: "data:image/png;base64,iVBORw0KGgo=" }), true);
	data("data-verdict-preview-jpeg-uppercase", j({ ...verdictData, previewDataUrl: "DATA:IMAGE/JPEG;BASE64,abc" }), true);
	data("data-style-guide", j({ kind: "style-guide", styleGuide: STYLE_GUIDE }), true);
	data("data-preview-at-600000", j({ ...verdictData, previewDataUrl: `${PREVIEW_HEAD}@@PAD@@` }), true, {
		pad: { unit: "A", count: protoFormat.PROTO_PREVIEW_MAX_CHARS - PREVIEW_HEAD.length },
		edge: ["preview-at-600000"],
	});
	data("data-preview-over-600000", j({ ...verdictData, previewDataUrl: `${PREVIEW_HEAD}A@@PAD@@` }), false, {
		pad: { unit: "A", count: protoFormat.PROTO_PREVIEW_MAX_CHARS - PREVIEW_HEAD.length },
		edge: ["preview-over-600000"],
	});
	data("data-null", "null", false);
	data("data-truncated", `{"kind":"verdict","verdict":`, false, { parse: "fail" });
	data("data-kind-bogus", j({ kind: "bogus" }), false);
	data("data-kind-absent", j({ verdict: VERDICT }), false);
	data("data-style-guide-missing", j({ kind: "style-guide" }), false);
	data("data-verdict-missing", j({ kind: "verdict" }), false);
	data("data-preview-empty", j({ ...verdictData, previewDataUrl: "" }), false);
	data("data-preview-gif", j({ ...verdictData, previewDataUrl: "data:image/gif;base64,R0lGOD==" }), false);
	data("data-preview-three-pads", j({ ...verdictData, previewDataUrl: "data:image/png;base64,A===" }), false);
	data("data-preview-final-line-feed", j({ ...verdictData, previewDataUrl: "data:image/png;base64,AB\n" }), false, { edge: ["final-line-feed"] });
	data("data-preview-non-ascii-digit", j({ ...verdictData, previewDataUrl: "data:image/png;base64,A١" }), false, { edge: ["non-ascii-digit"] });
	data("data-preview-lone-surrogate", raw({ ...verdictData, previewDataUrl: "@@" }, ['"@@"', '"data:image/png;base64,A\\ud800"']), false, {
		edge: ["lone-surrogate"],
	});
	data("data-bad-verdict-and-bad-preview", j({ ...verdictData, verdict: { ...VERDICT, action: "x" }, previewDataUrl: "x" }), false, {
		edge: [PI_TWO_ERRORS],
	});

	const guide = piAdder(specs, "proto-format/validateStyleGuide");
	const control = { tag: "input", classes: "field" };
	const tokens = STYLE_GUIDE.tokens;
	const components = STYLE_GUIDE.components;
	guide("guide-minimal", j(STYLE_GUIDE), true);
	guide("guide-full", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, colorScheme: "dark" }, components: { ...components, select: {}, textarea: { a: "b" } }, controls: [{ ...control, type: "email", wrapperClasses: "w" }] }), true);
	guide("guide-controls-at-32", j({ ...STYLE_GUIDE, controls: Array(32).fill(control) }), true);
	guide("guide-null", "null", false);
	guide("guide-meta-missing", j({ ...STYLE_GUIDE, meta: undefined }), false);
	guide("guide-meta-url-number", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, url: 5 } }), false);
	guide("guide-meta-scraped-at-1e400", raw(STYLE_GUIDE, ['"scrapedAt":1700000000000', '"scrapedAt":1e400']), false);
	guide("guide-meta-same-origin-string", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, sameOrigin: "yes" } }), false);
	guide("guide-meta-color-scheme-bogus", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, colorScheme: "dim" } }), false);
	guide("guide-meta-color-scheme-null", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, colorScheme: null } }), false);
	guide("guide-tokens-array", j({ ...STYLE_GUIDE, tokens: [] }), false);
	guide("guide-custom-props-array", j({ ...STYLE_GUIDE, tokens: { ...tokens, customProps: [] } }), false);
	guide("guide-custom-prop-number", j({ ...STYLE_GUIDE, tokens: { ...tokens, customProps: { "--a": "x", "--b": 1 } } }), false);
	guide("guide-colors-empty", j({ ...STYLE_GUIDE, tokens: { ...tokens, colors: [] } }), false);
	guide("guide-color-number", j({ ...STYLE_GUIDE, tokens: { ...tokens, colors: ["a", 2] } }), false);
	guide("guide-font-stack-missing", j({ ...STYLE_GUIDE, tokens: { ...tokens, fontStack: undefined } }), false);
	guide("guide-type-scale-string", j({ ...STYLE_GUIDE, tokens: { ...tokens, typeScale: "16px" } }), false);
	guide("guide-shadows-missing", j({ ...STYLE_GUIDE, tokens: { ...tokens, shadows: undefined } }), false);
	guide("guide-components-missing", j({ ...STYLE_GUIDE, components: undefined }), false);
	guide("guide-button-string", j({ ...STYLE_GUIDE, components: { ...components, button: "x" } }), false);
	guide("guide-link-value-number", j({ ...STYLE_GUIDE, components: { ...components, link: { color: 1 } } }), false);
	guide("guide-select-null", j({ ...STYLE_GUIDE, components: { ...components, select: null } }), false);
	guide("guide-controls-object", j({ ...STYLE_GUIDE, controls: {} }), false);
	guide("guide-controls-over-32", j({ ...STYLE_GUIDE, controls: Array(33).fill(control) }), false);
	guide("guide-control-string", j({ ...STYLE_GUIDE, controls: [control, "x"] }), false);
	guide("guide-control-tag-div", j({ ...STYLE_GUIDE, controls: [{ ...control, tag: "div" }] }), false);
	guide("guide-control-type-number", j({ ...STYLE_GUIDE, controls: [{ ...control, type: 1 }] }), false);
	guide("guide-control-classes-missing", j({ ...STYLE_GUIDE, controls: [{ tag: "button" }] }), false);
	guide("guide-control-wrapper-number", j({ ...STYLE_GUIDE, controls: [{ ...control, wrapperClasses: 1 }] }), false);
	guide("guide-url-and-scraped-at-bad", j({ ...STYLE_GUIDE, meta: { ...STYLE_GUIDE.meta, url: 5, scrapedAt: "x" } }), false, { edge: [PI_TWO_ERRORS] });

	const notReady = piAdder(specs, "proto-format/validateProtoNotReadyError");
	const nr = { code: "login-page", message: "Sign in first.", landedUrl: "https://example.com/login" };
	notReady("not-ready-login-page", j(nr), true);
	notReady("not-ready-message-at-2048", j({ ...nr, code: "mount-missing", message: "m".repeat(2048), landedUrl: "u".repeat(4096) }), true);
	notReady("not-ready-null", "null", false);
	notReady("not-ready-code-bogus", j({ ...nr, code: "x" }), false);
	notReady("not-ready-message-blank", j({ ...nr, message: " " }), false, { edge: ["white-space"] });
	notReady("not-ready-message-over-2048", j({ ...nr, message: "m".repeat(2049) }), false);
	notReady("not-ready-landed-missing", j({ ...nr, landedUrl: undefined }), false);
	notReady("not-ready-landed-over-4096", j({ ...nr, landedUrl: "u".repeat(4097) }), false);
	notReady("not-ready-code-and-message-bad", j({ ...nr, code: "x", message: "" }), false, { edge: [PI_TWO_ERRORS] });

	const verdict = piAdder(specs, "proto-format/validateVerdict");
	verdict("verdict-approve", j(VERDICT), true);
	verdict("verdict-approve-notes", j({ ...VERDICT, notes: "n" }), true);
	verdict("verdict-reject", j({ ...VERDICT, action: "reject", feedback: "f" }), true);
	verdict("verdict-tweak", j({ ...VERDICT, action: "tweak", notes: "n" }), true);
	verdict("verdict-duplicate-action-last-wins", raw(VERDICT, ['"action":"approve"', '"action":"bogus","action":"approve"']), true, { edge: ["duplicate-key"] });
	verdict("verdict-null", "null", false);
	verdict("verdict-slug-slash", j({ ...VERDICT, slug: "a/b" }), false);
	verdict("verdict-selected-key-missing", j({ ...VERDICT, selectedKey: undefined }), false);
	verdict("verdict-ts-1e400", raw(VERDICT, ['"ts":1700000000000', '"ts":1e400']), false);
	verdict("verdict-ts-string", j({ ...VERDICT, ts: "1" }), false);
	verdict("verdict-approve-feedback", j({ ...VERDICT, feedback: "f" }), false);
	verdict("verdict-approve-feedback-null", j({ ...VERDICT, feedback: null }), false);
	verdict("verdict-approve-notes-empty", j({ ...VERDICT, notes: "" }), false);
	verdict("verdict-reject-notes", j({ ...VERDICT, action: "reject", feedback: "f", notes: "n" }), false);
	verdict("verdict-reject-without-feedback", j({ ...VERDICT, action: "reject" }), false);
	verdict("verdict-reject-feedback-blank", j({ ...VERDICT, action: "reject", feedback: " " }), false);
	verdict("verdict-tweak-feedback", j({ ...VERDICT, action: "tweak", feedback: "f", notes: "n" }), false);
	verdict("verdict-tweak-without-notes", j({ ...VERDICT, action: "tweak" }), false);
	verdict("verdict-action-bogus", j({ ...VERDICT, action: "x" }), false);
	verdict("verdict-slug-and-action-bad", j({ ...VERDICT, slug: "!", action: "x" }), false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

function protoWireSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const add = piAdder(specs, "proto-format/PROTO_WIRE");
	const envelope = { sessionId: "s-1", protocolVersion: 1 };
	const request = { ...envelope, type: "proto-browser-request", requestId: "req-1", phase: "scrape", slug: "demo", markedUrl: PROTO_MARKED, timeoutMs: 45000 };
	const result = { ...envelope, type: "proto-browser-result", token: "t-1", requestId: "req-1", ok: true, data: { kind: "verdict", verdict: VERDICT } };
	const failed = { ...envelope, type: "proto-browser-result", token: "t-1", requestId: "req-1", ok: false, error: "Extension failed." };
	const notReady = { ...failed, error: undefined, notReady: { code: "redirected", message: "m", landedUrl: "https://example.com/" } };
	const progress = { ...envelope, type: "proto-browser-progress", token: "t-1", requestId: "req-1", status: "loading page" };
	const req = (name: string, value: unknown, expect: boolean, extra: Partial<PiSpec> = {}) =>
		add(name, typeof value === "string" ? value : j(value), expect, { type: request.type, ...extra });
	const res = (name: string, value: unknown, expect: boolean, extra: Partial<PiSpec> = {}) =>
		add(name, typeof value === "string" ? value : j(value), expect, { type: result.type, ...extra });
	const prog = (name: string, value: unknown, expect: boolean, extra: Partial<PiSpec> = {}) =>
		add(name, typeof value === "string" ? value : j(value), expect, { type: progress.type, ...extra });
	req("request", request, true);
	req("request-without-timeout", { ...request, timeoutMs: undefined }, true);
	req("request-fraction-timeout", { ...request, timeoutMs: 0.5 }, true);
	req("request-request-id-empty", { ...request, requestId: "" }, false);
	req("request-request-id-over-128", { ...request, requestId: "r".repeat(129) }, false);
	req("request-phase-bogus", { ...request, phase: "bogus" }, false);
	req("request-slug-bad", { ...request, slug: "-x" }, false);
	req("request-marked-url-missing", { ...request, markedUrl: undefined }, false);
	req("request-marked-url-non-http", { ...request, markedUrl: "ftp://example.com/a#h" }, false, { edge: ["url-non-http-scheme"] });
	req("request-marked-url-over-limit", j({ ...request, markedUrl: "https://e.com/@@PAD@@" }), false, {
		pad: { unit: "a", count: protoFormat.PROTO_MARKED_URL_MAX_LENGTH },
	});
	req("request-timeout-0", { ...request, timeoutMs: 0 }, false);
	req("request-timeout-string", { ...request, timeoutMs: "5" }, false);
	req("request-timeout-relay-path", { ...request, timeoutMs: 900001 }, false, { path: "relay frame" });
	req("request-phase-and-slug-bad", { ...request, phase: "x", slug: "!" }, false, { edge: [PI_TWO_ERRORS] });
	res("result-verdict", result, true);
	res("result-style-guide", { ...result, data: { kind: "style-guide", styleGuide: STYLE_GUIDE } }, true);
	res("result-error", failed, true);
	res("result-not-ready", notReady, true);
	res("result-request-id-blank", { ...result, requestId: " " }, false);
	res("result-ok-string", { ...result, ok: "true" }, false);
	res("result-ok-with-error", { ...result, error: "x" }, false);
	res("result-ok-with-not-ready", { ...result, notReady: notReady.notReady }, false);
	res("result-ok-without-data", { ...result, data: undefined }, false);
	res("result-ok-bad-data", { ...result, data: { kind: "verdict", verdict: { ...VERDICT, ts: "1" } } }, false);
	res("result-failed-with-data", { ...failed, data: result.data }, false);
	res("result-failed-error-and-not-ready", { ...failed, notReady: notReady.notReady }, false);
	res("result-failed-neither", { ...failed, error: undefined }, false);
	res("result-error-empty", { ...failed, error: "" }, false);
	res("result-error-over-2048", { ...failed, error: "e".repeat(2049) }, false);
	res("result-not-ready-bad-code", { ...notReady, notReady: { ...notReady.notReady, code: "x" } }, false);
	res("result-unknown-field", { ...failed, extra: 1 }, false);
	res("result-ok-error-and-unknown-field", { ...result, error: "x", extra: 1 }, false, { edge: [PI_TWO_ERRORS] });
	prog("progress", progress, true);
	prog("progress-status-at-512", { ...progress, status: "s".repeat(512) }, true);
	prog("progress-status-empty", { ...progress, status: "" }, false);
	prog("progress-status-over-512", { ...progress, status: "s".repeat(513) }, false);
	prog("progress-request-id-number", { ...progress, requestId: 1 }, false);
	prog("progress-request-id-and-status-bad", { ...progress, requestId: "", status: "" }, false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

function constantPiSpecs(area: "proto" | "inbox"): PiSpec[] {
	const { module, registered } = PROTO_INBOX_REGISTRY[area];
	return Object.entries(registered.marks)
		.filter(([, mark]) => mark.mark === "constant")
		.map(([name]) => ({ name: `constant-${name.toLowerCase().replaceAll("_", "-")}`, exports: [`${module}/${name}`], input: "null", expect: true }));
}

function inboxStoreSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const provider = piAdder(specs, "inbox-format/validateInboxProvider");
	provider("provider-protonmail", j("protonmail"), true);
	provider("provider-gmail", j("gmail"), true);
	provider("provider-outlook", j("outlook"), true);
	provider("provider-unknown", j("yahoo"), false);
	provider("provider-case", j("Gmail"), false);
	provider("provider-null", "null", false);
	provider("provider-absent", "null", false, { absent: true });
	provider("provider-number-not-listed", "5", false, { edge: [PI_TWO_ERRORS] });

	const name = piAdder(specs, "inbox-format/validateInboxProfileName");
	name("name-simple", j("work.mail_1-a"), true);
	name("name-at-128", j("a".repeat(128)), true, { edge: ["identifier-at-128"] });
	name("name-over-128", j("a".repeat(129)), false, { edge: ["identifier-over-128"] });
	name("name-empty", j(""), false);
	name("name-blank", j(" "), false, { edge: ["white-space"] });
	name("name-number", "5", false);
	name("name-leading-underscore", j("_a"), false);
	name("name-space", j("a b"), false);
	name("name-final-line-feed", j("abc\n"), false, { edge: ["final-line-feed"] });
	name("name-non-ascii-digit", j("a١"), false, { edge: ["non-ascii-digit"] });
	name("name-two-byte-at-128", j("é".repeat(64)), false);
	name("name-two-byte-over-128", j("é".repeat(65)), false);
	name("name-over-128-and-bad-character", j(`${"a".repeat(128)}!`), false, { edge: [PI_TWO_ERRORS] });

	const cache = piAdder(specs, "inbox-format/validateInboxAuthCache");
	const secret = "CACHE-SECRET-7f3a9c";
	cache("cache-value", j(`${secret}-oauth`), true, { secrets: [secret] });
	cache("cache-empty", j(""), true);
	cache("cache-at-limit", j(`${secret}@@PAD@@`), true, { secrets: [secret], pad: { unit: "c", count: inboxFormat.INBOX_MAX_CACHE_BYTES - secret.length } });
	cache("cache-over-limit", j(`${secret}c@@PAD@@`), false, { secrets: [secret], pad: { unit: "c", count: inboxFormat.INBOX_MAX_CACHE_BYTES - secret.length } });
	cache("cache-lone-surrogate-at-limit", `"${secret}\\ud800@@PAD@@"`, true, {
		secrets: [secret],
		pad: { unit: "c", count: inboxFormat.INBOX_MAX_CACHE_BYTES - secret.length - 3 },
		edge: ["lone-surrogate"],
	});
	cache("cache-lone-surrogate-over-limit", `"${secret}\\ud800c@@PAD@@"`, false, {
		secrets: [secret],
		pad: { unit: "c", count: inboxFormat.INBOX_MAX_CACHE_BYTES - secret.length - 3 },
		edge: ["lone-surrogate"],
	});
	cache("cache-number", "5", false, { edge: [PI_TWO_ERRORS] });
	cache("cache-null", "null", false);

	const profile = piAdder(specs, "inbox-format/validateInboxProfile");
	profile("profile-gmail", j({ provider: "gmail" }), true);
	profile("profile-protonmail", j({ provider: "protonmail", accountHint: "0", tabId: 0 }), true);
	profile("profile-tab-id-1-point-0", raw({ provider: "gmail", tabId: 7 }, ['"tabId":7', '"tabId":1.0']), true, { edge: ["integer-1-point-0"] });
	profile(
		"profile-gmail-settings",
		j({ provider: "gmail", gmail: { clientId: "id", clientSecretEnv: "GMAIL_SECRET", authMode: "device-code", pageSize: 500, scopes: ["a"] } }),
		true,
	);
	profile("profile-outlook-settings", j({ provider: "outlook", outlook: { tenantId: "t", authority: "a", loginHint: "h", authMode: "silent", pageSize: 200 } }), true);
	profile("profile-null", "null", false);
	profile("profile-unknown-field", j({ provider: "gmail", extra: 1 }), false);
	profile("profile-provider-bogus", j({ provider: "x" }), false);
	profile("profile-account-hint-empty", j({ provider: "gmail", accountHint: "" }), false);
	profile("profile-account-hint-over-320", j({ provider: "gmail", accountHint: "a".repeat(321) }), false);
	profile("profile-tab-id-1-point-5", j({ provider: "gmail", tabId: 1.5 }), false, { edge: ["integer-1-point-5"] });
	profile("profile-tab-id-over-max", j({ provider: "gmail", tabId: 2147483648 }), false);
	profile("profile-gmail-not-object", j({ provider: "gmail", gmail: [] }), false);
	profile("profile-gmail-tenant-id", j({ provider: "gmail", gmail: { tenantId: "x" } }), false);
	profile("profile-gmail-inline-token", j({ provider: "gmail", gmail: { accessToken: "inline-token-0x77" } }), false, { secrets: ["inline-token-0x77"] });
	profile("profile-client-id-empty", j({ provider: "gmail", gmail: { clientId: "" } }), false);
	profile("profile-env-digit-first", j({ provider: "gmail", gmail: { clientSecretEnv: "1ab" } }), false);
	profile("profile-env-final-line-feed", j({ provider: "gmail", gmail: { refreshTokenEnv: "ab\n" } }), false, { edge: ["final-line-feed"] });
	profile("profile-env-over-128", j({ provider: "outlook", outlook: { accessTokenEnv: "A".repeat(129) } }), false);
	profile("profile-gmail-auth-mode-silent", j({ provider: "gmail", gmail: { authMode: "silent" } }), false);
	profile("profile-outlook-auth-mode-bogus", j({ provider: "outlook", outlook: { authMode: "x" } }), false);
	profile("profile-gmail-page-size-501", j({ provider: "gmail", gmail: { pageSize: 501 } }), false);
	profile("profile-outlook-page-size-201", j({ provider: "outlook", outlook: { pageSize: 201 } }), false);
	profile("profile-scopes-string", j({ provider: "gmail", gmail: { scopes: "a" } }), false);
	profile("profile-scope-empty", j({ provider: "gmail", gmail: { scopes: ["a", ""] } }), false);
	profile("profile-unknown-field-and-bad-provider", j({ extra: 1, provider: "x" }), false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

const INBOX_CLI = { type: "cli-inbox-request", requestId: "req-1", operation: "profile-list" };

function inboxRequestSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const request = piAdder(specs, "inbox-format/validateInboxBrowserRequest");
	request("request-session-status", j({ operation: "session-status" }), true);
	request("request-list-folders-tab", j({ operation: "list-folders", tabId: 2147483647, accountHint: "0" }), true);
	request("request-list-messages", raw({ operation: "list-messages", page: 7, pageSize: 200, folderId: "f" }, ['"page":7', '"page":1.0']), true, {
		edge: ["integer-1-point-0"],
	});
	request("request-mark-read", j({ operation: "mark-read", messageIds: ["a"] }), true);
	request("request-move-messages", j({ operation: "move-messages", messageIds: Array(200).fill("m"), targetFolderId: "f" }), true);
	request("request-unlabel-messages", j({ operation: "unlabel-messages", messageIds: ["a"], labelId: "l" }), true);
	request("request-create-folder", j({ operation: "create-folder", name: "n", type: "label", parentId: "p" }), true);
	request("request-rename-folder-root", j({ operation: "rename-folder", id: "i", name: "n", moveToRoot: true }), true);
	request("request-create-filter", j({ operation: "create-filter", name: "n", sieve: "", enabled: true }), true);
	request("request-update-filter", j({ operation: "update-filter", id: "i" }), true);
	request("request-delete-filter", j({ operation: "delete-filter", id: "i" }), true);
	request("request-reorder-filters", j({ operation: "reorder-filters", ids: ["a"] }), true);
	request("request-null", "null", false);
	request("request-operation-bogus", j({ operation: "nope" }), false);
	request("request-unsupported-field", j({ operation: "list-folders", page: 1 }), false);
	request("request-account-hint-null", j({ operation: "list-folders", accountHint: null }), false);
	request("request-folder-id-over-1024", j({ operation: "list-messages", folderId: "f".repeat(1025) }), false);
	request("request-tab-id-negative", j({ operation: "list-folders", tabId: -1 }), false);
	request("request-page-1-point-5", j({ operation: "list-messages", page: 1.5 }), false, { edge: ["integer-1-point-5"] });
	request("request-page-size-201", j({ operation: "list-messages", pageSize: 201 }), false);
	request("request-sieve-number", j({ operation: "create-filter", name: "n", sieve: 5 }), false);
	request("request-enabled-number", j({ operation: "create-filter", name: "n", enabled: 1 }), false);
	request("request-move-to-root-string", j({ operation: "rename-folder", id: "i", name: "n", moveToRoot: "yes" }), false);
	request("request-move-to-root-with-parent", j({ operation: "rename-folder", id: "i", name: "n", moveToRoot: true, parentId: "p" }), false);
	request("request-type-bogus", j({ operation: "create-folder", name: "n", type: "x" }), false);
	request("request-message-ids-empty", j({ operation: "move-messages", messageIds: [], targetFolderId: "f" }), false);
	request("request-message-ids-over-200", j({ operation: "mark-read", messageIds: Array(201).fill("m") }), false);
	request("request-message-id-blank", j({ operation: "mark-read", messageIds: ["a", "\t\n"] }), false, { edge: ["white-space"] });
	request("request-target-folder-missing", j({ operation: "move-messages", messageIds: ["a"] }), false);
	request("request-label-missing", j({ operation: "unlabel-messages", messageIds: ["a"] }), false);
	request("request-id-missing", j({ operation: "delete-folder" }), false);
	request("request-name-missing", j({ operation: "create-filter" }), false);
	request("request-ids-empty", j({ operation: "reorder-filters", ids: [] }), false);
	request("request-operation-and-tab-bad", j({ operation: "nope", tabId: -1, bogus: 1 }), false, { edge: [PI_TWO_ERRORS] });

	const cli = piAdder(specs, "inbox-format/validateInboxCliRequest");
	const cacheSecret = "CLI-CACHE-SECRET-41d2";
	cli("cli-profile-list", j({ ...INBOX_CLI, protocolVersion: 1 }), true);
	cli("cli-profile-get", j({ ...INBOX_CLI, operation: "profile-get", name: "work" }), true);
	cli("cli-profile-set", j({ ...INBOX_CLI, operation: "profile-set", name: "work", profile: { provider: "gmail" } }), true);
	cli("cli-cache-get", j({ ...INBOX_CLI, operation: "cache-get", name: "work", provider: "outlook" }), true);
	cli("cli-cache-set", j({ ...INBOX_CLI, operation: "cache-set", name: "work", provider: "gmail", cache: cacheSecret }), true, { secrets: [cacheSecret] });
	cli("cli-browser", j({ ...INBOX_CLI, operation: "browser", request: { operation: "list-folders" }, timeoutMs: 120000 }), true);
	cli("cli-timeout-1-point-0", raw({ ...INBOX_CLI, timeoutMs: 7 }, ['"timeoutMs":7', '"timeoutMs":1.0']), true, { edge: ["integer-1-point-0"] });
	cli("cli-request-id-nel", j({ ...INBOX_CLI, requestId: "\u0085" }), true);
	cli("cli-null", "null", false);
	cli("cli-type-bogus", j({ ...INBOX_CLI, type: "cli-proto-request" }), false);
	cli("cli-operation-bogus", j({ ...INBOX_CLI, operation: "bogus" }), false);
	cli("cli-unsupported-field", j({ ...INBOX_CLI, name: "a" }), false);
	cli("cli-request-id-blank", j({ ...INBOX_CLI, requestId: "﻿" }), false, { edge: ["white-space"] });
	cli("cli-request-id-over-128", j({ ...INBOX_CLI, requestId: "é".repeat(65) }), false);
	cli("cli-protocol-version-2", j({ ...INBOX_CLI, protocolVersion: 2 }), false);
	cli("cli-timeout-0", j({ ...INBOX_CLI, timeoutMs: 0 }), false, { edge: ["timeout-ms-0"] });
	cli("cli-timeout-minus-1", j({ ...INBOX_CLI, timeoutMs: -1 }), false, { edge: ["timeout-ms-minus-1"] });
	cli("cli-timeout-over-max", j({ ...INBOX_CLI, timeoutMs: 120001 }), false, { edge: ["timeout-ms-over-max"] });
	cli("cli-timeout-1e400", raw({ ...INBOX_CLI, timeoutMs: 7 }, ['"timeoutMs":7', '"timeoutMs":1e400']), false, { edge: ["timeout-ms-1e400"] });
	cli("cli-timeout-string", j({ ...INBOX_CLI, timeoutMs: "5" }), false, { edge: ["timeout-ms-string"] });
	cli("cli-timeout-1-point-5", j({ ...INBOX_CLI, timeoutMs: 1.5 }), false, { edge: ["integer-1-point-5"] });
	cli("cli-profile-get-without-name", j({ ...INBOX_CLI, operation: "profile-get" }), false);
	cli("cli-profile-set-without-profile", j({ ...INBOX_CLI, operation: "profile-set", name: "a" }), false);
	cli("cli-cache-get-without-provider", j({ ...INBOX_CLI, operation: "cache-get", name: "a" }), false);
	cli("cli-cache-set-without-cache", j({ ...INBOX_CLI, operation: "cache-set", name: "a", provider: "gmail" }), false);
	cli("cli-cache-set-too-large", j({ ...INBOX_CLI, operation: "cache-set", name: "a", provider: "gmail", cache: `${cacheSecret}@@PAD@@` }), false, {
		secrets: [cacheSecret],
		pad: { unit: "c", count: inboxFormat.INBOX_MAX_CACHE_BYTES },
	});
	cli("cli-browser-without-request", j({ ...INBOX_CLI, operation: "browser" }), false);
	cli("cli-type-and-operation-bad", j({ ...INBOX_CLI, type: "x", operation: "bogus" }), false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

const MESSAGE = { id: "m1", from: "a@example.com", subject: "s", snippet: "x", folderId: "f" };
const FOLDER = { id: "f1", name: "Inbox" };
const FILTER = { id: "r1", name: "rule", enabled: true, conditions: ["c"], actions: ["a"] };
const RESPONSE_LIMIT = 786_432;
const CONDITION_UNIT = `"${"x".repeat(4000)}",`;

function sizedResponse(target: number, variant: "compact" | "spaced"): { input: string; count: number } {
	const head = variant === "compact" ? `{"filter":{"id":"r1","name":"rule","enabled":true,"conditions":[@@PAD@@"TAIL"],"actions":[]}}` : `{ "hasMore" : true ,\n\t"filter" : { "id":"r1", "name":"rule", "enabled":true, "conditions":[ @@PAD@@ "\\ud800TAIL" ] , "actions":[ ] } ,\r\n "hasMore" : false }`;
	const measure = (count: number, tail: number) =>
		Buffer.byteLength(JSON.stringify(JSON.parse(head.replace("@@PAD@@", CONDITION_UNIT.repeat(count)).replace("TAIL", "y".repeat(tail)))));
	const empty = measure(0, 0);
	const unit = measure(1, 0) - empty;
	let count = Math.floor((target - empty) / unit);
	if ((target - empty) % unit === 0) count -= 1;
	const tail = target - measure(count, 0);
	return { input: head.replace("TAIL", "y".repeat(tail)), count };
}

function inboxResponseSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const add = piAdder(specs, "inbox-format/validateInboxBrowserResponse");
	add("response-empty", j({}), true);
	add("response-folders", j({ folders: [FOLDER, { ...FOLDER, id: "f2", type: "label", path: "a/b", parentId: "f1", total: 3, unread: 0, aliases: ["x"] }] }), true);
	add("response-folder-total-1-point-0", raw({ folder: { ...FOLDER, total: 7 } }, ['"total":7', '"total":1.0']), true, { edge: ["integer-1-point-0"] });
	add("response-filters", j({ filters: [FILTER, { ...FILTER, id: "r2", sequence: 0, conditions: [], actions: [] }] }), true);
	add(
		"response-messages",
		j({ messages: [MESSAGE, { ...MESSAGE, id: "m2", from: "", subject: "", snippet: "", read: true, isRead: false, categories: ["c"], labels: [], threadId: "t" }], hasMore: true }),
		true,
	);
	add("response-message-lone-surrogate-snippet", raw({ messages: [{ ...MESSAGE, snippet: "@@" }] }, ['"@@"', '"\\ud800"']), true, { edge: ["lone-surrogate"] });
	add("response-folders-at-2000", `{"folders":[@@PAD@@${j(FOLDER)}]}`, true, { pad: { unit: `${j(FOLDER)},`, count: 1999 } });
	const at = sizedResponse(RESPONSE_LIMIT, "compact");
	add("response-at-786432", at.input, true, { pad: { unit: CONDITION_UNIT, count: at.count }, bytes: RESPONSE_LIMIT, edge: ["inbox-response-at-786432"] });
	const over = sizedResponse(RESPONSE_LIMIT + 1, "compact");
	add("response-over-786432", over.input, false, { pad: { unit: CONDITION_UNIT, count: over.count }, bytes: RESPONSE_LIMIT + 1, edge: ["inbox-response-over-786432"] });
	const spacedAt = sizedResponse(RESPONSE_LIMIT, "spaced");
	add("response-spaced-duplicate-surrogate-at-786432", spacedAt.input, true, {
		pad: { unit: CONDITION_UNIT, count: spacedAt.count },
		bytes: RESPONSE_LIMIT,
		edge: ["inbox-response-at-786432", "white-space", "duplicate-key", "lone-surrogate"],
	});
	const spacedOver = sizedResponse(RESPONSE_LIMIT + 1, "spaced");
	add("response-spaced-duplicate-surrogate-over-786432", spacedOver.input, false, {
		pad: { unit: CONDITION_UNIT, count: spacedOver.count },
		bytes: RESPONSE_LIMIT + 1,
		edge: ["inbox-response-over-786432", "white-space", "duplicate-key", "lone-surrogate"],
	});
	add("response-null", "null", false);
	add("response-truncated", `{"messages":[`, false, { parse: "fail" });
	add("response-byte-order-mark", "\ufeff{}", false, { parse: "fail" });
	add("response-array", "[]", false);
	add("response-unknown-field", j({ extra: 1 }), false);
	add("response-integer-like-unknown-field", j({ zz: 1, 3: 1 }), false);
	add("response-folders-not-array", j({ folders: {} }), false);
	add("response-folders-over-2000", `{"folders":[@@PAD@@${j(FOLDER)}]}`, false, { pad: { unit: `${j(FOLDER)},`, count: 2000 } });
	add("response-filters-null", j({ filters: null }), false);
	add("response-messages-over-200", j({ messages: Array(201).fill(MESSAGE) }), false);
	add("response-folder-string", j({ folders: ["f"] }), false);
	add("response-folder-unknown-field", j({ folder: { ...FOLDER, color: "red" } }), false);
	add("response-folder-id-missing", j({ folder: { name: "n" } }), false);
	add("response-folder-name-blank", j({ folder: { ...FOLDER, name: " " } }), false);
	add("response-folder-path-over-1024", j({ folder: { ...FOLDER, path: "p".repeat(1025) } }), false);
	add("response-folder-type-bogus", j({ folder: { ...FOLDER, type: "x" } }), false);
	add("response-folder-total-1-point-5", j({ folder: { ...FOLDER, total: 1.5 } }), false, { edge: ["integer-1-point-5"] });
	add("response-folder-unread-negative", j({ folder: { ...FOLDER, unread: -1 } }), false);
	add("response-folder-aliases-over-64", j({ folder: { ...FOLDER, aliases: Array(65).fill("a") } }), false);
	add("response-filter-unknown-field", j({ filter: { ...FILTER, html: "<p>" } }), false);
	add("response-filter-id-number", j({ filter: { ...FILTER, id: 1 } }), false);
	add("response-filter-enabled-number", j({ filter: { ...FILTER, enabled: 1 } }), false);
	add("response-filter-conditions-missing", j({ filter: { ...FILTER, conditions: undefined } }), false);
	add("response-filter-action-empty", j({ filter: { ...FILTER, actions: [""] } }), false);
	add("response-filter-sequence-string", j({ filter: { ...FILTER, sequence: "1" } }), false);
	add("response-message-unknown-field", j({ messages: [{ ...MESSAGE, body: "message-body-secret-11" }] }), false, { secrets: ["message-body-secret-11"] });
	add("response-message-id-missing", j({ messages: [{ ...MESSAGE, id: undefined }] }), false);
	add("response-message-folder-id-empty", j({ messages: [{ ...MESSAGE, folderId: "" }] }), false);
	add("response-message-from-number", j({ messages: [{ ...MESSAGE, from: 1 }] }), false);
	add("response-message-subject-over-2048", j({ messages: [{ ...MESSAGE, subject: "s".repeat(2049) }] }), false);
	add("response-message-snippet-over-4096", j({ messages: [{ ...MESSAGE, snippet: "x".repeat(4097) }] }), false);
	add("response-message-thread-id-empty", j({ messages: [{ ...MESSAGE, threadId: "" }] }), false);
	add("response-message-read-string", j({ messages: [{ ...MESSAGE, read: "yes" }] }), false);
	add("response-message-is-read-string", j({ messages: [{ ...MESSAGE, isRead: "yes" }] }), false);
	add("response-message-labels-over-100", j({ messages: [{ ...MESSAGE, labels: Array(101).fill("l") }] }), false);
	add("response-has-more-number", j({ hasMore: 1 }), false);
	add("response-unknown-field-and-has-more-bad", j({ extra: 1, hasMore: 1 }), false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

function inboxWireSpecs(): PiSpec[] {
	const specs: PiSpec[] = [];
	const add = piAdder(specs, "inbox-format/INBOX_WIRE");
	const envelope = { sessionId: "s-1", protocolVersion: 1 };
	const request = { ...envelope, type: "inbox-browser-request", requestId: "req-1", request: { operation: "session-status" } };
	const result = { ...envelope, type: "inbox-browser-result", token: "t-1", requestId: "req-1", ok: true, data: { folders: [FOLDER] } };
	const failed = { ...envelope, type: "inbox-browser-result", token: "t-1", requestId: "req-1", ok: false, error: "Mail tab not found." };
	const req = (name: string, value: unknown, expect: boolean, extra: Partial<PiSpec> = {}) => add(name, j(value), expect, { type: request.type, ...extra });
	const res = (name: string, value: unknown, expect: boolean, extra: Partial<PiSpec> = {}) => add(name, j(value), expect, { type: result.type, ...extra });
	req("request", request, true);
	req("request-extra-member-unchecked", { ...request, extra: 1 }, true);
	req("request-request-id-empty", { ...request, requestId: "" }, false);
	req("request-request-id-over-128", { ...request, requestId: "r".repeat(129) }, false);
	req("request-request-missing", { ...request, request: undefined }, false);
	req("request-operation-bogus", { ...request, request: { operation: "nope" } }, false);
	req("request-request-id-and-request-bad", { ...request, requestId: "", request: null }, false, { edge: [PI_TWO_ERRORS] });
	res("result-ok", result, true);
	res("result-error", failed, true);
	res("result-request-id-number", { ...result, requestId: 5 }, false);
	res("result-ok-string", { ...result, ok: "true" }, false);
	res("result-ok-with-error", { ...result, error: "x" }, false);
	res("result-ok-without-data", { ...result, data: undefined }, false);
	res("result-ok-bad-data", { ...result, data: { folders: [{ name: "n" }] } }, false);
	res("result-failed-with-data", { ...failed, data: {} }, false);
	res("result-failed-without-error", { ...failed, error: undefined }, false);
	res("result-error-blank", { ...failed, error: "　" }, false);
	res("result-error-over-2048", { ...failed, error: "e".repeat(2049) }, false);
	res("result-unknown-field", { ...failed, extra: 1 }, false);
	res("result-ok-error-and-unknown-field", { ...result, error: "x", extra: 1 }, false, { edge: [PI_TWO_ERRORS] });
	return specs;
}

function piSectioned(file: string, specs: PiSpec[], constants: Set<string>): { rows: Array<Record<string, unknown>> } {
	const names = new Set<string>();
	return {
		rows: specs.map((spec) => {
			if (names.has(spec.name)) throw new Error(`${file}: duplicate row name ${spec.name}`);
			names.add(spec.name);
			return piRow(spec, constants.has(spec.exports[0] as string));
		}),
	};
}

function piManifest(area: "proto" | "inbox", rows: Array<Record<string, unknown>>): Record<string, unknown> {
	const { module: name, registered } = PROTO_INBOX_REGISTRY[area];
	const covered = new Map<string, { valid: boolean; invalid: boolean }>();
	for (const row of rows) {
		for (const key of row.exports as string[]) {
			const entry = covered.get(key) ?? { valid: false, invalid: false };
			if (row.valid) entry.valid = true;
			else entry.invalid = true;
			covered.set(key, entry);
		}
	}
	const out: Record<string, Mark> = {};
	for (const key of Object.keys(registered.module)) {
		const mark = registered.marks[key];
		if (mark === undefined) throw new Error(`${name}/${key} has no mark; add it to PROTO_INBOX_REGISTRY of scripts/daemon-wire-fixtures.ts`);
		if (mark.mark === "validator") {
			const seen = covered.get(`${name}/${key}`);
			if (!seen?.valid || !seen.invalid) throw new Error(`${name}/${key} is marked validator but lacks a valid and an invalid fixture`);
			out[key] = { mark: "validator" };
		} else if (mark.mark === "constant") out[key] = { mark: "constant", value: JSON.parse(JSON.stringify(registered.module[key])) };
		else out[key] = mark;
	}
	for (const key of Object.keys(registered.marks)) if (!(key in registered.module)) throw new Error(`${name}/${key} is marked but the module has no such export`);
	return { modules: { [name]: out } };
}

export function protoInboxFixtureFiles(): Record<string, string> {
	const out: Record<string, string> = {};
	const areas: Record<"proto" | "inbox", Record<string, PiSpec[]>> = {
		proto: {
			"cli-requests": protoCliSpecs(),
			"marked-urls": protoUrlSpecs(),
			browser: protoBrowserSpecs(),
			frames: protoWireSpecs(),
			constants: constantPiSpecs("proto"),
		},
		inbox: {
			store: inboxStoreSpecs(),
			requests: inboxRequestSpecs(),
			responses: inboxResponseSpecs(),
			frames: inboxWireSpecs(),
			constants: constantPiSpecs("inbox"),
		},
	};
	for (const [area, files] of Object.entries(areas) as Array<["proto" | "inbox", Record<string, PiSpec[]>]>) {
		const { module, registered } = PROTO_INBOX_REGISTRY[area];
		const constants = new Set(Object.entries(registered.marks).filter(([, mark]) => mark.mark === "constant").map(([key]) => `${module}/${key}`));
		const sectioned = Object.fromEntries(Object.entries(files).map(([file, specs]) => [file, piSectioned(file, specs, constants)]));
		out[`wire/${area}/manifest.json`] = render(piManifest(area, Object.values(sectioned).flatMap(({ rows }) => rows)));
		for (const [file, content] of Object.entries(sectioned)) out[`wire/${area}/${file}.json`] = render(content);
	}
	return out;
}

export const wireProtoInboxArea: FixtureArea = { name: "wire-proto-inbox", dirs: ["wire/proto", "wire/inbox"], files: () => protoInboxFixtureFiles() };
