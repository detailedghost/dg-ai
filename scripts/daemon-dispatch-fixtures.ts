import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_SESSION_ID_HEADER, CLI_SESSION_TOKEN_HEADER, OWNER_TOKEN_HEADER, OVERWATCH_MAX_LANES } from "@dg/common";
import { readOwnerToken, resolveDgPaths } from "@dg/common/node";
import { allocatePort, ENTRY, waitForHealth } from "../pkg/dg-daemon/__tests__/utils/daemon-harness";
import { type Manifest, OVERWATCH_FILES, recordLive, type Scenario, type Step } from "../pkg/dg-daemon/__tests__/native/ws-transcript";
import type { FixtureArea } from "./daemon-fixtures";

type OverwatchFile = (typeof OVERWATCH_FILES)[number];

const CLOCK_START = "2026-03-14T09:00:00.000Z";
const EXTENSION = "@@extension-origin@@";
const LOCAL = "@@local-origin@@";
const RECORD_CONCURRENCY = 6;
const OPEN_TIMEOUT_MS = 4_000;
const SETTLE_MS = 5;

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const idOf = (name: string): string => `@@id:${name}@@`;
const tokenOf = (name: string): string => `@@token:${name}@@`;
const authed = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ type, sessionId: idOf(name), protocolVersion: 1, token: tokenOf(name), ...extra });

const send = (socket: string, frame: Record<string, unknown>): Step => ({ op: "send", socket, frame });
const expectFrame = (socket: string): Step => ({ op: "expect", socket, frame: {} });
const none = (socket: string): Step => ({ op: "expectNone", socket });
const advance = (ms: number): Step => ({ op: "advance", ms });
const cli = (socket: string, session: string): Step => ({ op: "open", socket, kind: "cli", origin: null, session, token: { session }, expect: { status: 0 } });
const extension = (socket: string, session: string): Step[] => [
	{ op: "open", socket, origin: EXTENSION, expect: { status: 0 } },
	send(socket, { type: "connect", sessionId: idOf(session), token: tokenOf(session), protocolVersion: 1 }),
	expectFrame(socket),
	expectFrame(socket),
];
const page = (socket: string, session: string): Step[] => [
	{ op: "open", socket, origin: LOCAL, token: { session, via: "query" }, expect: { status: 0 } },
	send(socket, { type: "connect", sessionId: idOf(session), token: tokenOf(session), protocolVersion: 1 }),
	expectFrame(socket),
];
const overwatch = (socket: string, type: string, extra: Record<string, unknown> = {}): Step => send(socket, { type: `cli-overwatch-${type}`, ...extra });
const http = (method: string, path: string, headers: Record<string, string>, body?: string): Step => ({
	op: "http",
	request: { method, path, headers, ...(body === undefined ? {} : { body }) },
	expect: { status: 0 },
});

const PRINT = { chat: "print", task: "Prepare launch collateral", stage: "review", kind: "chat" };
const A = { name: "A", cwd: "@@cwd@@/a", agentIdentity: "print-agent" };

const scenario = (name: string, steps: Step[], rest: Partial<Scenario> = {}): Scenario => ({
	name,
	randomSeed: 1,
	clockStart: CLOCK_START,
	sessions: [A],
	...rest,
	steps,
});

const setPrint = (extensionSocket?: string): Step[] => [
	overwatch("C", "set", PRINT),
	...(extensionSocket ? [expectFrame(extensionSocket)] : []),
	expectFrame("C"),
];

