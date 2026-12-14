import { DG_CHROME_EXTENSION_ORIGIN } from "../pkg/common/src/extension-id";
import { CHAT_MAX_MESSAGE_BODY_BYTES, CHAT_MAX_PAYLOAD_BYTES } from "../pkg/common/src/chat-format";
import { HISTORY_TAIL_ROW_LIMIT } from "../pkg/dg-daemon/src/server/frame-handlers";
import { WS_PAYLOAD_HEADROOM_BYTES } from "../pkg/dg-daemon/src/server/http";
import { type Manifest, recordLive, type Scenario, type Step, type TokenSpec, WS_FILES } from "../pkg/dg-daemon/__tests__/native/ws-transcript";
import type { FixtureArea } from "./daemon-fixtures";

type WsFile = (typeof WS_FILES)[number];
type FrameStep = Extract<Step, { op: "expect" }>;

const CLOCK_START = "2026-03-14T09:00:00.000Z";
const EXTENSION = "@@extension-origin@@";
const LOCAL = "@@local-origin@@";
const INVALID_FRAME_BUDGET = 10;
const AGENT_GONE_DELAY_MS = 100;
const ABNORMAL_CLOSE = 1006;
const RECORD_CONCURRENCY = 6;
const MAX_STEP_NAME = 40;

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const idOf = (name: string): string => `@@id:${name}@@`;
const tokenOf = (name: string): string => `@@token:${name}@@`;
const envelope = (name: string) => ({ sessionId: idOf(name), protocolVersion: 1 });
const authed = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ type, ...envelope(name), token: tokenOf(name), ...extra });

const open = (socket: string, origin: string | null, token?: TokenSpec): Step => ({
	op: "open",
	socket,
	origin,
	...(token ? { token } : {}),
	expect: { status: 0 },
});
const page = (socket: string, session: string): Step => open(socket, LOCAL, { session, via: "query" });
const extension = (socket: string): Step => open(socket, EXTENSION);
const send = (socket: string, frame: Record<string, unknown>): Step => ({ op: "send", socket, frame });
const sendText = (socket: string, body: string): Step => ({ op: "send", socket, text: body });
const expectFrame = (socket: string): Step => ({ op: "expect", socket, frame: {} });
const none = (socket: string): Step => ({ op: "expectNone", socket });
const config = (expectKeys?: string[], set?: Record<string, unknown>): Step => ({
	op: "config",
	...(set ? { set } : {}),
	...(expectKeys ? { expect: Object.fromEntries(expectKeys.map((key) => [key, null])) } : {}),
});
const owner = { "X-Dg-Owner-Token": "@@owner-token@@", "Content-Type": "application/json" };
const start = (cwd: string, bindSession: string): Step => ({
	op: "http",
	request: { method: "POST", path: "/start", headers: owner, body: JSON.stringify({ cwd }) },
	bindSession,
	expect: { status: 0 },
});

const connect = (socket: string, session: string, extra: Record<string, unknown> = {}): Step[] => [
	send(socket, { type: "connect", sessionId: idOf(session), token: tokenOf(session), protocolVersion: 1, ...extra }),
	expectFrame(socket),
];
const userMessage = (socket: string, session: string, messageId: string, body: string): Step =>
	send(socket, authed(session, "user-message", { messageId, body }));

const A = { name: "A", cwd: "@@cwd@@/a" };
const B = { name: "B", cwd: "@@cwd@@/b" };

const scenario = (name: string, steps: Step[], rest: Partial<Scenario> = {}): Scenario => {
	if (name.length > MAX_STEP_NAME) throw new Error(`scenario name too long: ${name}`);
	return { name, randomSeed: 1, clockStart: CLOCK_START, ...rest, steps };
};

const verbs = (count: number): string[] => Array.from({ length: count }, (_, at) => `v${at}`);

const LATER_SLICE_FRAMES: ReadonlyArray<[string, number, Record<string, unknown>]> = [
	["inbox-browser-result", 13, { requestId: "r1" }],
	["command-invocation", 17, { commandLabel: "x", params: {} }],
	["overwatch-open-result", 17, { requestId: "r1" }],
];

const PW_STORE = { requestId: "r1", site: "example.org", name: "login", value: "fixture-pw-ext-value-5b13d9", meta: {} };
const PW_READ = { requestId: "r2", site: "example.org", name: "pw/example.org/login" };

