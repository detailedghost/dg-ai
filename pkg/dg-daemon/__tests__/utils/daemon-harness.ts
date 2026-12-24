import "../build-pages-shim";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	ASSET_FILENAME_HEADER,
	CHAT_PROTOCOL_VERSION,
	CLI_SESSION_ID_HEADER,
	CLI_SESSION_TOKEN_HEADER,
	type DaemonHandle,
	DG_CHROME_EXTENSION_ORIGIN,
	OWNER_TOKEN_HEADER,
	type SessionBootstrap,
	type SessionRole,
	validateDaemonHandle,
	validateSessionBootstrap,
} from "@dg/common";
import { CURRENT_SCHEMA_VERSION } from "@dg/common/daemon-db";
import {
	readAssetSourceFile,
	readOwnerToken,
	resolveDgPaths,
} from "@dg/common/node";
import type { Subprocess } from "bun";
import { dgDbPath } from "../../src/dgdb/db";
import { credLiveAt } from "../../src/dgdb/domains/cred";
import { DG_DAEMON_PACKAGE_VERSION } from "../../src/server/status";
import { trackChild } from "./child-registry";

export { killTrackedChildren, settleChildren, trackChild } from "./child-registry";
export { getConfiguredAssetDirectory } from "../../src/assets/config";
export { ChatStore } from "../../src/store";

export const ENTRY = join(import.meta.dir, "../../src/index.ts");

const PORT_SEARCH_BASE = 20_480;
const PORT_SEARCH_SPAN = 12_288;
const PORT_BUCKETS = 512;
const PORT_BUCKET_STRIDE = PORT_SEARCH_SPAN / PORT_BUCKETS;

let nextPort =
	PORT_SEARCH_BASE + (process.pid % PORT_BUCKETS) * PORT_BUCKET_STRIDE;

function isPortFree(port: number): boolean {
	try {
		const probe = Bun.serve({
			hostname: "127.0.0.1",
			port,
			fetch: () => new Response(""),
		});
		probe.stop(true);
		return true;
	} catch {
		return false;
	}
}

/** A port no live process holds; two test packages running at once must not collide. */
export function allocatePort(): number {
	for (let tried = 0; tried < PORT_SEARCH_SPAN; tried++) {
		const candidate =
			PORT_SEARCH_BASE + ((nextPort++ - PORT_SEARCH_BASE) % PORT_SEARCH_SPAN);
		if (isPortFree(candidate)) return candidate;
	}
	throw new Error("the test harness found no free port to allocate");
}

const scratchDirs: string[] = [];

export function scratchDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), `${prefix}-test-`));
	scratchDirs.push(dir);
	return dir;
}

export function freshTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
	scratchDirs.push(dir);
	return dir;
}

export function removeScratchDirs(): void {
	for (const dir of scratchDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
}

const LIVE_HOME = process.env.DG_DAEMON_TEST_LIVE_HOME === "1";
const LIVE_IDENTITY = process.env.DG_AGE_IDENTITY ?? "";
const MIGRATING_HOME = process.env.DG_DB_MIGRATE === "1";

/** With DG_DAEMON_TEST_LIVE_HOME=1 each home is a live dg.db wrapped to the identity in DG_AGE_IDENTITY. */
export function freshDgHome(): string {
	const dir = scratchDir("dg-daemon");
	if (LIVE_HOME) {
		if (LIVE_IDENTITY === "") throw new Error("DG_DAEMON_TEST_LIVE_HOME=1 needs DG_AGE_IDENTITY");
		const made = Bun.spawnSync([process.execPath, join(import.meta.dir, "..", "..", "..", "..", "scripts", "dgdb-parity-home.ts"), "--live", "--identity", LIVE_IDENTITY, dir], {
			env: { ...process.env, DG_KEY_SOURCE: "file" },
			stdout: "pipe",
			stderr: "pipe",
		});
		if (made.exitCode !== 0) throw new Error(`the live dg.db home was not made: ${made.stderr.toString()}`);
	}
	return dir;
}

const liveIdentityStore = {
	read: async () => ({ identity: readFileSync(LIVE_IDENTITY, "utf8").trim(), source: "env" as const }),
	write: async (): Promise<never> => {
		throw new Error("the live test identity is read only");
	},
};

export const FILE_ONLY_SEAMS = LIVE_HOME || MIGRATING_HOME
	? { env: { DG_KEY_SOURCE: "file", DG_AGE_IDENTITY: LIVE_IDENTITY }, credentials: { identity: liveIdentityStore } }
	: { env: { DG_KEY_SOURCE: "file" } };

export function scanFileForBytes(path: string, needle: string): boolean {
	if (!existsSync(path)) return false;
	return readFileSync(path).includes(Buffer.from(needle, "utf8"));
}

export function findFileContaining(dir: string, needle: Buffer): boolean {
	if (!existsSync(dir)) return false;
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const stat = statSync(full);
		if (stat.isDirectory()) {
			if (findFileContaining(full, needle)) return true;
		} else if (readFileSync(full).includes(needle)) {
			return true;
		}
	}
	return false;
}

