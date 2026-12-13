import { CHAT_MAX_MANIFEST_BYTES, CHAT_MAX_MESSAGE_BODY_BYTES } from "../pkg/common/src/chat-format";
import { CLI_GRANT_PREFIX_HEADER, CLI_GRANT_TOKEN_HEADER } from "../pkg/common/src/cli-wire";
import { CLI_RECV_BACKSTOP_POLL_MS, CLI_RECV_MAX_TIMEOUT_MS } from "../pkg/dg-daemon/src/server/frame-handlers";
import { CLI_FILES, type CliOpen, type Manifest, recordLive, type Scenario, type Step } from "../pkg/dg-daemon/__tests__/native/ws-transcript";
import type { FixtureArea } from "./daemon-fixtures";

type CliFile = (typeof CLI_FILES)[number];

const CLOCK_START = "2026-03-14T09:00:00Z";
const LOCAL = "@@local-origin@@";
const RECORD_CONCURRENCY = 6;
const LEASE_MS = 200;
const PARKED_MS = 450;
const SETTLE_MS = 50;

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const idOf = (name: string): string => `@@id:${name}@@`;
const tokenOf = (name: string): string => `@@token:${name}@@`;
const envelope = (name: string) => ({ sessionId: idOf(name), protocolVersion: 1 });
const authed = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ type, ...envelope(name), token: tokenOf(name), ...extra });

