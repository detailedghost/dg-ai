import { CHAT_MAX_PAYLOAD_BYTES } from "../pkg/common/src/chat-format";
import { DG_CHROME_EXTENSION_ORIGIN } from "../pkg/common/src/extension-id";
import { WS_PAYLOAD_HEADROOM_BYTES } from "../pkg/dg-daemon/src/server/http";
import { type CliOpen, recordLive, RELAY_FILES, type Scenario, type Step } from "../pkg/dg-daemon/__tests__/native/ws-transcript";
import type { FixtureArea } from "./daemon-fixtures";

type RelayFile = (typeof RELAY_FILES)[number];

const CLOCK_START = "2026-03-14T09:00:00.000Z";
const EXTENSION = "@@extension-origin@@";
const LOCAL = "@@local-origin@@";
const RECORD_CONCURRENCY = 6;
const SESSION_ID_CHARS = 36;
const TOKEN_CHARS = 43;
const SESSION_ID_CAP = 10_000;
const PW_EXT_VERSION = "9.12.0";
const OLD_VERSION = "7.99.0";
const SLUG = "account-summary-1a2b3c4d";
const MARKED_URL = "https://example.test/account#_proto=fixture";
const DG_SITE_ALIVE = { verb: "dg-site", mode: "alive", session: "default" };
const CORE_VERBS = ["current", "tabs", "new", "select", "close", "snapshot", "click", "fill", "type", "upload"];

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const idOf = (name: string): string => `@@id:${name}@@`;
const tokenOf = (name: string): string => `@@token:${name}@@`;
const envelope = (name: string) => ({ sessionId: idOf(name), protocolVersion: 1 });
const authed = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ type, ...envelope(name), token: tokenOf(name), ...extra });

const send = (socket: string, frame: Record<string, unknown>): Step => ({ op: "send", socket, frame });
const sendText = (socket: string, text: string): Step => ({ op: "send", socket, text });
const expectFrame = (socket: string): Step => ({ op: "expect", socket, frame: {} });
const none = (socket: string): Step => ({ op: "expectNone", socket });
const advance = (ms: number): Step => ({ op: "advance", ms });
const close = (socket: string): Step => ({ op: "close", socket });
const page = (socket: string, session: string): Step[] => [
	{ op: "open", socket, origin: LOCAL, token: { session, via: "query" }, expect: { status: 0 } },
	send(socket, { type: "connect", sessionId: idOf(session), token: tokenOf(session), protocolVersion: 1 }),
	expectFrame(socket),
];
const cli = (socket: string, session = "A"): Step => ({ op: "open", socket, kind: "cli", origin: null, session, token: { session }, expect: { status: 0 } }) as CliOpen;
const extension = (socket: string, version: string | undefined = PW_EXT_VERSION, session = "A", extra: Record<string, unknown> = {}): Step[] => [
	{ op: "open", socket, origin: EXTENSION, expect: { status: 0 } },
	send(socket, {
		type: "connect",
		sessionId: idOf(session),
		token: tokenOf(session),
		protocolVersion: 1,
		...(version === undefined ? {} : { extensionVersion: version }),
		...extra,
	}),
	expectFrame(socket),
	expectFrame(socket),
];

const pw = (requestId: string, request: Record<string, unknown> = { verb: "current" }, timeoutMs = 60_000) => ({
	type: "cli-pw-ext-request",
	requestId,
	request,
	timeoutMs,
});
const inbox = (requestId: string, timeoutMs = 60_000) => ({
	type: "cli-inbox-request",
	requestId,
	operation: "browser",
	request: { operation: "list-folders" },
	timeoutMs,
});
const proto = (requestId: string, timeoutMs = 60_000) => ({ type: "cli-proto-request", requestId, phase: "scrape", slug: SLUG, markedUrl: MARKED_URL, timeoutMs });
const pwResult = (requestId: string, session = "A") => authed(session, "pw-ext-browser-result", { requestId, ok: true, data: { text: "### Page" } });
const inboxResult = (requestId: string, data: unknown = { folders: [{ id: "folder-a", name: "Reviewed" }] }) =>
	authed("A", "inbox-browser-result", { requestId, ok: true, data });