export function writeJsonFile(
	dir: string,
	name: string,
	contents: unknown,
): string {
	const path = join(dir, name);
	writeFileSync(path, JSON.stringify(contents));
	return path;
}

export function cleanupDgHome(dgHome: string): void {
	rmSync(dgHome, { recursive: true, force: true });
}

const LEAK_IDLE_TTL_MS = 120_000;

export function subprocessEnv(
	dgHome: string,
	port: number,
	extraEnv: Record<string, string> = {},
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (v !== undefined) env[k] = v;
	}
	env.DG_HOME = dgHome;
	env.DG_IDLE_TTL_MS = String(LEAK_IDLE_TTL_MS);
	env.DG_PORT = String(port);
	env.DG_KEY_SOURCE = "file";
	env.DG_DB_MIGRATE = process.env.DG_DB_MIGRATE === "1" ? "1" : "0";
	Object.assign(env, extraEnv);
	return env;
}

const dgHomeByPort = new Map<number, string>();

/** The native dg that stands in for the Bun daemon entry, or undefined for the Bun daemon. */
export function nativeTestBin(): string | undefined {
	const bin = process.env.DG_DAEMON_TEST_BIN;
	return bin === undefined || bin === "" ? undefined : bin;
}

function daemonCommand(args: string[]): string[] {
	const bin = nativeTestBin();
	if (bin === undefined) return [process.execPath, ENTRY, ...args];
	const log = process.env.DG_DAEMON_TEST_BIN_LOG;
	if (log !== undefined && log !== "") appendFileSync(log, `${args.join(" ")}\n`);
	return [bin, "daemon", ...args];
}

export function spawnServe(
	dgHome: string,
	port: number,
	extraEnv: Record<string, string> = {},
) {
	dgHomeByPort.set(port, dgHome);
	return trackChild(
		Bun.spawn(daemonCommand(["serve"]), {
			env: subprocessEnv(dgHome, port, extraEnv),
			stdout: "pipe",
			stderr: "pipe",
		}),
	);
}

export type ServeBoot = {
	dgHome: string;
	port: number;
	proc: ReturnType<typeof spawnServe>;
};

const BOOT_BIND_ATTEMPTS = 5;

/** Boots a daemon, retrying on a fresh port when another process wins the bind race. */
export async function bootServe(
	extraEnv: Record<string, string> = {},
): Promise<ServeBoot> {
	const dgHome = freshDgHome();
	let lastError: unknown;

	for (let attempt = 0; attempt < BOOT_BIND_ATTEMPTS; attempt++) {
		const port = allocatePort();
		const proc = spawnServe(dgHome, port, extraEnv);
		try {
			await waitForHealth(port);
			return { dgHome, port, proc };
		} catch (err) {
			lastError = err;
			proc.kill();
			await proc.exited;
		}
	}
	throw new Error(
		`no daemon became healthy in ${BOOT_BIND_ATTEMPTS} attempts under ${dgHome}: ${String(lastError)}`,
	);
}

export type CleanupSlot = {
	set(fn: () => Promise<void>): void;
	run(): Promise<void>;
};

export function createCleanupSlot(): CleanupSlot {
	let cleanup: (() => Promise<void>) | undefined;
	return {
		set(fn) {
			cleanup = fn;
		},
		async run() {
			await cleanup?.();
			cleanup = undefined;
		},
	};
}

export type StartResult = { stdout: string; stderr: string; exitCode: number };

/** Writes the prestart stamp that a native install home holds after its first start, so stamped verbs run natively. */
function stampForNativeBin(dgHome: string): void {
	stampForNativeEnv({ DG_HOME: dgHome });
}