const page = (socket: string, session: string): Step => ({ op: "open", socket, origin: LOCAL, token: { session, via: "query" }, expect: { status: 0 } });
const cli = (socket: string, session: string, extra: Partial<CliOpen> = {}): Step => ({
	op: "open",
	socket,
	kind: "cli",
	origin: null,
	session,
	token: { session },
	expect: { status: 0 },
	...extra,
});
const send = (socket: string, frame: Record<string, unknown>): Step => ({ op: "send", socket, frame });
const expectFrame = (socket: string): Step => ({ op: "expect", socket, frame: {} });
const none = (socket: string): Step => ({ op: "expectNone", socket });
const advance = (ms: number): Step => ({ op: "advance", ms });
const close = (socket: string): Step => ({ op: "close", socket });
const connect = (socket: string, session: string): Step[] => [
	send(socket, { type: "connect", sessionId: idOf(session), token: tokenOf(session), protocolVersion: 1 }),
	expectFrame(socket),
];
const watching = (socket: string, session: string): Step[] => [page(socket, session), ...connect(socket, session)];
const attached = (socket: string, session: string, pageSocket: string): Step[] => [cli(socket, session), expectFrame(pageSocket)];
const recv = (socket: string, block: boolean, timeoutMs?: number): Step =>
	send(socket, { type: "cli-recv", block, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
const entry = (label: string, program: string, extra: Record<string, unknown> = {}) => ({ label, params: [], argv: [program], ...extra });
const publish = (socket: string, commands: unknown[], subagents?: string[]): Step =>
	send(socket, { type: "cli-manifest-publish", commands, ...(subagents === undefined ? {} : { subagents }) });

const A = { name: "A", cwd: "@@cwd@@/a", agentIdentity: "alpha" };
const B = { name: "B", cwd: "@@cwd@@/b", agentIdentity: "beta" };
const BIN = { tool: "", sh: "", "python3.12": "", harmless: "sh" };
const PINNED = { PATH: "@@cwd@@/bin" };

const scenario = (name: string, steps: Step[], rest: Partial<Scenario> = {}): Scenario => ({
	name,
	randomSeed: 1,
	clockStart: CLOCK_START,
	sessions: [A],
	...rest,
	steps,
});

const seeded = (count: number) => ({ userMessages: [{ session: "A", count, idPrefix: "seed", body: "hello agent" }] });

const DEFS: Record<CliFile, Scenario[]> = {
	upgrade: [
		scenario("upgrade-valid-session", [...watching("P", "A"), ...attached("C", "A", "P"), close("C"), expectFrame("P"), none("P")]),
		scenario("upgrade-bad-token", [cli("C", "A", { token: { literal: "wrong-token" } })]),
		scenario("upgrade-unknown-session", [cli("C", "A", { session: undefined, sessionId: "no-such-session" })]),
		scenario("upgrade-browser-origin", [cli("C", "A", { origin: "http://evil.example" })]),
		scenario("upgrade-grant-headers", [
			cli("C", "A", {
				session: undefined,
				token: undefined,
				headers: { [CLI_GRANT_PREFIX_HEADER]: "prefix", [CLI_GRANT_TOKEN_HEADER]: "grant-token" },
			}),
		]),
	],
	recv: [
		scenario("recv-empty-nonblocking", [cli("C", "A"), recv("C", false), expectFrame("C"), none("C")]),
		scenario("recv-delivered-immediately", [cli("C", "A"), recv("C", false), expectFrame("C"), recv("C", false), expectFrame("C")], { seed: seeded(1) }),
		scenario(
			"recv-delivered-after-wait",
			[
				...watching("P", "A"),
				...attached("C", "A", "P"),
				recv("C", false),
				expectFrame("C"),
				recv("C", true, PARKED_MS),
				advance(SETTLE_MS),
				send("P", authed("A", "user-message", { messageId: "late-1", body: "are you there" })),
				expectFrame("P"),
				expectFrame("C"),
				none("C"),
			],
			{ seed: seeded(1) },
		),
		scenario("recv-timeout", [cli("C", "A"), recv("C", true, 300), advance(300), expectFrame("C"), none("C")]),
		scenario("recv-timeout-zero", [cli("C", "A"), recv("C", true, 0), advance(0), expectFrame("C"), none("C")]),
		scenario("recv-closed-by-session-close", [
			...watching("P", "A"),
			...attached("C", "A", "P"),
			recv("C", true, PARKED_MS),
				advance(SETTLE_MS),
			send("P", authed("A", "session-close")),
			expectFrame("C"),
			expectFrame("C"),
			none("C"),
		]),
		scenario("recv-closed-by-sigterm", [cli("C", "A"), recv("C", true, PARKED_MS), advance(SETTLE_MS), { op: "sigterm" }, expectFrame("C"), expectFrame("C")]),
		scenario(
			"recv-redelivery-after-lease",
			[cli("C", "A"), recv("C", false), expectFrame("C"), recv("C", false), expectFrame("C"), advance(LEASE_MS + 50), recv("C", false), expectFrame("C")],
			{ seed: seeded(1), env: { DG_CLAIM_LEASE_MS: String(LEASE_MS) } },
		),
		scenario(
			"recv-ack-stops-redelivery",
			[
				cli("C", "A"),
				recv("C", false),
				expectFrame("C"),
				send("C", { type: "cli-ack", claimId: "@@claim:C@@" }),
				advance(LEASE_MS + 50),
				recv("C", false),
				expectFrame("C"),
			],
			{ seed: seeded(1), env: { DG_CLAIM_LEASE_MS: String(LEASE_MS) } },
		),
	],
	send: [
		scenario("send-to-page", [...watching("P", "A"), ...attached("C", "A", "P"), send("C", { type: "cli-send", body: "hello page" }), expectFrame("P"), none("C")]),
		scenario(
			"send-to-agent-identity",
			[cli("X", "A"), cli("Y", "B"), send("X", { type: "cli-send", body: "ping", to: " beta " }), recv("X", false), expectFrame("X"), recv("Y", false), expectFrame("Y")],
			{ sessions: [A, B] },
		),
		scenario("send-body-too-large", [cli("C", "A"), send("C", { type: "cli-send", body: `@@repeat:${CHAT_MAX_MESSAGE_BODY_BYTES / 2 + 1}:é@@` }), expectFrame("C")]),
		scenario("progress-frames", [
			...watching("P", "A"),
			...attached("C", "A", "P"),
			send("C", { type: "cli-progress", state: "running" }),
			expectFrame("P"),
			send("C", { type: "cli-progress", state: "awaiting-input" }),
			expectFrame("P"),
			none("C"),
		]),
	],
	publish: [
		scenario(
			"manifest-publish-broadcast",
			[
				...watching("P", "A"),
				...attached("C", "A", "P"),
				publish("C", [entry("Tool", "tool", { future: "kept" })], ["reviewer"]),
				advance(30),
				expectFrame("P"),
				publish("C", [entry("Again", "tool")]),
				advance(30),
				expectFrame("P"),
				none("C"),
			],
			{ bin: BIN, env: PINNED },
		),
		scenario(
			"manifest-subagent-mention-reaches-recv",
			[
				...watching("P", "A"),
				...attached("C", "A", "P"),
				publish("C", [entry("Tool", "tool")], ["reviewer"]),
				advance(30),
				expectFrame("P"),
				send("P", authed("A", "user-message", { messageId: "mention-1", body: "please ask @reviewer to look" })),
				expectFrame("P"),
				recv("C", false),
				expectFrame("C"),
				none("C"),
			],
			{ bin: BIN, env: PINNED },
		),
		scenario("manifest-over-cap", [cli("C", "A"), publish("C", [entry(`@@repeat:${CHAT_MAX_MANIFEST_BYTES}:x@@`, "tool")]), expectFrame("C")], { bin: BIN, env: PINNED }),
		scenario(
			"manifest-forbidden-host",
			[cli("C", "A"), publish("C", [entry("Fine", "tool"), entry("Shell", "sh")]), expectFrame("C"), publish("C", [entry("Snake", "python3.12")]), expectFrame("C")],
			{ bin: BIN, env: PINNED },
		),
		scenario("manifest-unresolvable", [cli("C", "A"), publish("C", [entry("Ghost", "no-such-tool-xyz")]), expectFrame("C")], { bin: BIN, env: PINNED }),
		scenario("manifest-symlink-to-forbidden-host", [cli("C", "A"), publish("C", [entry("Harmless", "harmless")]), expectFrame("C")], { bin: BIN, env: PINNED }),
	],
	presence: [
		scenario("presence-attach-progress-quiet", [
			...watching("P", "A"),
			...attached("C", "A", "P"),
			send("C", { type: "cli-progress", state: "running" }),
			expectFrame("P"),
			close("C"),
			expectFrame("P"),
			none("P"),
		]),
		scenario("session-closed-fanout-order", [
			...watching("P", "A"),
			...watching("Q", "A"),
			cli("C", "A"),
			expectFrame("P"),
			expectFrame("Q"),
			recv("C", true, PARKED_MS),
				advance(SETTLE_MS),
			send("P", authed("A", "session-close")),
			expectFrame("P"),
			expectFrame("Q"),
			expectFrame("C"),
			expectFrame("C"),
		]),
		scenario(
			"agent-gone-after-manifest-broadcast",
			[
				...watching("P", "A"),
				...attached("C", "A", "P"),
				publish("C", [entry("Tool", "tool")]),
				advance(50),
				expectFrame("P"),
				close("C"),
				expectFrame("P"),
				advance(900),
				expectFrame("P"),
				expectFrame("P"),
			],
			{ bin: BIN, env: { ...PINNED, DG_SESSION_TTL_MS: "400", DG_CLI_REATTACH_GRACE_MS: "50" } },
		),
	],
	invalid: [
		scenario("invalid-recv-block", [cli("C", "A"), send("C", { type: "cli-recv", block: "yes" }), expectFrame("C")]),
		scenario("invalid-ack-empty-claim", [cli("C", "A"), send("C", { type: "cli-ack", claimId: "" }), expectFrame("C")]),
		scenario("invalid-send-blank-to", [cli("C", "A"), send("C", { type: "cli-send", body: "x", to: "  " }), expectFrame("C")]),
		scenario("invalid-progress-state", [cli("C", "A"), send("C", { type: "cli-progress", state: "napping" }), expectFrame("C")]),
		scenario("cli-frame-on-ws", [...watching("P", "A"), send("P", { type: "cli-recv", block: false }), expectFrame("P")]),
	],
};

async function recordAll(): Promise<Map<string, Scenario>> {
	const queue = Object.values(DEFS).flat();
	const done = new Map<string, Scenario>();
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < queue.length) {
			const def = queue[next++] as Scenario;
			try {
				done.set(def.name, await recordLive(def));
			} catch (error) {
				throw new Error(`recording ${def.name} failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};
	await Promise.all(Array.from({ length: RECORD_CONCURRENCY }, worker));
	return done;
}

const RAW_SECRET = [/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/, /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/, /127\.0\.0\.1:\d{4,5}(?!\d)/];

export async function cliFixtureFiles(): Promise<Record<string, string>> {
	const recorded = await recordAll();
	const out: Record<string, string> = {};
	const manifest: Omit<Manifest, "limits"> & { limits: Record<string, number> } = {
		required: [],
		files: {},
		limits: {
			cliRecvMaxTimeoutMs: CLI_RECV_MAX_TIMEOUT_MS,
			cliRecvBackstopPollMs: CLI_RECV_BACKSTOP_POLL_MS,
			chatMaxMessageBodyBytes: CHAT_MAX_MESSAGE_BODY_BYTES,
			chatMaxManifestBytes: CHAT_MAX_MANIFEST_BYTES,
		},
	};
	for (const file of CLI_FILES) {
		const scenarios = DEFS[file].map((def) => recorded.get(def.name) as Scenario);
		manifest.files[file] = scenarios.map((item) => item.name);
		manifest.required.push(...manifest.files[file]);
		const body = render({ scenarios });
		for (const pattern of RAW_SECRET) {
			if (pattern.test(body)) throw new Error(`cli/${file}.json holds a raw value matching ${pattern}`);
		}
		out[`cli/${file}.json`] = body;
	}
	out["cli/manifest.json"] = render(manifest);
	return out;
}

export const cliArea: FixtureArea = { name: "cli", dirs: ["cli"], files: cliFixtureFiles };