const protoResult = (requestId: string) =>
	authed("A", "proto-browser-result", { requestId, ok: true, data: { kind: "verdict", verdict: { slug: SLUG, action: "approve", selectedKey: "compact", ts: 1 } } });
const inboxOperation = (requestId: string, operation: string, extra: Record<string, unknown> = {}) => ({ type: "cli-inbox-request", requestId, operation, ...extra });

const profile = (provider: string) => ({
	provider,
	[provider]: {
		clientId: "fixture-client-id-9f3a",
		authMode: "browser",
		redirectUri: "http://localhost:8765/oauth/callback",
		scopes: ["https://www.googleapis.com/auth/gmail.modify"],
		pageSize: 100,
		clientSecretEnv: "DG_INBOX_GMAIL_CLIENT_SECRET",
	},
});

const FILL = "@@fill@@";

/** Writes a frame as text whose resolved form is exactly `bytes` long, padding the fill marker with a repeated letter. */
function sized(frame: Record<string, unknown>, bytes: number): string {
	const text = JSON.stringify(frame);
	const resolved = text.replaceAll(idOf("A"), "i".repeat(SESSION_ID_CHARS)).replaceAll(tokenOf("A"), "t".repeat(TOKEN_CHARS)).replace(FILL, "");
	const pad = bytes - Buffer.byteLength(resolved, "utf8");
	if (pad < 1) throw new Error(`frame is already ${bytes - pad} bytes`);
	return text.replace(FILL, `@@repeat:${pad}:A@@`);
}

const oversizedPw = (requestId: string, bytes: number, token = tokenOf("A")) =>
	sized({ ...authed("A", "pw-ext-browser-result", { requestId, ok: true, data: { text: "x", image: `data:image/png;base64,${FILL}` } }), token }, bytes);

const A = { name: "A", cwd: "@@cwd@@/a", agentIdentity: "alpha" };

const scenario = (name: string, steps: Step[], rest: Partial<Scenario> = {}): Scenario => ({
	name,
	randomSeed: 1,
	clockStart: CLOCK_START,
	sessions: [A],
	...rest,
	steps,
});