const laterSliceSteps = (): Step[] =>
	LATER_SLICE_FRAMES.flatMap(([type, slice, extra]): Step[] => [
		{ ...send("P", { type, ...envelope("A"), token: tokenOf("A"), ...extra }), pendingSlice: slice },
		{
			op: "expect",
			socket: "P",
			pendingSlice: slice,
			frame: { type: "error", ...envelope("A"), message: `frame type "${type}" is not actionable inbound` },
		},
	]);

const SEED_BODY_TWO_BYTE = `@@repeat:${CHAT_MAX_MESSAGE_BODY_BYTES / 2}:é@@`;
const SEED_BODY_THREE_BYTE = `@@repeat:${Math.floor(CHAT_MAX_MESSAGE_BODY_BYTES / 3)}:€@@a`;

const DEFS: Record<WsFile, Scenario[]> = {
	upgrade: [
		scenario("upgrade-pin-moz-origin", [open("E", "moz-extension://abc-123"), config(["pinnedOrigin"])]),
		scenario("upgrade-pin-chrome-origin", [extension("E"), config(["pinnedOrigin"])]),
		scenario("upgrade-chrome-origin-not-constant", [open("E", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), config(["pinnedOrigin"])]),
		scenario("upgrade-stale-chrome-pin-rewritten", [
			config(undefined, { pinnedOrigin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }),
			extension("E"),
			config(["pinnedOrigin"]),
		]),
		scenario("upgrade-pin-mismatch", [config(undefined, { pinnedOrigin: "moz-extension://pinned" }), open("E", "moz-extension://other")]),
		scenario("upgrade-foreign-host-refused", [
			{
				op: "http",
				request: { method: "GET", path: "/ws", headers: { Host: "evil.example:@@port@@", Origin: EXTENSION } },
				expect: { status: 0 },
			},
			config(["pinnedOrigin"]),
		]),
		scenario(
			"upgrade-local-page",
			[
				open("P1", LOCAL, { session: "A", via: "query" }),
				open("P2", LOCAL, { session: "A", via: "bearer" }),
				open("P3", LOCAL, { literal: "not-a-live-token", via: "query" }),
				open("P4", LOCAL),
				open("P5", null, { session: "A", via: "query" }),
				open("P6", "https://evil.example", { session: "A", via: "query" }),
				config(["pinnedOrigin"]),
			],
			{ sessions: [A] },
		),
		scenario("upgrade-get-without-upgrade", [
			{ op: "http", request: { method: "GET", path: "/ws", headers: { Origin: EXTENSION } }, expect: { status: 0 } },
			config(["pinnedOrigin"]),
		]),
	],
	handshake: [
		scenario("connect-accepted", [extension("E"), ...connect("E", "A", { extensionVersion: "1.2.3" })], {
			sessions: [A, { ...B, role: "orchestrator", agentIdentity: "claude", workset: "w1" }],
		}),
		scenario("connect-protocol-mismatch", [extension("E"), send("E", { type: "connect", sessionId: idOf("A"), token: tokenOf("A"), protocolVersion: 2 }), expectFrame("E")], { sessions: [A] }),
		scenario("connect-non-integer-protocol-version", [extension("E"), send("E", { type: "connect", sessionId: idOf("A"), token: tokenOf("A"), protocolVersion: 1.5 }), expectFrame("E")], {
			sessions: [A],
		}),
		scenario("connect-invalid-session", [extension("E"), send("E", { type: "connect", sessionId: idOf("A"), token: "not-the-session-token", protocolVersion: 1 }), expectFrame("E")], {
			sessions: [A],
		}),
		scenario(
			"connect-pins-origin-after-handshake",
			[extension("E"), config(undefined, { pinnedOrigin: null }), config(["pinnedOrigin"]), ...connect("E", "A"), config(["pinnedOrigin"])],
			{ sessions: [A] },
		),
		scenario(
			"connect-pw-ext-verb-limits",
			[
				extension("E"),
				...connect("E", "A", { pwExtVerbs: verbs(64) }),
				send("E", { type: "connect", sessionId: idOf("A"), token: tokenOf("A"), protocolVersion: 1, pwExtVerbs: verbs(65) }),
				expectFrame("E"),
				...connect("E", "A", { pwExtVerbs: ["@@repeat:32:a@@"] }),
				send("E", { type: "connect", sessionId: idOf("A"), token: tokenOf("A"), protocolVersion: 1, pwExtVerbs: ["@@repeat:33:a@@"] }),
				expectFrame("E"),
				send("E", { type: "connect", sessionId: idOf("A"), token: tokenOf("A"), protocolVersion: 1, pwExtVerbs: null }),
				expectFrame("E"),
			],
			{ sessions: [A] },
		),
		scenario("connect-empty-extension-version", [extension("E"), ...connect("E", "A", { extensionVersion: "" })], { sessions: [A] }),
	],
	link: [
		scenario(
			"link-ready-extension-peer",
			[extension("E"), send("E", { type: "link-ready" }), expectFrame("E"), expectFrame("E"), send("E", { type: "link-ping" }), none("E")],
			{ sessions: [A, B] },
		),
		scenario(
			"link-ready-page-and-stale-pin",
			[
				page("P", "A"),
				extension("E"),
				send("P", { type: "link-ready" }),
				none("P"),
				config(undefined, { pinnedOrigin: "moz-extension://elsewhere" }),
				send("E", { type: "link-ready" }),
				none("E"),
				send("P", { type: "link-ping" }),
				send("E", { type: "link-ping" }),
				none("P"),
				none("E"),
			],
			{ sessions: [A] },
		),
		scenario(
			"frame-before-link-ready",
			[extension("E"), userMessage("E", "A", "m1", "hello"), expectFrame("E"), send("E", { type: "link-ready" }), expectFrame("E")],
			{ sessions: [A] },
		),
		scenario("session-adopt-on-start", [extension("E"), send("E", { type: "link-ready" }), none("E"), start("@@cwd@@/b", "B"), expectFrame("E")]),
		scenario("start-extension-linked-false", [start("@@cwd@@/b", "B")]),
	],
	frames: [
		scenario("user-message-ack", [page("P", "A"), ...connect("P", "A"), userMessage("P", "A", "m1", "hello"), expectFrame("P")], { sessions: [A] }),
		scenario(
			"user-message-body-too-large",
			[page("P", "A"), ...connect("P", "A"), userMessage("P", "A", "m1", `@@repeat:${CHAT_MAX_MESSAGE_BODY_BYTES + 1}:a@@`), expectFrame("P")],
			{ sessions: [A] },
		),
		scenario(
			"history-request-order",
			[
				page("P", "A"),
				...connect("P", "A"),
				userMessage("P", "A", "m1", "one"),
				expectFrame("P"),
				userMessage("P", "A", "m2", "two"),
				expectFrame("P"),
				userMessage("P", "A", "m3", "three"),
				expectFrame("P"),
				send("P", authed("A", "history-request")),
				expectFrame("P"),
			],
			{ sessions: [A] },
		),
		scenario(
			"session-close-page",
			[
				extension("E"),
				page("P", "A"),
				...connect("P", "A"),
				send("P", authed("A", "session-close")),
				expectFrame("E"),
				expectFrame("P"),
				userMessage("P", "A", "m1", "late"),
				expectFrame("P"),
			],
			{ sessions: [A] },
		),
		scenario(
			"session-close-unknown",
			[page("Q", "A"), send("Q", { type: "session-close", sessionId: "unknown-session", protocolVersion: 1, token: "unknown-token" }), expectFrame("Q")],
			{ sessions: [A] },
		),
		scenario(
			"session-disconnect-ws",
			[page("P", "A"), ...connect("P", "A"), send("P", authed("A", "session-disconnect")), expectFrame("P"), userMessage("P", "A", "m1", "late"), expectFrame("P")],
			{ sessions: [A] },
		),
		scenario(
			"config-frames",
			[
				extension("E"),
				page("P", "A"),
				...connect("E", "A"),
				...connect("P", "A"),
				send("P", authed("A", "config-get", { key: "nope" })),
				expectFrame("P"),
				send("P", authed("A", "config-set", { key: "nope", value: "x" })),
				expectFrame("P"),
				send("E", authed("A", "config-set", { key: "nope", value: "x" })),
				expectFrame("E"),
				{ ...send("E", authed("A", "config-get", { key: "assetDirectory" })), pendingSlice: 14 },
				{
					op: "expect",
					socket: "E",
					pendingSlice: 14,
					frame: { type: "config-result", ...envelope("A"), key: "assetDirectory", error: 'unknown config key "assetDirectory"' },
				},
				{ ...send("E", authed("A", "config-set", { key: "assetDirectory", value: "@@cwd@@" })), pendingSlice: 14 },
				{
					op: "expect",
					socket: "E",
					pendingSlice: 14,
					frame: { type: "config-result", ...envelope("A"), key: "assetDirectory", error: 'unknown config key "assetDirectory"' },
				},
			],
			{ sessions: [A] },
		),
		scenario("session-create-on-ws", [page("P", "A"), ...connect("P", "A"), send("P", authed("A", "session-create", { role: "agent" })), expectFrame("P")], { sessions: [A] }),
		scenario(
			"keepalive-no-reply",
			[page("P", "A"), ...connect("P", "A"), send("P", authed("A", "keepalive")), none("P"), send("P", authed("A", "history-request")), expectFrame("P")],
			{ sessions: [A] },
		),
		scenario(
			"protocol-mismatch-and-unknown-type",
			[
				page("P", "A"),
				...connect("P", "A"),
				send("P", { ...authed("A", "user-message", { messageId: "m1", body: "x" }), protocolVersion: 2 }),
				expectFrame("P"),
				send("P", { type: "bogus-frame", ...envelope("A") }),
				expectFrame("P"),
			],
			{ sessions: [A] },
		),
		scenario("later-slice-frames", [page("P", "A"), ...connect("P", "A"), ...laterSliceSteps()], { sessions: [A] }),
		scenario("credentials-request-invalid", [page("P", "A"), ...connect("P", "A"), send("P", authed("A", "cli-credentials-request", { requestId: "r1" })), expectFrame("P")], {
			sessions: [A],
		}),
		scenario(
			"pw-ext-credential-frames",
			[
				extension("E"),
				...connect("E", "A"),
				send("E", authed("A", "pw-ext-credential-store", PW_STORE)),
				expectFrame("E"),
				send("E", authed("A", "pw-ext-credential-read", PW_READ)),
				expectFrame("E"),
				send("E", authed("A", "pw-ext-credential-read", { ...PW_READ, check: true })),
				expectFrame("E"),
				send("E", authed("A", "pw-ext-credential-read", { ...PW_READ, site: "other.example" })),
				expectFrame("E"),
				send("E", authed("A", "pw-ext-credential-read", { ...PW_READ, name: "pw/example.org/absent" })),
				expectFrame("E"),
				page("P", "A"),
				...connect("P", "A"),
				send("P", authed("A", "pw-ext-credential-store", PW_STORE)),
				expectFrame("P"),
				send("P", authed("A", "pw-ext-credential-read", PW_READ)),
				expectFrame("P"),
			],
			{ sessions: [A] },
		),
	],
	events: [
		scenario(
			"session-closed-sigterm",
			[
				extension("E"),
				page("P", "A"),
				page("Q", "A"),
				...connect("E", "A"),
				...connect("P", "A"),
				{ op: "sigterm" },
				expectFrame("P"),
				none("E"),
				none("Q"),
			],
			{ sessions: [A] },
		),
		scenario(
			"session-closed-other-reason",
			[extension("E"), page("P", "A"), ...connect("P", "A"), send("P", authed("A", "session-close")), expectFrame("E"), expectFrame("P")],
			{ sessions: [A] },
		),
		scenario(
			"session-list-on-change",
			[page("P", "A"), page("Q", "A"), ...connect("P", "A"), send("P", { type: "link-ready" }), start("@@cwd@@/b", "B"), expectFrame("P"), none("Q")],
			{ sessions: [A] },
		),
	],
	limits: [
		scenario(
			"invalid-frame-budget-malformed-json",
			[
				page("P", "A"),
				...Array.from({ length: INVALID_FRAME_BUDGET }, () => sendText("P", "{")),
				none("P"),
				sendText("P", "{"),
				{ op: "expectClose", socket: "P", code: 0 },
			],
			{ sessions: [A] },
		),
		scenario(
			"invalid-frame-budget-error-frames",
			[
				page("P", "A"),
				...Array.from({ length: INVALID_FRAME_BUDGET + 1 }, (): Step[] => [send("P", { type: "bogus-frame", ...envelope("A") }), expectFrame("P")]).flat(),
				{ op: "expectClose", socket: "P", code: 0 },
			],
			{ sessions: [A] },
		),
		scenario(
			"payload-over-chat-max",
			[page("P", "A"), sendText("P", `@@repeat:${CHAT_MAX_PAYLOAD_BYTES + 1}:a@@`), expectFrame("P"), ...connect("P", "A")],
			{ sessions: [A] },
		),
		scenario("payload-over-host-cap", [page("P", "A"), sendText("P", `@@repeat:${CHAT_MAX_PAYLOAD_BYTES + WS_PAYLOAD_HEADROOM_BYTES + 1}:a@@`), { op: "expectClose", socket: "P", code: 0 }], {
			sessions: [A],
		}),
		scenario("history-request-limit-and-cut", [page("P", "A"), ...connect("P", "A"), send("P", authed("A", "history-request")), expectFrame("P")], {
			sessions: [A],
			seed: {
				userMessages: [
					{ session: "A", count: 6, idPrefix: "seed-a", body: SEED_BODY_TWO_BYTE },
					{ session: "A", count: 6, idPrefix: "seed-b", body: SEED_BODY_THREE_BYTE },
				],
			},
		}),
	],
};