const DEFS: Record<OverwatchFile, Scenario[]> = {
	board: [
		scenario("set-broadcasts-state-to-extension", [cli("C", "A"), ...extension("E", "A"), ...setPrint("E"), none("C"), none("E")]),
		scenario("set-then-result-carries-fresh-board", [
			cli("C", "A"),
			overwatch("C", "set", { ...PRINT, next: "Approve copy" }),
			expectFrame("C"),
			advance(SETTLE_MS),
			overwatch("C", "set", { chat: "print", stage: "merge" }),
			expectFrame("C"),
			advance(SETTLE_MS),
			overwatch("C", "set", { chat: "print", clearNext: true }),
			expectFrame("C"),
			advance(SETTLE_MS),
			overwatch("C", "set", { chat: "web", stage: "ci", kind: "background", mr: "!12", eta: "Friday", url: "https://claude.ai/chat/web" }),
			expectFrame("C"),
			overwatch("C", "set", { chat: "fresh" }),
			expectFrame("C"),
		]),
		scenario("remove-lane", [
			cli("C", "A"),
			...extension("E", "A"),
			...setPrint("E"),
			overwatch("C", "remove", { chat: "print" }),
			expectFrame("E"),
			expectFrame("C"),
			overwatch("C", "remove", { chat: "ghost" }),
			expectFrame("C"),
			none("E"),
		]),
		scenario("merged-today", [
			cli("C", "A"),
			overwatch("C", "merged", { mr: "!298", title: "Launch checklist" }),
			expectFrame("C"),
			advance(SETTLE_MS),
			overwatch("C", "merged", { mr: "!299", title: "Copy pass" }),
			expectFrame("C"),
			advance(SETTLE_MS),
			overwatch("C", "merged", { mr: "!298", title: "Launch checklist, second pass" }),
			expectFrame("C"),
		]),
		scenario("launch-times", [
			cli("C", "A"),
			overwatch("C", "launch", { goLive: "2026-10-24T14:00:00.000Z", goNoGo: "2026-10-17T14:00:00.000Z" }),
			expectFrame("C"),
			overwatch("C", "launch", { goLive: "2026-10-25T14:00:00.000Z" }),
			expectFrame("C"),
			overwatch("C", "launch", { goLive: "not a time" }),
			expectFrame("C"),
		]),
		scenario("snapshot-empty-board", [cli("C", "A"), overwatch("C", "snapshot"), expectFrame("C"), none("C")]),
		scenario("lane-cap-100", [
			cli("C", "A"),
			{ op: "repeat", count: OVERWATCH_MAX_LANES, steps: [overwatch("C", "set", { chat: "lane-@@n@@", task: "task", stage: "review" })] },
			{ op: "drain", socket: "C", count: OVERWATCH_MAX_LANES },
			overwatch("C", "set", { chat: "one-too-many", task: "task", stage: "review" }),
			expectFrame("C"),
			overwatch("C", "set", { chat: "lane-3", stage: "done" }),
			{ op: "drain", socket: "C", count: 1 },
			none("C"),
		]),
	],
	open: [
		scenario("open-ok", [
			cli("C", "A"),
			...extension("E", "A"),
			overwatch("C", "open"),
			expectFrame("E"),
			send("E", authed("A", "overwatch-open-result", { requestId: "@@request:E@@", ok: true })),
			expectFrame("C"),
			none("C"),
		]),
		scenario("open-no-extension", [cli("C", "A"), overwatch("C", "open"), expectFrame("C"), none("C")]),
		scenario("open-no-answer-times-out", [cli("C", "A"), ...extension("E", "A"), overwatch("C", "open"), expectFrame("E"), advance(OPEN_TIMEOUT_MS), expectFrame("C")]),
		scenario("open-error-from-the-last-target", [
			cli("C", "A"),
			...extension("E", "A"),
			overwatch("C", "open"),
			expectFrame("E"),
			send("E", authed("A", "overwatch-open-result", { requestId: "@@request:E@@", ok: false, error: "no tab could open the board" })),
			expectFrame("C"),
		]),
		scenario("open-result-from-page-refused", [
			cli("C", "A"),
			...extension("E", "A"),
			...page("P", "A"),
			overwatch("C", "open"),
			expectFrame("E"),
			send("P", authed("A", "overwatch-open-result", { requestId: "@@request:E@@", ok: true })),
			expectFrame("P"),
			send("E", authed("A", "overwatch-open-result", { requestId: "@@request:E@@", ok: true })),
			expectFrame("C"),
		]),
	],
	http: [
		scenario("http-board-get", [cli("C", "A"), ...extension("E", "A"), ...setPrint("E"), http("GET", "/overwatch", { Origin: EXTENSION })]),
		scenario("http-action-success", [
			cli("C", "A"),
			...extension("E", "A"),
			...setPrint("E"),
			http("POST", "/overwatch/action", { Origin: EXTENSION, "Content-Type": "application/json" }, JSON.stringify({ chat: "print", action: "reject", note: "Revise the copy" })),
			send("C", { type: "cli-recv", block: false }),
			expectFrame("C"),
		]),
		scenario("http-action-unknown-lane", [
			...extension("E", "A"),
			http("POST", "/overwatch/action", { Origin: EXTENSION, "Content-Type": "application/json" }, JSON.stringify({ chat: "missing", action: "approve" })),
			http("POST", "/overwatch/action", { Origin: EXTENSION, "Content-Type": "application/json" }, JSON.stringify({ chat: "print", action: "explode" })),
			http("DELETE", "/overwatch", { Origin: EXTENSION }),
		]),
		scenario("http-foreign-host", [...extension("E", "A"), http("GET", "/overwatch", { Host: "evil.example", Origin: EXTENSION })]),
		scenario("http-foreign-origin", [
			...extension("E", "A"),
			http("GET", "/overwatch", { Origin: "https://evil.example" }),
			http("POST", "/overwatch/action", { Origin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }, JSON.stringify({ chat: "print", action: "approve" })),
		]),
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

async function overwatchFiles(): Promise<Record<string, string>> {
	const recorded = await recordAll();
	const out: Record<string, string> = {};
	const manifest: Omit<Manifest, "limits"> & { limits: Record<string, number> } = {
		required: [],
		files: {},
		limits: { overwatchMaxLanes: OVERWATCH_MAX_LANES, openTimeoutMs: OPEN_TIMEOUT_MS },
	};
	for (const file of OVERWATCH_FILES) {
		const scenarios = DEFS[file].map((def) => recorded.get(def.name) as Scenario);
		manifest.files[file] = scenarios.map((item) => item.name);
		manifest.required.push(...manifest.files[file]);
		const body = render({ scenarios });
		for (const pattern of RAW_SECRET) {
			if (pattern.test(body)) throw new Error(`overwatch/${file}.json holds a raw value matching ${pattern}`);
		}
		out[`overwatch/${file}.json`] = body;
	}
	out["overwatch/manifest.json"] = render(manifest);
	return out;
}

type Child = "printenv" | "argv-probe";
type DispatchCase = {
	name: string;
	child: Child;
	hostEnv: Record<string, string | null>;
	manifest: Record<string, unknown>[];
	label: string;
	params: Record<string, unknown>;
};

const PROBE = "dg-argv-probe";
const PINNED_PATH = "@@bin@@:/usr/bin:/bin";
const FAKE_TOOLS = ["systemctl", "launchctl", "loginctl", "secret-tool"];

const DISPATCH_CASES: DispatchCase[] = [
	{
		name: "printenv-sees-only-the-allowlisted-daemon-variables",
		child: "printenv",
		hostEnv: { PATH: PINNED_PATH, LANG: "C.UTF-8", TZ: null, DG_DISPATCH_FIXTURE_SECRET: "must-not-leak" },
		manifest: [{ label: "Env", params: [], argv: ["printenv"] }],
		label: "Env",
		params: {},
	},
	{
		name: "argv-probe-gets-one-separator-before-the-first-param",
		child: "argv-probe",
		hostEnv: { PATH: PINNED_PATH, LANG: "C.UTF-8", TZ: null },
		manifest: [
			{
				label: "Probe",
				params: [
					{ name: "msg", type: "string" },
					{ name: "other", type: "string" },
				],
				argv: [PROBE, "--flag", "{msg}", "fixed", "{other}"],
			},
		],
		label: "Probe",
		params: { msg: "hello world", other: "two" },
	},
	{
		name: "argv-probe-repeats-a-param-after-one-separator",
		child: "argv-probe",
		hostEnv: { PATH: PINNED_PATH, LANG: "C.UTF-8", TZ: null },
		manifest: [{ label: "Literal", params: [{ name: "msg", type: "string" }], argv: [PROBE, "{msg}", "--literal", "{msg}"] }],
		label: "Literal",
		params: { msg: "only" },
	},
];

type Socket = { ws: WebSocket; frames: Record<string, unknown>[] };

function connectSocket(url: string, headers: Record<string, string>): Promise<Socket> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url, { headers } as unknown as string[]);
		const socket: Socket = { ws, frames: [] };
		ws.addEventListener("message", (event) => socket.frames.push(JSON.parse(String(event.data)) as Record<string, unknown>));
		ws.addEventListener("open", () => resolve(socket));
		ws.addEventListener("error", () => reject(new Error(`socket ${url} failed`)));
	});
}

