import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CLI_SESSION_ID_HEADER, CLI_SESSION_TOKEN_HEADER, DG_CHROME_EXTENSION_ORIGIN, OWNER_TOKEN_HEADER } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import {
	allocatePort,
	cleanupDgHome,
	freshDgHome,
	killDaemonByPidFile,
	ownerTokenHeader,
	readPidFile,
	registerSession,
	spawnServe,
	stopServe,
	waitForHealth,
	waitForDaemonExit,
} from "../utils/daemon-harness";
import { ScenarioClock, retryOnClockOverrun } from "./scenario-clock";

export type OpenExpect = { status: number; text?: string; nosniff?: boolean };
export type HttpExpect = { status: number; text?: string; json?: unknown; nosniff?: boolean };
export type TokenSpec = { session: string; via: "query" | "bearer" } | { literal: string; via: "query" | "bearer" };
export type CliTokenSpec = { session: string } | { literal: string };
export type CliOpen = {
	op: "open";
	socket: string;
	kind: "cli";
	origin: string | null;
	session?: string;
	sessionId?: string;
	token?: CliTokenSpec;
	headers?: Record<string, string>;
	expect: OpenExpect;
};

export type Step = { pendingSlice?: number } & (
	| { op: "open"; socket: string; kind?: "ws"; origin: string | null; token?: TokenSpec; expect: OpenExpect }
	| CliOpen
	| { op: "http"; request: { method: string; path: string; headers?: Record<string, string>; body?: string }; bindSession?: string; expect: HttpExpect }
	| { op: "send"; socket: string; frame: Record<string, unknown> }
	| { op: "send"; socket: string; text: string }
	| { op: "expect"; socket: string; frame: Record<string, unknown> }
	| { op: "expectNone"; socket: string }
	| { op: "expectClose"; socket: string; code: number; reason?: string | null }
	| { op: "advance"; ms: number }
	| { op: "config"; set?: Record<string, unknown>; expect?: Record<string, unknown> }
	| { op: "sigterm" }
	| { op: "close"; socket: string }
	| { op: "repeat"; count: number; steps: Step[] }
	| { op: "drain"; socket: string; count: number }
);

export type SessionDef = { name: string; cwd: string; role?: "agent" | "orchestrator"; agentIdentity?: string; workset?: string };
export type SeedMessages = { session: string; count: number; idPrefix: string; body: string };
export type Scenario = {
	name: string;
	env?: Record<string, string>;
	config?: Record<string, unknown>;
	randomSeed: number;
	clockStart: string;
	sessions?: SessionDef[];
	seed?: { userMessages: SeedMessages[] };
	bin?: Record<string, string>;
	reducerOnly?: boolean;
	steps: Step[];
};
export type Manifest = {
	required: string[];
	files: Record<string, string[]>;
	limits: {
		historyTailRowLimit: number;
		chatMaxPayloadBytes: number;
		payloadHeadroomBytes: number;
		chatMaxMessageBodyBytes: number;
		invalidFrameBudget: number;
		agentGoneDelayMs: number;
	};
};

export const WS_FILES = ["upgrade", "handshake", "link", "frames", "events", "limits"] as const;
export const CLI_FILES = ["upgrade", "recv", "send", "publish", "presence", "invalid"] as const;
export const OVERWATCH_FILES = ["board", "open", "http"] as const;
export const RELAY_FILES = ["checks", "ends", "oversize", "revoked", "inbox-store"] as const;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const FRAME_WAIT_MS = 10_000;
export const QUIET_MS = 150;
export const NOSNIFF = "x-content-type-options";

export type Bound = {
	port: number;
	owner: string;
	cwd: string;
	daemonId?: string;
	sessions: Map<string, { id: string; token: string; friendlyName: string; cwd: string; agentIdentity: string }>;
	claims?: Map<string, string>;
	requests?: Map<string, string>;
};

const REPEAT = /@@repeat:(\d+):([^@]*)@@/g;
const FIXED_GROUP_LABEL = 33;

const realCwd = (cwd: string): string => {
	try {
		return realpathSync(cwd);
	} catch {
		return cwd;
	}
};

export const groupKeyOf = (cwd: string, agentIdentity: string): string =>
	createHash("sha256").update(`${realCwd(cwd)}\0${agentIdentity}`).digest("hex").slice(0, 16);