const bodyPlaceholders = (scenarioDef: Scenario): Map<string, string> => {
	const map = new Map<string, string>();
	for (const seed of scenarioDef.seed?.userMessages ?? []) {
		const expanded = seed.body.replace(/@@repeat:(\d+):([^@]*)@@/g, (_, count: string, piece: string) => piece.repeat(Number(count)));
		map.set(expanded, seed.body);
	}
	return map;
};

function abbreviate(value: unknown, bodies: Map<string, string>): unknown {
	if (typeof value === "string") return bodies.get(value) ?? value.replaceAll(DG_CHROME_EXTENSION_ORIGIN, EXTENSION);
	if (Array.isArray(value)) return value.map((item) => abbreviate(item, bodies));
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value).map(([key, item]) => [key, abbreviate(item, bodies)] as const);
		const out = Object.fromEntries(entries);
		if (out.op === "expectClose" && out.code === ABNORMAL_CLOSE) out.reason = null;
		return out;
	}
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
				const bodies = bodyPlaceholders(def);
				done.set(def.name, { ...recorded, steps: recorded.steps.map((step) => abbreviate(step, bodies) as Step) });
			} catch (error) {
				throw new Error(`recording ${def.name} failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};
	await Promise.all(Array.from({ length: RECORD_CONCURRENCY }, worker));
	return done;
}

const RAW_SECRET = [/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/, /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/, /127\.0\.0\.1:\d{4,5}(?!\d)/];

export async function wsFixtureFiles(): Promise<Record<string, string>> {
	const recorded = await recordAll();
	const out: Record<string, string> = {};
	const manifest: Manifest = {
		required: [],
		files: {},
		limits: {
			historyTailRowLimit: HISTORY_TAIL_ROW_LIMIT,
			chatMaxPayloadBytes: CHAT_MAX_PAYLOAD_BYTES,
			payloadHeadroomBytes: WS_PAYLOAD_HEADROOM_BYTES,
			chatMaxMessageBodyBytes: CHAT_MAX_MESSAGE_BODY_BYTES,
			invalidFrameBudget: INVALID_FRAME_BUDGET,
			agentGoneDelayMs: AGENT_GONE_DELAY_MS,
		},
	};
	for (const file of WS_FILES) {
		const scenarios = DEFS[file].map((def) => recorded.get(def.name) as Scenario);
		manifest.files[file] = scenarios.map((entry) => entry.name);
		manifest.required.push(...manifest.files[file]);
		const body = render({ scenarios });
		for (const pattern of RAW_SECRET) {
			if (pattern.test(body)) throw new Error(`ws/${file}.json holds a raw value matching ${pattern}`);
		}
		out[`ws/${file}.json`] = body;
	}
	out["ws/manifest.json"] = render(manifest);
	return out;
}

export const wsArea: FixtureArea = { name: "ws", dirs: ["ws"], files: wsFixtureFiles };
