import * as assertModule from "../pkg/common/src/assert";
import * as chatFormat from "../pkg/common/src/chat-format";
import * as chatFrame from "../pkg/common/src/chat-frame";
import * as cliWire from "../pkg/common/src/cli-wire";
import * as credentialsFormat from "../pkg/common/src/credentials-format";
import { INBOX_WIRE } from "../pkg/common/src/inbox-format";
import { PROTO_WIRE, validateProtoIdentifier } from "../pkg/common/src/proto-format";
import * as pwExt from "../pkg/common/src/pw-ext-credential-format";
import { PW_EXT_WIRE } from "../pkg/common/src/pw-ext-format";
import * as sessionConnect from "../pkg/common/src/session-connect";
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
			return attempt(() => validateHandFrame(value));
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