/** Stamps the home that the given env resolves to; a no-op for the Bun daemon. */
export function stampForNativeEnv(env: Record<string, string>): void {
	if (nativeTestBin() === undefined) return;
	const stamp = join(resolveDgPaths({ env, homeDir: env.HOME }).daemonDir, "native-prestart.json");
	if (existsSync(stamp)) return;
	mkdirSync(dirname(stamp), { recursive: true });
	writeFileSync(stamp, JSON.stringify({ version: DG_DAEMON_PACKAGE_VERSION, schema: CURRENT_SCHEMA_VERSION }));
}

export async function runDaemonCommand(
	dgHome: string,
	...args: string[]
): Promise<StartResult> {
	stampForNativeBin(dgHome);
	const proc = trackChild(Bun.spawn(daemonCommand(args), {
		env: subprocessEnv(dgHome, 0),
		stdout: "pipe",
		stderr: "pipe",
	}));
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

/** The spawn argv and env of one CLI call; the native bin gets a stamped home and the daemon prefix. */
export function cliInvocation(
	dgHome: string,
	args: string[],
	port = 0,
	extraEnv: Record<string, string> = {},
): { argv: string[]; env: Record<string, string> } {
	stampForNativeBin(dgHome);
	return { argv: daemonCommand(args), env: subprocessEnv(dgHome, port, extraEnv) };
}

export async function runStatus(
	dgHome: string,
	extraEnv: Record<string, string> = {},
): Promise<StartResult> {
	const proc = trackChild(Bun.spawn(daemonCommand(["status"]), {
		env: subprocessEnv(dgHome, 0, extraEnv),
		stdout: "pipe",
		stderr: "pipe",
	}));
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

const PID_FILE_WAIT_MS = 2000;

/** Fails a native boot whose pid file names a process that is not the native dg; Linux only. */
async function assertNativeDaemon(port: number): Promise<void> {
	const bin = nativeTestBin();
	const dgHome = dgHomeByPort.get(port);
	if (bin === undefined || dgHome === undefined || process.platform !== "linux") return;
	const handle = await waitForPidFile(dgHome, PID_FILE_WAIT_MS);
	const actual = readlinkSync(`/proc/${handle.pid}/exe`);
	const expected = realpathSync(bin);
	if (actual !== expected) {
		throw new Error(
			`DG_DAEMON_TEST_BIN is set, but /proc/${handle.pid}/exe is ${actual} and not ${expected}`,
		);
	}
}

/** With DG_DB_MIGRATE=1 a native boot must have moved the credentials; a skipped move would let a credential spec pass on credentials.db. */
function assertMigratedHome(port: number): void {
	const dgHome = dgHomeByPort.get(port);
	if (process.env.DG_DB_MIGRATE !== "1" || nativeTestBin() === undefined || dgHome === undefined) return;
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	const old = existsSync(paths.credentialsDbPath) ? new Database(paths.credentialsDbPath, { readonly: true }) : undefined;
	const fence = (old?.query("PRAGMA user_version").get() as { user_version: number } | undefined)?.user_version;
	old?.close();
	if (!credLiveAt(dgDbPath(paths)) || fence !== 1001) {
		throw new Error(`DG_DB_MIGRATE=1 is set, but ${dgHome} is not live (credentials.db user_version ${String(fence)}); the move was skipped`);
	}
}

export async function waitForHealth(
	port: number,
	timeoutMs = 3000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown;
	while (Date.now() < deadline) {
		let healthy = false;
		try {
			const resp = await fetch(`http://127.0.0.1:${port}/healthz`, {
				headers: { Host: `127.0.0.1:${port}` },
			});
			healthy = resp.ok;
			if (!healthy) lastError = new Error(`/healthz responded ${resp.status}`);
		} catch (err) {
			lastError = err;
		}
		if (healthy) {
			await assertNativeDaemon(port);
			assertMigratedHome(port);
			return;
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(
		`daemon on port ${port} never became healthy: ${String(lastError)}`,
	);
}

export function readDaemonLog(dgHome: string): string {
	const { logDir } = resolveDgPaths({ env: { DG_HOME: dgHome } });
	if (!existsSync(logDir)) return "";
	return readdirSync(logDir)
		.filter((name) => name.endsWith(".log"))
		.map((name) => readFileSync(join(logDir, name), "utf8"))
		.join("");
}

export function readPidFile(dgHome: string): DaemonHandle {
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	const raw = JSON.parse(readFileSync(paths.pidPath, "utf8"));
	return validateDaemonHandle(raw);
}

export async function waitForPidFile(
	dgHome: string,
	timeoutMs = 5000,
): Promise<DaemonHandle> {
	const deadline = Date.now() + timeoutMs;
	let lastErr: unknown;
	while (Date.now() < deadline) {
		try {
			return readPidFile(dgHome);
		} catch (err) {
			lastErr = err;
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(
		`pid file never appeared under ${dgHome}: ${String(lastErr)}`,
	);
}

export function killDaemonByPidFile(dgHome: string): void {
	try {
		const handle = readPidFile(dgHome);
		process.kill(handle.pid, "SIGTERM");
	} catch {}
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		const code =
			typeof err === "object" && err !== null && "code" in err
				? err.code
				: undefined;
		return code !== "ESRCH";
	}
}

/** Waits for the daemon to exit so a replacement can open the sqlite store. */
export async function waitForDaemonExit(
	dgHome: string,
	timeoutMs = 5000,
): Promise<void> {
	let pid: number | undefined;
	try {
		pid = readPidFile(dgHome).pid;
	} catch {
		return;
	}
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!pidAlive(pid)) return;
		try {
			if (readPidFile(dgHome).pid !== pid) return;
		} catch {
			return;
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error(
		`daemon pid ${pid} under ${dgHome} did not exit within ${timeoutMs}ms`,
	);
}

export async function stopServe(proc: Subprocess): Promise<void> {
	proc.kill();
	await proc.exited;
}

export function ownerTokenHeader(port: number): Record<string, string> {
	const home = dgHomeByPort.get(port);
	const owner = readOwnerToken(
		resolveDgPaths(home === undefined ? undefined : { env: { DG_HOME: home } }),
	);
	if (owner === undefined) throw new Error("owner token was not written");
	return { [OWNER_TOKEN_HEADER]: owner };
}

export type SessionBoot = {
	dgHome: string;
	port: number;
	bootstrap: SessionBootstrap;
};

export type RegisterSessionInput = {
	cwd?: string;
	role?: SessionRole;
	workset?: string;
	agentIdentity?: string;
};

export async function registerSession(
	port: number,
	input: RegisterSessionInput = {},
): Promise<SessionBootstrap> {
	const resp = await fetch(`http://127.0.0.1:${port}/start`, {
		method: "POST",
		headers: {
			Host: `127.0.0.1:${port}`,
			...ownerTokenHeader(port),
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			cwd: input.cwd ?? process.cwd(),
			role: input.role ?? "agent",
			...(input.workset ? { workset: input.workset } : {}),
			...(input.agentIdentity ? { agentIdentity: input.agentIdentity } : {}),
		}),
	});
	if (!resp.ok) {
		throw new Error(
			`session registration failed: ${resp.status} ${await resp.text()}`,
		);
	}
	return validateSessionBootstrap(await resp.json());
}

export async function startWithSession(
	extraEnv: Record<string, string> = {},
): Promise<SessionBoot> {
	const dgHome = freshDgHome();
	const port = allocatePort();
	spawnServe(dgHome, port, extraEnv);
	await waitForHealth(port);
	const bootstrap = await registerSession(port);
	return { dgHome, port, bootstrap };
}

export async function sessionCredentials(
	dgHome: string,
	sessionId: string,
): Promise<Credentials> {
	const handle = readPidFile(dgHome);
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	const owner = readOwnerToken(paths);
	const response = await fetch(
		`http://127.0.0.1:${handle.port}/sessions/local?session=${encodeURIComponent(sessionId)}`,
		{
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				...(owner === undefined ? {} : { [OWNER_TOKEN_HEADER]: owner }),
			},
		},
	);
	if (!response.ok) {
		throw new Error(`session lookup failed: ${response.status}`);
	}
	const body = (await response.json()) as {
		sessions?: { sessionId?: string; token?: string }[];
	};
	const match = body.sessions?.find(
		(session) => session.sessionId === sessionId,
	);
	if (!match || typeof match.token !== "string") {
		throw new Error(`session ${sessionId} is not in the daemon database`);
	}
	return { sessionId, token: match.token };
}

export async function spawnSession(
	dgHome: string,
	port: number,
	sessionId: string,
	opts: {
		workset?: string;
		agentIdentity?: string;
		orchestrator?: boolean;
	} = {},
): Promise<Credentials> {
	const credentials = await sessionCredentials(dgHome, sessionId);
	const ws = await connectCli(port, credentials);
	const frames = collectFrames(ws);
	send(ws, {
		type: "session-create",
		sessionId: credentials.sessionId,
		token: credentials.token,
		role: opts.orchestrator ? "orchestrator" : "agent",
		...(opts.workset ? { workset: opts.workset } : {}),
		...(opts.agentIdentity ? { agentIdentity: opts.agentIdentity } : {}),
	});
	const pending = await waitForValue(
		() => frames.find((f) => frameType(f) === "session-pending"),
		5000,
		"a session-pending response to session-create",
	);
	ws.close();
	return (pending as { newSession: Credentials }).newSession;
}

export async function closeSession(
	dgHome: string,
	port: number,
	sessionId: string,
): Promise<void> {
	const credentials = await sessionCredentials(dgHome, sessionId);
	const ws = await connectCli(port, credentials);
	const frames = collectFrames(ws);
	send(ws, {
		type: "session-close",
		sessionId: credentials.sessionId,
		token: credentials.token,
	});
	await waitForValue(
		() => frames.find((f) => frameType(f) === "session-closed"),
		5000,
		"a session-closed response to session-close",
	);
	ws.close();
}

export type RecvOutcome = {
	outcome: "delivered" | "empty" | "timeout" | "closed";
	message?: Record<string, unknown>;
};

export async function recvMessage(
	dgHome: string,
	port: number,
	sessionId: string,
	opts: { block?: boolean; timeoutMs?: number } = {},
): Promise<RecvOutcome> {
	const credentials = await sessionCredentials(dgHome, sessionId);
	const timeoutMs = opts.timeoutMs ?? 30_000;
	const ws = await connectCli(port, credentials);
	const frames = collectFrames(ws);
	send(ws, {
		type: "cli-recv",
		block: opts.block ?? false,
		...(opts.block ? { timeoutMs } : {}),
	});
	const result = (await waitForValue(
		() => frames.find((f) => frameType(f) === "cli-recv-result"),
		timeoutMs + 2000,
		"a cli-recv-result response",
	)) as RecvOutcome;
	if (result.outcome === "delivered" && result.message) {
		send(ws, { type: "cli-ack", claimId: result.message.claimId as string });
	}
	ws.close();
	return result;
}

export async function stageAsset(
	dgHome: string,
	port: number,
	sessionId: string,
	sourcePath: string,
): Promise<string> {
	const credentials = await sessionCredentials(dgHome, sessionId);
	const filename = basename(sourcePath);
	const bytes = readAssetSourceFile(sourcePath);
	const resp = await fetch(`http://127.0.0.1:${port}/assets`, {
		method: "POST",
		headers: {
			Host: `127.0.0.1:${port}`,
			[CLI_SESSION_ID_HEADER]: credentials.sessionId,
			[CLI_SESSION_TOKEN_HEADER]: credentials.token,
			[ASSET_FILENAME_HEADER]: encodeURIComponent(filename),
		},
		body: new Uint8Array(
			bytes.buffer as ArrayBuffer,
			bytes.byteOffset,
			bytes.byteLength,
		),
	});
	if (!resp.ok) throw new Error(await resp.text());
	const result = (await resp.json()) as { assetId: string };
	return result.assetId;
}

export function wsUrl(port: number, path: "/ws" | "/cli"): string {
	return `ws://127.0.0.1:${port}${path}`;
}

type BunWebSocketCtor = new (
	url: string,
	options?: Bun.WebSocketOptions,
) => WebSocket;
const BunWebSocket = WebSocket as unknown as BunWebSocketCtor;

export type Credentials = { sessionId: string; token: string };

export function cliSocket(port: number, credentials: Credentials): WebSocket {
	return new BunWebSocket(wsUrl(port, "/cli"), {
		headers: {
			[CLI_SESSION_ID_HEADER]: credentials.sessionId,
			[CLI_SESSION_TOKEN_HEADER]: credentials.token,
		},
	});
}

export async function connectCli(
	port: number,
	credentials: Credentials,
): Promise<WebSocket> {
	const ws = cliSocket(port, credentials);
	await waitForOpen(ws);
	return ws;
}

export const EXTENSION_ORIGIN = DG_CHROME_EXTENSION_ORIGIN;
export const BROWSER_ORIGIN = "https://evil.example";

export function wsExtensionSocket(port: number): WebSocket {
	return new BunWebSocket(wsUrl(port, "/ws"), {
		headers: { Origin: EXTENSION_ORIGIN },
	});
}

export function sendConnectHandshake(
	ws: WebSocket,
	credentials: Credentials,
	protocolVersion: number,
	extensionVersion?: string,
): void {
	ws.send(
		JSON.stringify({
			type: "connect",
			sessionId: credentials.sessionId,
			token: credentials.token,
			protocolVersion,
			...(extensionVersion ? { extensionVersion } : {}),
		}),
	);
}

export function frameType(f: unknown): string | undefined {
	return (f as { type?: string }).type;
}

export function send(ws: WebSocket, frame: Record<string, unknown>): void {
	ws.send(JSON.stringify({ protocolVersion: CHAT_PROTOCOL_VERSION, ...frame }));
}

export async function connectPage(
	port: number,
	credentials: Credentials,
	protocolVersion: number = CHAT_PROTOCOL_VERSION,
	extensionVersion?: string,
): Promise<WebSocket> {
	const page = wsExtensionSocket(port);
	await waitForOpen(page);
	sendConnectHandshake(page, credentials, protocolVersion, extensionVersion);
	await new Promise((r) => setTimeout(r, 100));
	return page;
}

export function closeSockets(sockets: WebSocket[]): void {
	for (const socket of sockets) socket.close();
	sockets.length = 0;
}

export async function deliverUserMessage(
	port: number,
	credentials: Credentials,
	body: string,
): Promise<void> {
	const page = await connectPage(port, credentials);
	page.send(
		JSON.stringify({
			type: "user-message",
			sessionId: credentials.sessionId,
			token: credentials.token,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			messageId: randomUUID(),
			body,
		}),
	);
	await new Promise((r) => setTimeout(r, 150));
	page.close();
}

export function waitForOpen(ws: WebSocket, timeoutMs = 3000): Promise<void> {
	return new Promise((resolve, reject) => {
		const t = setTimeout(
			() => reject(new Error("WebSocket did not open in time")),
			timeoutMs,
		);
		ws.addEventListener(
			"open",
			() => {
				clearTimeout(t);
				resolve();
			},
			{ once: true },
		);
		ws.addEventListener(
			"error",
			() => {
				clearTimeout(t);
				reject(new Error("WebSocket errored before opening"));
			},
			{ once: true },
		);
	});
}

export type ClosedInfo = { code: number; reason: string };

export function waitForClose(
	ws: WebSocket,
	timeoutMs = 3000,
): Promise<ClosedInfo> {
	return new Promise((resolve, reject) => {
		const t = setTimeout(
			() => reject(new Error("WebSocket did not close in time")),
			timeoutMs,
		);
		ws.addEventListener(
			"close",
			(ev) => {
				clearTimeout(t);
				const closeEvent = ev as CloseEvent;
				resolve({ code: closeEvent.code, reason: closeEvent.reason });
			},
			{ once: true },
		);
	});
}

export function collectFrames(ws: WebSocket): unknown[] {
	const frames: unknown[] = [];
	ws.addEventListener("message", (ev) => {
		try {
			frames.push(JSON.parse(ev.data as string));
		} catch {
			frames.push(ev.data);
		}
	});
	return frames;
}

export async function waitForValue<T>(
	check: () => T | undefined,
	timeoutMs = 3000,
	label = "condition",
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const v = check();
		if (v !== undefined) return v;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error(`timed out waiting for ${label}`);
}

export type CredentialsResult = {
	type: string;
	sessionId: string;
	requestId: string;
	ok: boolean;
	value?: unknown;
	error?: string;
};

export function credentialRequest(
	cli: WebSocket,
	fields: Record<string, unknown>,
): string {
	const requestId = randomUUID();
	send(cli, { type: "cli-credentials-request", requestId, ...fields });
	return requestId;
}

export function credentialResult(
	frames: unknown[],
	requestId: string,
): Promise<CredentialsResult> {
	return waitForValue(
		() =>
			frames.find((raw) => {
				const frame = raw as CredentialsResult;
				return (
					frame.type === "cli-credentials-result" &&
					frame.requestId === requestId
				);
			}) as CredentialsResult | undefined,
		2000,
		`credentials result ${requestId}`,
	);
}