async function frameOf(socket: Socket, type: string): Promise<Record<string, unknown>> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const at = socket.frames.findIndex((frame) => frame.type === type);
		if (at >= 0) return socket.frames.splice(at, 1)[0] as Record<string, unknown>;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`no ${type} frame within 10 s; saw ${JSON.stringify(socket.frames)}`);
}

async function recordDispatch(def: DispatchCase): Promise<Record<string, unknown>> {
	const root = mkdtempSync(join(tmpdir(), "dg-dispatch-fixture-"));
	const bin = join(root, "bin");
	const home = join(root, "home");
	const cwd = join(root, "cwd");
	const dgHome = join(root, "dg");
	for (const dir of [bin, home, cwd, dgHome, join(root, "run")]) mkdirSync(dir, { recursive: true });
	for (const tool of FAKE_TOOLS) {
		writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
		chmodSync(join(bin, tool), 0o755);
	}
	writeFileSync(join(bin, PROBE), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
	chmodSync(join(bin, PROBE), 0o755);
	const port = allocatePort();
	const env: Record<string, string> = {
		DG_HOME: dgHome,
		DG_PORT: String(port),
		DG_KEY_SOURCE: "file",
		DG_IDLE_TTL_MS: "600000",
		HOME: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		XDG_RUNTIME_DIR: join(root, "run"),
	};
	for (const [key, value] of Object.entries(def.hostEnv)) if (value !== null) env[key] = value.replaceAll("@@bin@@", bin);
	const proc = Bun.spawn([process.execPath, ENTRY, "serve"], { env, stdout: "pipe", stderr: "pipe" });
	const sockets: Socket[] = [];
	try {
		await waitForHealth(port, 15_000);
		const owner = readOwnerToken(resolveDgPaths({ env: { DG_HOME: dgHome } })) ?? "";
		const started = (await (
			await fetch(`http://127.0.0.1:${port}/start`, {
				method: "POST",
				headers: { Host: `127.0.0.1:${port}`, [OWNER_TOKEN_HEADER]: owner, "Content-Type": "application/json" },
				body: JSON.stringify({ cwd }),
			})
		).json()) as { sessionId: string; token: string };
		const pageSocket = await connectSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(started.token)}`, {
			Host: `127.0.0.1:${port}`,
			Origin: `http://127.0.0.1:${port}`,
		});
		sockets.push(pageSocket);
		pageSocket.ws.send(JSON.stringify({ type: "connect", sessionId: started.sessionId, token: started.token, protocolVersion: 1 }));
		await frameOf(pageSocket, "session-list");
		const cliSocket = await connectSocket(`ws://127.0.0.1:${port}/cli`, {
			Host: `127.0.0.1:${port}`,
			[CLI_SESSION_ID_HEADER]: started.sessionId,
			[CLI_SESSION_TOKEN_HEADER]: started.token,
		});
		sockets.push(cliSocket);
		cliSocket.ws.send(JSON.stringify({ type: "cli-manifest-publish", commands: def.manifest }));
		await frameOf(pageSocket, "manifest-publish").catch((error: unknown) => {
			throw new Error(`${def.name}: the manifest was not published (${JSON.stringify(cliSocket.frames)}): ${String(error)}`);
		});
		pageSocket.ws.send(
			JSON.stringify({ type: "command-invocation", sessionId: started.sessionId, protocolVersion: 1, token: started.token, commandLabel: def.label, params: def.params }),
		);
		const result = await frameOf(pageSocket, "command-result");
		const normal = (text: string): string => text.replaceAll(bin, "@@bin@@").replaceAll(home, "@@home@@").replaceAll(cwd, "@@cwd@@");
		const output = typeof result.output === "string" ? result.output : "";
		const lines = output.split("\n").filter((line) => line.length > 0);
		const declared = def.manifest[0]?.argv as string[];
		const argv = def.child === "argv-probe" ? [declared[0] as string, ...lines] : declared;
		const childEnv: Record<string, string | null> = {};
		if (def.child === "printenv") {
			for (const line of lines) {
				const split = line.indexOf("=");
				childEnv[line.slice(0, split)] = normal(line.slice(split + 1));
			}
			for (const key of Object.keys(def.hostEnv)) if (!(key in childEnv)) childEnv[key] = null;
		}
		const { sessionId: _session, protocolVersion: _version, type: _type, ...rest } = result;
		return {
			...def,
			expect: {
				argv: argv.map(normal),
				env: childEnv,
				result: Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, typeof value === "string" ? normal(value) : value])),
			},
		};
	} finally {
		for (const socket of sockets) socket.ws.close();
		proc.kill();
		await proc.exited;
		rmSync(root, { recursive: true, force: true });
	}
}