export const groupLabelOf = (cwd: string, friendlyName: string): string =>
	`${friendlyName} · ${basename(realCwd(cwd))}`.slice(0, FIXED_GROUP_LABEL);

export function resolveText(text: string, bound: Bound): string {
	let out = text
		.replaceAll("@@port@@", String(bound.port))
		.replaceAll("@@host@@", `127.0.0.1:${bound.port}`)
		.replaceAll("@@local-origin@@", `http://127.0.0.1:${bound.port}`)
		.replaceAll("@@extension-origin@@", DG_CHROME_EXTENSION_ORIGIN)
		.replaceAll("@@owner-token@@", bound.owner)
		.replaceAll("@@cwd@@", bound.cwd);
	if (bound.daemonId !== undefined) out = out.replaceAll("@@daemon-id@@", bound.daemonId);
	for (const [name, session] of bound.sessions) {
		out = out
			.replaceAll(`@@id:${name}@@`, session.id)
			.replaceAll(`@@token:${name}@@`, session.token)
			.replaceAll(`@@friendly-name:${name}@@`, session.friendlyName)
			.replaceAll(`@@group-key:${name}@@`, groupKeyOf(session.cwd, session.agentIdentity))
			.replaceAll(`@@group-label:${name}@@`, groupLabelOf(session.cwd, session.friendlyName));
	}
	for (const [socket, claimId] of bound.claims ?? []) out = out.replaceAll(`@@claim:${socket}@@`, claimId);
	for (const [socket, requestId] of bound.requests ?? []) out = out.replaceAll(`@@request:${socket}@@`, requestId);
	return out.replace(REPEAT, (_, count: string, piece: string) => piece.repeat(Number(count)));
}

export function resolveValue<T>(value: T, bound: Bound): T {
	if (value === "@@port@@") return bound.port as T;
	if (typeof value === "string") return resolveText(value, bound) as T;
	if (Array.isArray(value)) return value.map((item) => resolveValue(item, bound)) as T;
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, bound)])) as T;
	}
	return value;
}

export function matchFrame(expected: unknown, actual: unknown, path = "frame"): string | undefined {
	if (typeof expected === "string") {
		if (expected === "@@time@@") {
			return typeof actual === "string" && TIME_PATTERN.test(actual) ? undefined : `${path}: ${JSON.stringify(actual)} is not an ISO time`;
		}
		if (expected === "@@claim-id@@") return typeof actual === "string" && actual.length > 0 ? undefined : `${path}: ${JSON.stringify(actual)} is not a claim id`;
		if (expected === "@@uuid@@") return typeof actual === "string" && UUID_PATTERN.test(actual) ? undefined : `${path}: ${JSON.stringify(actual)} is not a uuid`;
		if (expected === "@@seq@@") return Number.isInteger(actual) && (actual as number) >= 1 ? undefined : `${path}: ${JSON.stringify(actual)} is not a sequence number`;
		return expected === actual ? undefined : `${path}: expected ${clip(expected)} got ${clip(actual)}`;
	}
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual) || actual.length !== expected.length) {
			return `${path}: expected an array of ${expected.length}, got ${Array.isArray(actual) ? actual.length : typeof actual}`;
		}
		for (let at = 0; at < expected.length; at++) {
			const problem = matchFrame(expected[at], actual[at], `${path}[${at}]`);
			if (problem) return problem;
		}
		return undefined;
	}
	if (expected !== null && typeof expected === "object") {
		if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return `${path}: expected an object, got ${clip(actual)}`;
		const want = Object.keys(expected).sort();
		const have = Object.keys(actual).sort();
		if (want.join("\0") !== have.join("\0")) return `${path}: keys ${have.join(",")} differ from ${want.join(",")}`;
		for (const key of want) {
			const problem = matchFrame((expected as Record<string, unknown>)[key], (actual as Record<string, unknown>)[key], `${path}.${key}`);
			if (problem) return problem;
		}
		return undefined;
	}
	return expected === actual ? undefined : `${path}: expected ${String(expected)} got ${String(actual)}`;
}

const clip = (value: unknown): string => {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	return text.length > 200 ? `${text.slice(0, 200)}... (${text.length} chars)` : text;
};