const DEFS: Record<RelayFile, Scenario[]> = {
	checks: [
		scenario("relay-no-extension", [
			cli("C"),
			send("C", pw("p-1")),
			expectFrame("C"),
			send("C", inbox("i-1")),
			expectFrame("C"),
			send("C", proto("x-1")),
			expectFrame("C"),
			none("C"),
		]),
		scenario("relay-old-extension", [
			cli("C"),
			...extension("E", "1.10.99"),
			send("C", pw("p-1")),
			expectFrame("C"),
			send("C", inbox("i-1")),
			expectFrame("C"),
			none("E"),
		]),
		scenario("relay-two-extension-peers", [
			cli("C"),
			...extension("E"),
			...extension("F"),
			send("C", pw("p-1")),
			expectFrame("C"),
			send("C", inbox("i-1")),
			expectFrame("C"),
			send("C", proto("x-1")),
			expectFrame("C"),
			none("E"),
			none("F"),
		]),
		scenario("relay-refused-version-burns-id", [cli("C"), ...extension("E", OLD_VERSION), send("C", pw("p-1")), expectFrame("C"), send("C", pw("p-1")), expectFrame("C"), none("E")]),
		scenario("relay-verb-not-listed", [
			cli("C"),
			...extension("E", PW_EXT_VERSION, "A", { pwExtVerbs: CORE_VERBS }),
			send("C", pw("p-1", { verb: "count", target: "#q" })),
			expectFrame("C"),
			send("C", pw("p-2", { verb: "tabs" })),
			expectFrame("E"),
			none("C"),
		]),
		scenario("relay-dg-site-listed", [
			cli("C"),
			...extension("E", PW_EXT_VERSION, "A", { pwExtVerbs: [...CORE_VERBS, "dg-site"] }),
			send("C", pw("p-1", DG_SITE_ALIVE)),
			expectFrame("E"),
			send("E", pwResult("p-1")),
			expectFrame("C"),
		]),
		scenario("relay-dg-site-peer-without-the-verb", [
			cli("C"),
			...extension("E", PW_EXT_VERSION, "A", { pwExtVerbs: CORE_VERBS }),
			send("C", pw("p-1", DG_SITE_ALIVE)),
			expectFrame("C"),
			none("E"),
		]),
		scenario("relay-dg-site-peer-with-no-verb-list", [cli("C"), ...extension("E"), send("C", pw("p-1", DG_SITE_ALIVE)), expectFrame("C"), none("E")]),
		scenario("relay-proto-duplicate-same-requester", [
			cli("C"),
			...extension("E"),
			send("C", proto("x-1")),
			expectFrame("E"),
			send("C", proto("x-1")),
			none("E"),
			none("C"),
			send("E", protoResult("x-1")),
			expectFrame("C"),
			none("C"),
		]),
		scenario("relay-proto-duplicate-other-requester", [
			cli("C"),
			cli("D"),
			...extension("E"),
			send("C", proto("x-1")),
			expectFrame("E"),
			send("D", proto("x-1")),
			expectFrame("D"),
			send("E", protoResult("x-1")),
			expectFrame("C"),
			none("D"),
		]),
		scenario("relay-used-request-id", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("E", pwResult("p-1")),
			expectFrame("C"),
			send("C", pw("p-1")),
			expectFrame("C"),
			none("E"),
		]),
		scenario("relay-cap-requester", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("C", pw("p-2")),
			expectFrame("E"),
			send("C", pw("p-3")),
			expectFrame("C"),
			none("E"),
		]),
		scenario("relay-cap-pending", [
			...Array.from({ length: 9 }, (_, at) => cli(`C${at}`)),
			...extension("E"),
			...Array.from({ length: 8 }, (_, at) => [send(`C${at}`, pw(`p-${at}-a`)), expectFrame("E"), send(`C${at}`, pw(`p-${at}-b`)), expectFrame("E")]).flat(),
			send("C8", pw("p-late")),
			expectFrame("C8"),
			none("E"),
		]),
		scenario(
			"relay-cap-session-ids",
			[
				cli("C"),
				...extension("E", OLD_VERSION),
				{ op: "repeat", count: SESSION_ID_CAP, steps: [send("C", pw("id-@@n@@"))] },
				{
					op: "repeat",
					count: SESSION_ID_CAP,
					steps: [
						{
							op: "expect",
							socket: "C",
							frame: {
								type: "cli-pw-ext-result",
								sessionId: idOf("A"),
								requestId: "id-@@n@@",
								ok: false,
								error: "pw --ext requires dg-ai-extension 8.0.0 or newer; update the extension, reload it, and reconnect this session.",
							},
						},
					],
				},
				send("C", pw("one-too-many")),
				expectFrame("C"),
				none("E"),
			],
			{ reducerOnly: true },
		),
	],
	ends: [
		scenario("relay-timeout-last-status", [
			cli("C"),
			...extension("E"),
			send("C", proto("x-1", 300)),
			expectFrame("E"),
			send("E", authed("A", "proto-browser-progress", { requestId: "x-1", status: "loading the page" })),
			advance(300),
			expectFrame("C"),
			none("E"),
		]),
		scenario(
			"relay-proto-fractional-timeout",
			[
				cli("C"),
				...extension("E"),
				send("C", proto("x-1", 1.5)),
				expectFrame("E"),
				advance(2),
				expectFrame("C"),
				send("C", proto("x-2", 0.5)),
				expectFrame("E"),
				advance(1),
				expectFrame("C"),
				none("E"),
			],
			{ reducerOnly: true },
		),
		scenario("relay-late-answer-after-timeout", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1", { verb: "current" }, 200)),
			expectFrame("E"),
			advance(200),
			expectFrame("E"),
			expectFrame("C"),
			send("E", pwResult("p-1")),
			none("C"),
			none("E"),
		]),
		scenario("relay-answer-ok-pw-ext", [cli("C"), ...extension("E"), send("C", pw("p-1")), expectFrame("E"), send("E", pwResult("p-1")), expectFrame("C"), none("C")]),
		scenario("relay-answer-ok-inbox", [cli("C"), ...extension("E"), send("C", inbox("i-1")), expectFrame("E"), send("E", inboxResult("i-1")), expectFrame("C"), none("C")]),
		scenario("relay-answer-ok-proto", [cli("C"), ...extension("E"), send("C", proto("x-1")), expectFrame("E"), send("E", protoResult("x-1")), expectFrame("C"), none("C")]),
		scenario("relay-cancel", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("C", { type: "cli-pw-ext-cancel", requestId: "p-1" }),
			expectFrame("E"),
			none("C"),
			send("E", pwResult("p-1")),
			none("C"),
		]),
		scenario("relay-requester-closes", [
			cli("C"),
			cli("D"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("C", inbox("i-1")),
			expectFrame("E"),
			close("C"),
			expectFrame("E"),
			none("E"),
			send("E", pwResult("p-1")),
			none("D"),
		]),
		scenario("relay-extension-closes", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("C", proto("x-1")),
			expectFrame("E"),
			close("E"),
			expectFrame("C"),
			expectFrame("C"),
			none("C"),
		]),
		scenario("relay-session-close-two-features", [
			...page("P", "A"),
			cli("C"),
			expectFrame("P"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			send("C", inbox("i-1")),
			expectFrame("E"),
			send("P", authed("A", "session-close")),
			expectFrame("C"),
			expectFrame("C"),
			expectFrame("C"),
		]),
		scenario("relay-result-validation-failure-stays-pending", [
			cli("C"),
			...extension("E"),
			send("C", inbox("i-1", 1000)),
			expectFrame("E"),
			send("E", inboxResult("i-1", { messages: [{ id: "m", body: "raw" }] })),
			expectFrame("E"),
			none("C"),
			advance(1000),
			expectFrame("C"),
		]),
	],
	oversize: [
		scenario("relay-oversize-1048577", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			sendText("E", oversizedPw("p-1", CHAT_MAX_PAYLOAD_BYTES + 1)),
			expectFrame("C"),
			expectFrame("E"),
			none("C"),
		]),
		scenario("relay-oversize-1052672", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			sendText("E", oversizedPw("p-1", CHAT_MAX_PAYLOAD_BYTES + WS_PAYLOAD_HEADROOM_BYTES)),
			expectFrame("C"),
			expectFrame("E"),
			none("C"),
		]),
		scenario("relay-oversize-not-json", [
			cli("C"),
			...extension("E"),
			send("C", proto("x-1")),
			expectFrame("E"),
			send("C", proto("x-2")),
			expectFrame("E"),
			send("C", inbox("i-1")),
			expectFrame("E"),
			sendText("E", `@@repeat:${CHAT_MAX_PAYLOAD_BYTES + 1}:x@@`),
			expectFrame("C"),
			expectFrame("C"),
			expectFrame("E"),
			none("C"),
		]),
		scenario("relay-oversize-wrong-token", [
			cli("C"),
			...extension("E"),
			send("C", pw("p-1")),
			expectFrame("E"),
			sendText("E", oversizedPw("p-1", CHAT_MAX_PAYLOAD_BYTES + 1, "forged-token")),
			expectFrame("E"),
			none("C"),
			send("E", pwResult("p-1")),
			expectFrame("C"),
		]),
	],
	revoked: [
		scenario("relay-pw-ext-revoked", [
			cli("C"),
			...extension("E"),
			send("E", authed("A", "pw-ext-stop")),
			send("E", { ...authed("A", "pw-ext-stop"), token: "wrong-token" }),
			expectFrame("E"),
			send("C", pw("p-1", { verb: "tabs" })),
			expectFrame("C"),
			send("C", pw("p-2", { verb: "tabs" })),
			expectFrame("C"),
			send("C", inbox("i-1")),
			expectFrame("E"),
			none("E"),
		]),
		scenario("relay-pw-ext-stop", [
			cli("C"),
			...extension("E"),
			send("C", { ...authed("A", "pw-ext-stop") }),
			send("E", { ...authed("A", "pw-ext-stop"), token: "wrong-token" }),
			expectFrame("E"),
			send("C", pw("p-1", { verb: "tabs" })),
			expectFrame("E"),
			send("E", pwResult("p-1")),
			expectFrame("C"),
			send("E", authed("A", "pw-ext-stop")),
			send("E", { ...authed("A", "pw-ext-stop"), token: "wrong-token" }),
			expectFrame("E"),
			send("C", pw("p-2", { verb: "tabs" })),
			expectFrame("C"),
			none("E"),
		]),
	],
	"inbox-store": [
		scenario("relay-inbox-profile-operations", [
			cli("C"),
			send("C", inboxOperation("g-0", "profile-get", { name: "personal" })),
			expectFrame("C"),
			send("C", inboxOperation("s-1", "profile-set", { name: "personal", profile: profile("gmail") })),
			expectFrame("C"),
			send("C", inboxOperation("s-2", "profile-set", { name: "Work", profile: profile("outlook") })),
			expectFrame("C"),
			send("C", inboxOperation("g-1", "profile-get", { name: "personal" })),
			expectFrame("C"),
			send("C", inboxOperation("l-1", "profile-list")),
			expectFrame("C"),
			none("C"),
		]),
		scenario("relay-inbox-cache-operations", [
			cli("C"),
			send("C", inboxOperation("c-0", "cache-get", { name: "personal", provider: "gmail" })),
			expectFrame("C"),
			send("C", inboxOperation("c-1", "cache-set", { name: "personal", provider: "gmail", cache: "fixture-cache-gmail-58a4ab" })),
			expectFrame("C"),
			send("C", inboxOperation("c-2", "cache-set", { name: "personal", provider: "outlook", cache: "fixture-cache-outlook-77c1d0" })),
			expectFrame("C"),
			send("C", inboxOperation("c-3", "cache-get", { name: "personal", provider: "gmail" })),
			expectFrame("C"),
			send("C", inboxOperation("c-4", "cache-get", { name: "personal", provider: "outlook" })),
			expectFrame("C"),
			send("C", inboxOperation("c-5", "cache-set", { name: "personal", provider: "gmail", cache: "fixture-cache-gmail-second" })),
			expectFrame("C"),
			send("C", inboxOperation("c-6", "cache-get", { name: "personal", provider: "gmail" })),
			expectFrame("C"),
			none("C"),
		]),
	],
};