async function dispatchFiles(): Promise<Record<string, string>> {
	const cases = [];
	for (const def of DISPATCH_CASES) cases.push(await recordDispatch(def));
	return {
		"dispatch/cases.json": render({
			source: "a Bun daemon with a pinned PATH, HOME and LANG and no TZ; printenv prints the child environment, dg-argv-probe prints its argv",
			cases,
		}),
	};
}

const STORE_CHILD_FLAG = "--store-rows";

type StoreOp = Record<string, unknown> & { op: string; at: string };

const T0 = Date.parse(CLOCK_START);
const at = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();
const HOUR = 3_600_000;
const STORE_ZONE = "Asia/Tokyo";

const STORE_SCENARIOS: { folder: string; name: string; ops: StoreOp[]; tables: Record<string, string> }[] = [
	{
		folder: "overwatch/store",
		name: "board-lifecycle",
		tables: { sessions: "id", overwatch_lanes: "chat_key", overwatch_merges: "id", overwatch_settings: "id" },
		ops: [
			{ op: "upsertLane", at: at(0), lane: { chat: "print", task: "Prepare launch collateral", stage: "review", kind: "chat", next: "Approve copy", publisher: "print-agent" } },
			{ op: "upsertLane", at: at(1000), lane: { chat: "web", stage: "ci", mr: "!12", eta: "Friday", url: "https://claude.ai/chat/web", kind: "background", publisher: "web-agent" } },
			{ op: "upsertLane", at: at(2000), lane: { chat: "print", stage: "merge", clearNext: true, publisher: "print-agent" } },
			{ op: "getBoard", at: at(2500) },
			{ op: "addMerge", at: at(3000), mr: "!298", title: "Launch checklist" },
			{ op: "addMerge", at: at(4000), mr: "!299", title: "Copy pass" },
			{ op: "addMerge", at: at(4500), mr: "!298", title: "Launch checklist, second pass" },
			{ op: "setLaunch", at: at(5000), goLive: "2026-10-24T14:00:00.000Z", goNoGo: "2026-10-17T14:00:00.000Z" },
			{ op: "getBoard", at: at(5500) },
			{ op: "removeLane", at: at(6000), chat: "web" },
			{ op: "removeLane", at: at(6500), chat: "ghost" },
			{ op: "addMerge", at: at(7 * HOUR), mr: "!300", title: "After local midnight" },
			{ op: "setLaunch", at: at(7 * HOUR + 1000), goLive: "2026-10-25T14:00:00.000Z" },
			{ op: "getBoard", at: at(7 * HOUR + 2000) },
		],
	},
	{
		folder: "dispatch/store",
		name: "invocation-rows",
		tables: { sessions: "id", command_invocations: "seq" },
		ops: [
			{ op: "insertCommandInvocation", at: at(0), sessionId: "session-a", id: "invocation-1", argv: ["tool", "--", "hello"], label: "Tool" },
			{ op: "updateCommandInvocationResult", at: at(500), seq: 1, sessionId: "session-a", id: "invocation-1", stdout: "out:hello\n", stderr: "", truncated: false },
			{ op: "insertCommandInvocation", at: at(1000), sessionId: "session-a", id: "invocation-2", argv: ["big"], label: "Big" },
			{
				op: "updateCommandInvocationResult",
				at: at(1500),
				seq: 2,
				sessionId: "session-a",
				id: "invocation-2",
				stdout: "aaaa\n[...output truncated at 4 bytes (combined stdout+stderr)]",
				stderr: "bbbb",
				truncated: true,
			},
		],
	},
];