/** Replaces each @@n@@ of a repeated step with the round number. */
export function roundOf<T>(value: T, round: number): T {
	if (typeof value === "string") return value.replaceAll("@@n@@", String(round)) as T;
	if (Array.isArray(value)) return value.map((item) => roundOf(item, round)) as T;
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roundOf(item, round)])) as T;
	return value;
}

export function skippedOnBun(step: Step, isNative: boolean): boolean {
	return step.pendingSlice !== undefined && !isNative;
}

type Socket = {
	ws: WebSocket;
	frames: string[];
	waiters: Array<() => void>;
	closed?: { code: number; reason: string };
};

export type LiveDaemon = {
	dgHome: string;
	port: number;
	bound: Bound;
	stop(): Promise<void>;
};

const FAKE_TOOLS = ["systemctl", "launchctl", "loginctl", "secret-tool"] as const;

function fakeToolDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dg-ws-tools-"));
	for (const tool of FAKE_TOOLS) {
		const path = join(dir, tool);
		writeFileSync(path, "#!/bin/sh\nexit 0\n");
		chmodSync(path, 0o755);
	}
	return dir;
}

export async function bootLive(scenario: Scenario): Promise<LiveDaemon> {
	const dgHome = freshDgHome();
	const root = mkdtempSync(join(tmpdir(), "dg-ws-cwd-"));
	const tools = fakeToolDir();
	mkdirSync(join(root, "home"), { recursive: true });
	mkdirSync(join(root, "run"), { recursive: true });
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	const port = allocatePort();
	const bound: Bound = { port, owner: "", cwd: root, sessions: new Map(), claims: new Map() };
	const bin = join(root, "bin");
	for (const [name, target] of Object.entries(scenario.bin ?? {})) {
		mkdirSync(bin, { recursive: true });
		if (target === "") {
			writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
			chmodSync(join(bin, name), 0o755);
		} else symlinkSync(join(bin, target), join(bin, name));
	}
	const scenarioEnv = Object.fromEntries(Object.entries(scenario.env ?? {}).map(([key, value]) => [key, resolveText(value, bound)]));
	const basePath = `${tools}:${process.env.PATH ?? "/usr/bin:/bin"}`;
	if (scenario.config) {
		mkdirSync(dirname(paths.daemonConfigPath), { recursive: true });
		writeFileSync(paths.daemonConfigPath, JSON.stringify(resolveValue(scenario.config, bound)));
	}
	let proc: ReturnType<typeof spawnServe> | undefined;
	const cleanup = async (): Promise<void> => {
		killDaemonByPidFile(dgHome);
		if (proc) await stopServe(proc).catch(() => undefined);
		cleanupDgHome(dgHome);
		rmSync(root, { recursive: true, force: true });
		rmSync(tools, { recursive: true, force: true });
	};
	try {
		proc = spawnServe(dgHome, port, {
			DG_IDLE_TTL_MS: "600000",
			HOME: join(root, "home"),
			XDG_CONFIG_HOME: join(root, "home", ".config"),
			XDG_DATA_HOME: join(root, "home", ".local", "share"),
			XDG_STATE_HOME: join(root, "home", ".local", "state"),
			XDG_CACHE_HOME: join(root, "home", ".cache"),
			XDG_RUNTIME_DIR: join(root, "run"),
			...scenarioEnv,
			PATH: scenarioEnv.PATH === undefined ? basePath : `${scenarioEnv.PATH}:${basePath}`,
		});
		await waitForHealth(port, 8000);
		bound.owner = ownerTokenHeader(port)[OWNER_TOKEN_HEADER] ?? "";
		const health = (await (await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { Host: `127.0.0.1:${port}` } })).json()) as { daemonId: string };
		bound.daemonId = health.daemonId;
		for (const def of scenario.sessions ?? []) {
			const cwd = resolveText(def.cwd, bound);
			mkdirSync(cwd, { recursive: true });
			const boot = await registerSession(port, { cwd, role: def.role, workset: def.workset, agentIdentity: def.agentIdentity });
			bound.sessions.set(def.name, {
				id: boot.sessionId,
				token: boot.token,
				friendlyName: boot.friendlyName ?? "",
				cwd,
				agentIdentity: boot.agentIdentity ?? def.agentIdentity ?? "agent",
			});
		}
	} catch (error) {
		await cleanup();
		throw error;
	}
	return {
		dgHome,
		port,
		bound,
		stop: cleanup,
	};
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function connect(url: string, headers: Record<string, string>): Promise<Socket | undefined> {
	return new Promise((resolve) => {
		const ws = new WebSocket(url, { headers } as unknown as string[]);
		const socket: Socket = { ws, frames: [], waiters: [] };
		ws.addEventListener("message", (event) => {
			socket.frames.push(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8"));
			for (const wake of socket.waiters.splice(0)) wake();
		});
		ws.addEventListener("close", (event) => {
			socket.closed = { code: event.code, reason: event.reason };
			for (const wake of socket.waiters.splice(0)) wake();
			resolve(undefined);
		});
		ws.addEventListener("error", () => resolve(undefined));
		ws.addEventListener("open", () => resolve(socket));
	});
}

async function nextFrame(socket: Socket, waitMs: number): Promise<string | undefined> {
	const deadline = Date.now() + waitMs;
	while (socket.frames.length === 0 && Date.now() < deadline && !socket.closed) {
		await new Promise<void>((resolve) => {
			socket.waiters.push(resolve);
			setTimeout(resolve, Math.max(10, deadline - Date.now()));
		});
	}
	return socket.frames.shift();
}

async function refusal(url: string, headers: Record<string, string>): Promise<{ status: number; text: string; nosniff: boolean }> {
	const response = await fetch(url.replace("ws://", "http://"), {
		headers: { ...headers, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==" },
	});
	return { status: response.status, text: await response.text(), nosniff: response.headers.get(NOSNIFF) === "nosniff" };
}

function cliUrlOf(step: CliOpen, daemon: LiveDaemon): { url: string; headers: Record<string, string> } {
	const { bound } = daemon;
	const headers: Record<string, string> = { Host: `127.0.0.1:${daemon.port}` };
	if (step.origin !== null) headers.Origin = resolveText(step.origin, bound);
	const sessionId = step.sessionId !== undefined ? resolveText(step.sessionId, bound) : step.session !== undefined ? bound.sessions.get(step.session)?.id : undefined;
	if (sessionId !== undefined) headers[CLI_SESSION_ID_HEADER] = sessionId;
	if (step.token) headers[CLI_SESSION_TOKEN_HEADER] = "literal" in step.token ? resolveText(step.token.literal, bound) : (bound.sessions.get(step.token.session)?.token ?? "");
	for (const [name, value] of Object.entries(step.headers ?? {})) headers[name] = resolveText(value, bound);
	return { url: `ws://127.0.0.1:${daemon.port}/cli`, headers };
}

function urlOf(step: Extract<Step, { op: "open" }>, daemon: LiveDaemon): { url: string; headers: Record<string, string> } {
	if (step.kind === "cli") return cliUrlOf(step, daemon);
	const headers: Record<string, string> = { Host: `127.0.0.1:${daemon.port}` };
	if (step.origin !== null) headers.Origin = resolveText(step.origin, daemon.bound);
	let query = "";
	if (step.token) {
		const token = "literal" in step.token ? step.token.literal : (daemon.bound.sessions.get(step.token.session)?.token ?? "");
		if (step.token.via === "bearer") headers.Authorization = `Bearer ${token}`;
		else query = `?token=${encodeURIComponent(token)}`;
	}
	return { url: `ws://127.0.0.1:${daemon.port}/ws${query}`, headers };
}

export type ReplayOptions = { native: boolean; record?: boolean };

function readConfig(daemon: LiveDaemon): Record<string, unknown> {
	const file = resolveDgPaths({ env: { DG_HOME: daemon.dgHome } }).daemonConfigPath;
	return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
}

function writeConfigKeys(daemon: LiveDaemon, patch: Record<string, unknown>): void {
	const file = resolveDgPaths({ env: { DG_HOME: daemon.dgHome } }).daemonConfigPath;
	mkdirSync(dirname(file), { recursive: true });
	const next = { ...readConfig(daemon) };
	for (const [key, value] of Object.entries(patch)) {
		if (value === null || value === undefined) delete next[key];
		else next[key] = value;
	}
	writeFileSync(file, JSON.stringify(next));
}

async function seedMessages(daemon: LiveDaemon, scenario: Scenario): Promise<void> {
	for (const seed of scenario.seed?.userMessages ?? []) {
		const session = daemon.bound.sessions.get(seed.session);
		if (!session) throw new Error(`seed names unknown session ${seed.session}`);
		const socket = await connect(`ws://127.0.0.1:${daemon.port}/ws?token=${encodeURIComponent(session.token)}`, {
			Host: `127.0.0.1:${daemon.port}`,
			Origin: `http://127.0.0.1:${daemon.port}`,
		});
		if (!socket) throw new Error("the seed socket did not open");
		socket.ws.send(JSON.stringify({ type: "connect", sessionId: session.id, token: session.token, protocolVersion: 1 }));
		await nextFrame(socket, FRAME_WAIT_MS);
		for (let at = 0; at < seed.count; at++) {
			socket.ws.send(
				JSON.stringify({
					type: "user-message",
					sessionId: session.id,
					protocolVersion: 1,
					token: session.token,
					messageId: `${seed.idPrefix}-${at}`,
					body: resolveText(seed.body, daemon.bound),
				}),
			);
			const ack = await nextFrame(socket, FRAME_WAIT_MS * 3);
			if (ack === undefined) throw new Error(`seed message ${at} got no ack`);
		}
		socket.ws.close();
	}
}

/** Runs the scenario against a live daemon; with record set it fills each expectation from the answer instead of comparing. */
export async function runScenario(scenario: Scenario, daemon: LiveDaemon, options: ReplayOptions): Promise<Scenario> {
	const { bound } = daemon;
	const sockets = new Map<string, Socket>();
	const out: Step[] = [];
	const clock = new ScenarioClock();
	await seedMessages(daemon, scenario);
	for (const step of scenario.steps) {
		if (skippedOnBun(step, options.native)) {
			out.push(step);
			continue;
		}
		clock.check(step);
		clock.note(step);
		out.push(await runStep(step, daemon, sockets, options));
	}
	for (const socket of sockets.values()) socket.ws.close();
	return { ...scenario, steps: out };
}

async function runStep(step: Step, daemon: LiveDaemon, sockets: Map<string, Socket>, options: ReplayOptions): Promise<Step> {
	const { bound } = daemon;
	const record = options.record === true;
	const socketOf = (name: string): Socket => {
		const found = sockets.get(name);
		if (!found) throw new Error(`step names socket ${name} that is not open`);
		return found;
	};
	switch (step.op) {
		case "open": {
			const { url, headers } = urlOf(step, daemon);
			const socket = await connect(url, headers);
			if (socket) {
				sockets.set(step.socket, socket);
				if (!record && step.expect.status !== 101) throw new Error(`open ${step.socket}: expected ${step.expect.status}, the socket opened`);
				return { ...step, expect: { status: 101 } };
			}
			const answer = await refusal(url, headers);
			if (record) return { ...step, expect: { status: answer.status, text: answer.text, ...(answer.nosniff ? { nosniff: true } : {}) } };
			expectAnswer(`open ${step.socket}`, step.expect, answer.status, answer.text, answer.nosniff, bound);
			return step;
		}
		case "http": {
			const headers: Record<string, string> = { Host: `127.0.0.1:${daemon.port}`, [OWNER_TOKEN_HEADER]: bound.owner };
			for (const [name, value] of Object.entries(step.request.headers ?? {})) headers[name] = resolveText(value, bound);
			if (step.bindSession !== undefined) mkdirSync(String((JSON.parse(resolveText(step.request.body ?? "{}", bound)) as { cwd: string }).cwd), { recursive: true });
			const response = await fetch(`http://127.0.0.1:${daemon.port}${resolveText(step.request.path, bound)}`, {
				method: step.request.method,
				headers,
				body: step.request.body === undefined ? undefined : resolveText(step.request.body, bound),
			});
			const text = await response.text();
			const nosniff = response.headers.get(NOSNIFF) === "nosniff";
			if (step.bindSession !== undefined) {
				const started = JSON.parse(text) as { sessionId: string; token: string; friendlyName?: string; agentIdentity?: string };
				bound.sessions.set(step.bindSession, {
					id: started.sessionId,
					token: started.token,
					friendlyName: started.friendlyName ?? "",
					cwd: (JSON.parse(resolveText(step.request.body ?? "{}", bound)) as { cwd: string }).cwd,
					agentIdentity: started.agentIdentity ?? "agent",
				});
			}
			if (record) {
				const json = response.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as unknown) : undefined;
				return { ...step, expect: { status: response.status, ...(json === undefined ? { text } : { json: normalize(json, bound) }), ...(nosniff ? { nosniff } : {}) } };
			}
			expectAnswer(`http ${step.request.path}`, step.expect, response.status, text, nosniff, bound);
			return step;
		}
		case "send": {
			const text = "frame" in step ? JSON.stringify(resolveValue(step.frame, bound)) : resolveText(step.text, bound);
			socketOf(step.socket).ws.send(text);
			return step;
		}
		case "expect": {
			const raw = await nextFrame(socketOf(step.socket), FRAME_WAIT_MS);
			if (raw === undefined) throw new Error(`expect ${step.socket}: no frame within ${FRAME_WAIT_MS} ms`);
			const actual = JSON.parse(raw) as Record<string, unknown>;
			noteClaim(step.socket, actual, bound);
			noteRequest(step.socket, actual, bound);
			if (record) return { ...step, frame: normalize(placeholdOverwatch(placeholdCli(actual)), bound) as Record<string, unknown> };
			const problem = matchFrame(resolveValue(step.frame, bound), actual);
			if (problem) throw new Error(`expect ${step.socket}: ${problem}`);
			return step;
		}
		case "expectNone": {
			const socket = socketOf(step.socket);
			const raw = await nextFrame(socket, QUIET_MS);
			if (raw !== undefined) throw new Error(`expectNone ${step.socket}: got ${clip(raw)}`);
			return step;
		}
		case "expectClose": {
			const socket = socketOf(step.socket);
			const deadline = Date.now() + FRAME_WAIT_MS;
			while (!socket.closed && Date.now() < deadline) await sleep(20);
			if (!socket.closed) throw new Error(`expectClose ${step.socket}: the socket stayed open`);
			if (record) return { ...step, code: socket.closed.code, reason: socket.closed.reason === "" ? null : socket.closed.reason };
			if (socket.closed.code !== step.code) throw new Error(`expectClose ${step.socket}: code ${socket.closed.code}, wanted ${step.code}`);
			if (step.reason !== undefined && step.reason !== null && socket.closed.reason !== step.reason) {
				throw new Error(`expectClose ${step.socket}: reason ${socket.closed.reason}, wanted ${step.reason}`);
			}
			return step;
		}
		case "advance":
			await sleep(step.ms + 50);
			return step;
		case "config": {
			if (step.set) writeConfigKeys(daemon, resolveValue(step.set, bound));
			if (step.expect) {
				const config = readConfig(daemon);
				if (record) {
					const seen = Object.fromEntries(Object.keys(step.expect).map((key) => [key, config[key] ?? null]));
					return { ...step, expect: normalize(seen, bound) as Record<string, unknown> };
				}
				const wanted = resolveValue(step.expect, bound);
				for (const [key, value] of Object.entries(wanted)) {
					if ((config[key] ?? null) !== value) throw new Error(`config ${key}: ${JSON.stringify(config[key] ?? null)} is not ${JSON.stringify(value)}`);
				}
			}
			return step;
		}
		case "sigterm": {
			const pid = readPidFile(daemon.dgHome).pid;
			process.kill(pid, "SIGTERM");
			await waitForDaemonExit(daemon.dgHome, 8000).catch(() => undefined);
			return step;
		}
		case "close":
			socketOf(step.socket).ws.close();
			return step;
		case "drain":
			for (let at = 0; at < step.count; at++) {
				if ((await nextFrame(socketOf(step.socket), FRAME_WAIT_MS)) === undefined) throw new Error(`drain ${step.socket}: frame ${at + 1} of ${step.count} did not come`);
			}
			return step;
		case "repeat":
			for (let round = 0; round < step.count; round++) {
				for (const inner of step.steps) await runStep(roundOf(inner, round), daemon, sockets, { ...options, record: false });
			}
			return step;
	}
}

function noteClaim(socket: string, frame: Record<string, unknown>, bound: Bound): void {
	const message = frame.message as Record<string, unknown> | undefined;
	if (frame.type === "cli-recv-result" && typeof message?.claimId === "string") (bound.claims ??= new Map()).set(socket, message.claimId);
}

function noteRequest(socket: string, frame: Record<string, unknown>, bound: Bound): void {
	if (frame.type === "overwatch-open" && typeof frame.requestId === "string") (bound.requests ??= new Map()).set(socket, frame.requestId);
}

/** Replaces the random request id of an overwatch-open frame with a placeholder. */
export function placeholdOverwatch(frame: Record<string, unknown>): Record<string, unknown> {
	return frame.type === "overwatch-open" && typeof frame.requestId === "string" ? { ...frame, requestId: "@@uuid@@" } : frame;
}

/** Replaces the claim id, a random row id and the row sequence of a delivered cli-recv-result with placeholders. */
export function placeholdCli(frame: Record<string, unknown>): Record<string, unknown> {
	const message = frame.message as Record<string, unknown> | undefined;
	if (frame.type !== "cli-recv-result" || message === undefined) return frame;
	return {
		...frame,
		message: {
			...message,
			claimId: "@@claim-id@@",
			seq: "@@seq@@",
			...(typeof message.id === "string" && UUID_PATTERN.test(message.id) ? { id: "@@uuid@@" } : {}),
		},
	};
}

function expectAnswer(where: string, expect: HttpExpect, status: number, text: string, nosniff: boolean, bound: Bound): void {
	if (status !== expect.status) throw new Error(`${where}: status ${status}, wanted ${expect.status}; body ${clip(text)}`);
	if (expect.text !== undefined && text !== resolveText(expect.text, bound)) throw new Error(`${where}: text ${clip(text)}, wanted ${clip(expect.text)}`);
	if (expect.json !== undefined) {
		const problem = matchFrame(resolveValue(expect.json, bound), JSON.parse(text) as unknown);
		if (problem) throw new Error(`${where}: ${problem}`);
	}
	if (expect.nosniff !== undefined && nosniff !== expect.nosniff) throw new Error(`${where}: nosniff is ${nosniff}`);
}

export function normalize(value: unknown, bound: Bound): unknown {
	if (value === bound.port) return "@@port@@";
	if (typeof value === "string") {
		let out = value;
		if (TIME_PATTERN.test(out)) return "@@time@@";
		for (const [name, session] of bound.sessions) {
			out = out
				.replaceAll(groupLabelOf(session.cwd, session.friendlyName), `@@group-label:${name}@@`)
				.replaceAll(session.token, `@@token:${name}@@`)
				.replaceAll(session.id, `@@id:${name}@@`)
				.replaceAll(groupKeyOf(session.cwd, session.agentIdentity), `@@group-key:${name}@@`);
			if (out === session.friendlyName) out = `@@friendly-name:${name}@@`;
		}
		if (bound.daemonId !== undefined) out = out.replaceAll(bound.daemonId, "@@daemon-id@@");
		return out.replaceAll(bound.owner, "@@owner-token@@").replaceAll(`127.0.0.1:${bound.port}`, "@@host@@").replaceAll(String(bound.port), "@@port@@");
	}
	if (Array.isArray(value)) return value.map((item) => normalize(item, bound));
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item, bound)]));
	}
	return value;
}

const CLOCK_ATTEMPTS = 5;

async function runOnFreshDaemon(scenario: Scenario, options: ReplayOptions): Promise<Scenario> {
	const daemon = await bootLive(scenario);
	try {
		return await runScenario(scenario, daemon, options);
	} finally {
		await daemon.stop();
	}
}

export async function replayLive(scenario: Scenario, options: ReplayOptions): Promise<void> {
	await retryOnClockOverrun(() => runOnFreshDaemon(scenario, options), CLOCK_ATTEMPTS);
}

export async function recordLive(scenario: Scenario): Promise<Scenario> {
	return retryOnClockOverrun(() => runOnFreshDaemon(scenario, { native: false, record: true }), CLOCK_ATTEMPTS);
}