function abbreviate(value: unknown): unknown {
	if (typeof value === "string") return value.replaceAll(DG_CHROME_EXTENSION_ORIGIN, EXTENSION);
	if (Array.isArray(value)) return value.map(abbreviate);
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, abbreviate(item)]));
	return value;
}

async function recordAll(): Promise<Map<string, Scenario>> {
	const queue = Object.values(DEFS).flat();
	const done = new Map<string, Scenario>();
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < queue.length) {
			const def = queue[next++] as Scenario;
			try {
				const recorded = await recordLive(def);
				done.set(def.name, abbreviate(recorded) as Scenario);
			} catch (error) {
				throw new Error(`recording ${def.name} failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};
	await Promise.all(Array.from({ length: RECORD_CONCURRENCY }, worker));
	return done;
}

const RAW_SECRET = [/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/, /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/, /127\.0\.0\.1:\d{4,5}(?!\d)/];

export async function relayFixtureFiles(): Promise<Record<string, string>> {
	const recorded = await recordAll();
	const out: Record<string, string> = {};
	const manifest = {
		required: [] as string[],
		files: {} as Record<string, string[]>,
		limits: { chatMaxPayloadBytes: CHAT_MAX_PAYLOAD_BYTES, payloadHeadroomBytes: WS_PAYLOAD_HEADROOM_BYTES, sessionIdCap: SESSION_ID_CAP },
	};
	for (const file of RELAY_FILES) {
		const scenarios = DEFS[file].map((def) => recorded.get(def.name) as Scenario);
		manifest.files[file] = scenarios.map((item) => item.name);
		manifest.required.push(...manifest.files[file]);
		const body = render({ scenarios });
		const values = scenarios.reduce((text, item) => text.replaceAll(`"${item.name}"`, '""'), body);
		for (const pattern of RAW_SECRET) {
			if (pattern.test(values)) throw new Error(`relay/${file}.json holds a raw value matching ${pattern}`);
		}
		out[`relay/${file}.json`] = body;
	}
	out["relay/manifest.json"] = render(manifest);
	return out;
}

export const relayArea: FixtureArea = { name: "relay", dirs: ["relay"], files: relayFixtureFiles };