function storeRowsFromChild(): Record<string, string> {
	const run = Bun.spawnSync([process.execPath, import.meta.path, STORE_CHILD_FLAG], { stdout: "pipe", stderr: "pipe", env: { ...process.env, TZ: STORE_ZONE } });
	if (run.exitCode !== 0) throw new Error(`store fixture child failed: ${run.stderr.toString()}`);
	return JSON.parse(run.stdout.toString()) as Record<string, string>;
}

async function storeRows(): Promise<Record<string, string>> {
	const { createHash } = await import("node:crypto");
	const realCrypto = await import("node:crypto");
	const { mock } = await import("bun:test");
	const seed = (label: string): Buffer => createHash("sha256").update(`dg-dispatch-fixture-${label}`, "utf8").digest();
	const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
	const dataKey = Buffer.alloc(32, 0x11);
	let draw: (size: number) => Buffer = (size) => realCrypto.randomBytes(size);
	mock.module("node:crypto", () => ({ ...realCrypto, default: { ...realCrypto }, randomBytes: (size: number) => draw(size) }));
	const RealDate = Date;
	let clockMs = T0;
	class FakeDate extends RealDate {
		constructor(...args: unknown[]) {
			if (args.length === 0) super(clockMs);
			else super(...(args as [number]));
		}
		static now(): number {
			return clockMs;
		}
	}
	const { Database } = await import("bun:sqlite");
	const { ChatStore } = await import("../pkg/dg-daemon/src/store");
	const out: Record<string, string> = {};
	for (const def of STORE_SCENARIOS) {
		const dgHome = mkdtempSync(join(tmpdir(), "dg-dispatch-store-fixture-"));
		try {
			clockMs = T0;
			globalThis.Date = FakeDate as unknown as DateConstructor;
			const mint = [dataKey, seed("kek"), seed("mint-iv").subarray(0, 12)];
			draw = (size) => {
				const next = mint.shift();
				if (!next || next.length !== size) throw new Error(`the key mint drew ${size} bytes`);
				return Buffer.from(next);
			};
			const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
			const store = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file" } });
			const meta = store.cryptoMeta();
			const keyFile = JSON.parse(readFileSync(paths.keyPath, "utf8")) as { keyBase64: string; keyId: string };
			const nonces: Buffer[] = [];
			draw = (size) => {
				if (size !== 12) throw new Error(`scenario ${def.name} drew ${size} random bytes`);
				const nonce = Buffer.from(seed(`${def.name}-nonce-${nonces.length}`).subarray(0, 12));
				nonces.push(nonce);
				return Buffer.from(nonce);
			};
			const results = def.ops.map((op) => {
				clockMs = Date.parse(op.at);
				switch (op.op) {
					case "upsertLane":
						store.upsertLane(op.lane as never);
						return null;
					case "removeLane":
						return store.removeLane(op.chat as string);
					case "addMerge":
						store.addMerge({ mr: op.mr as string, title: op.title as string });
						return null;
					case "setLaunch":
						store.setLaunch({ goLive: op.goLive as string, goNoGo: op.goNoGo as string | undefined });
						return null;
					case "getBoard":
						return store.getBoard();
					case "insertCommandInvocation":
						return store.insertCommandInvocation({
							sessionId: op.sessionId as string,
							id: op.id as string,
							argv: op.argv as string[],
							stdout: "",
							stderr: "",
							truncated: false,
							label: op.label as string,
						});
					case "updateCommandInvocationResult":
						store.updateCommandInvocationResult({
							seq: op.seq as number,
							sessionId: op.sessionId as string,
							id: op.id as string,
							stdout: op.stdout as string,
							stderr: op.stderr as string,
							truncated: op.truncated as boolean,
						});
						return null;
					default:
						throw new Error(`unknown store op ${op.op}`);
				}
			});
			store.close();
			const db = new Database(paths.dbPath, { readonly: true });
			const tables: Record<string, { orderBy: string; rows: unknown[] }> = {};
			try {
				for (const [table, orderBy] of Object.entries(def.tables)) {
					const rows = (db.query(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all() as Record<string, unknown>[]).map((row) =>
						Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? { blob: b64(value) } : typeof value === "string" ? { text: value } : value])),
					);
					tables[table] = { orderBy, rows };
				}
			} finally {
				db.close();
			}
			out[`${def.folder}/${def.name}.json`] = render({
				source: "the Bun ChatStore with a fixed key, a fixed clock, the local zone of timeZone and injected nonces",
				name: def.name,
				timeZone: STORE_ZONE,
				kek: keyFile.keyBase64,
				keyId: keyFile.keyId,
				dataKey: b64(dataKey),
				wrapped: b64(meta.wrappedDataKey),
				keySource: meta.keySource,
				formatVersion: meta.formatVersion,
				openAt: CLOCK_START,
				claimLeaseMs: 30000,
				nonces: nonces.map(b64),
				uuids: [],
				ops: def.ops,
				results,
				tables,
			});
		} finally {
			globalThis.Date = RealDate;
			rmSync(dgHome, { recursive: true, force: true });
		}
	}
	return out;
}

if (import.meta.main && process.argv[2] === STORE_CHILD_FLAG) {
	process.stdout.write(JSON.stringify(await storeRows()));
	process.exit(0);
}

export const dispatchOverwatchArea: FixtureArea = {
	name: "dispatch-overwatch",
	dirs: ["overwatch", "overwatch/store", "dispatch", "dispatch/store"],
	files: async () => ({ ...(await overwatchFiles()), ...(await dispatchFiles()), ...storeRowsFromChild() }),
};

