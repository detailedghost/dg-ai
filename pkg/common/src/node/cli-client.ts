import { CHAT_CLI_PATH, CHAT_PROTOCOL_VERSION, type DaemonHandle } from "../chat-format";
import {
	CLI_SESSION_ID_HEADER,
	CLI_SESSION_TOKEN_HEADER,
	type CliRequest,
	OWNER_TOKEN_HEADER,
} from "../cli-wire";
import { CHAT_SESSIONS_LOCAL_PATH } from "../session-connect";
import { DgCliError, describeError } from "../errors";
import { noteSecret } from "../redact";
import { readOwnerToken } from "./owner-token";
import { type DgPaths, resolveDgPaths } from "./dg-paths";
import { isTrustedDaemon, loopbackHostHeader, readPidFile, requireMatchingProtocol } from "./pidfile";
import {
	findSessionByRef,
	readSessionFiles,
	selectSoleSession,
	type SessionTokenRecord,
} from "./session-tokens";

const CLI_CONNECT_TIMEOUT_MS = 2_000;

/** Loopback connection and private session capability; never print its token. */
export type ResolvedSession = {
	port: number;
	sessionId: string;
	token: string;
};

type BunWebSocketCtor = new (
	url: string,
	options?: Bun.WebSocketOptions,
) => WebSocket;
const BunWebSocket = WebSocket as unknown as BunWebSocketCtor;

const LOCAL_SESSION_LOOKUP_MS = 1_000;

async function fetchLocalSessions(
	port: number,
	paths: DgPaths,
	sessionId?: string,
): Promise<SessionTokenRecord[]> {
	const owner = readOwnerToken(paths);
	if (owner === undefined) return [];
	const query =
		sessionId === undefined ? "" : `?session=${encodeURIComponent(sessionId)}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), LOCAL_SESSION_LOOKUP_MS);
	let response: Response;
	try {
		response = await fetch(
			`http://127.0.0.1:${port}${CHAT_SESSIONS_LOCAL_PATH}${query}`,
			{
				headers: {
					...loopbackHostHeader(port),
					[OWNER_TOKEN_HEADER]: owner,
				},
				redirect: "error",
				signal: controller.signal,
			},
		);
	} catch {
		return [];
	} finally {
		clearTimeout(timer);
	}
	if (!response.ok) return [];
	const body = (await response.json()) as { sessions?: unknown };
	if (!Array.isArray(body.sessions)) return [];
	return body.sessions.flatMap((value) => {
		if (typeof value !== "object" || value === null) return [];
		const record = value as Partial<SessionTokenRecord>;
		if (
			typeof record.sessionId !== "string" ||
			typeof record.cwd !== "string" ||
			typeof record.agentIdentity !== "string"
		) {
			return [];
		}
		const token = typeof record.token === "string" ? record.token : "";
		if (token.length > 0) noteSecret(token);
		return [
			{
				sessionId: record.sessionId,
				token,
				cwd: record.cwd,
				agentIdentity: record.agentIdentity,
				...(typeof record.friendlyName === "string" && record.friendlyName !== ""
					? { friendlyName: record.friendlyName }
					: {}),
			},
		];
	});
}

/** Resolves an explicit session id or friendly name, or the sole cwd match, requiring a live daemon and compatible protocol. */
export async function resolveCliSession(
	explicitSessionId?: string,
	paths: DgPaths = resolveDgPaths(),
	env: NodeJS.ProcessEnv = process.env,
	options: { verifiedHandle?: DaemonHandle } = {},
): Promise<ResolvedSession & { agentIdentity: string; friendlyName?: string }> {
	const handle = options.verifiedHandle ?? readPidFile(paths);
	const noDaemon = "no live dg daemon pid file was found";
	if (!handle) throw new DgCliError(noDaemon);
	requireMatchingProtocol(
		handle,
		'Run "dg install" so both binaries come from the same release, ' +
			`then stop the daemon (pid ${handle.pid}) once nothing depends on it.`,
	);
	if (options.verifiedHandle === undefined && !(await isTrustedDaemon(handle))) throw new DgCliError(noDaemon);

	let records: SessionTokenRecord[] = [];
	try {
		records = await fetchLocalSessions(handle.port, paths);
	} catch {
		records = [];
	}
	if (records.length === 0) records = readSessionFiles(paths.sessionsDir);
	const requestedSessionId = explicitSessionId ?? (env.DG_SESSION_ID || undefined);
	const chosen =
		requestedSessionId === undefined
			? selectSoleSession(records)
			: findSessionByRef(records, requestedSessionId);
	if (!chosen) {
		throw new DgCliError(
			`no usable session ${requestedSessionId} is registered on the daemon.`,
		);
	}
	let token = chosen.token;
	if (token.length === 0) {
		const detailed = await fetchLocalSessions(handle.port, paths, chosen.sessionId);
		token = detailed[0]?.token ?? "";
	}
	if (token.length === 0) {
		throw new DgCliError(
			`no usable session ${chosen.sessionId} is registered on the daemon.`,
		);
	}
	noteSecret(token);
	return {
		port: handle.port,
		sessionId: chosen.sessionId,
		token,
		agentIdentity: chosen.agentIdentity,
		...(chosen.friendlyName === undefined ? {} : { friendlyName: chosen.friendlyName }),
	};
}

/** Authenticated loopback CLI transport; callers own response correlation and connection cleanup. */
export class CliClient {
	private constructor(
		private readonly socket: WebSocket,
		readonly session: ResolvedSession,
	) {}

	/** Authenticates the WebSocket with the session capability, or the given headers, and rejects connection failures within a bound. */
	static connect(
		session: ResolvedSession,
		timeoutMs = CLI_CONNECT_TIMEOUT_MS,
		headers: Record<string, string> = {
			[CLI_SESSION_ID_HEADER]: session.sessionId,
			[CLI_SESSION_TOKEN_HEADER]: session.token,
		},
	): Promise<CliClient> {
		return new Promise((resolve, reject) => {
			let socket: WebSocket;
			try {
				socket = new BunWebSocket(
					`ws://127.0.0.1:${session.port}${CHAT_CLI_PATH}`,
					{ headers },
				);
			} catch (error) {
				reject(
					new DgCliError(
						`cannot connect to dg daemon on port ${session.port}: ${describeError(error)}`,
					),
				);
				return;
			}

			const cleanup = () => {
				clearTimeout(timer);
				socket.removeEventListener("open", onOpen);
				socket.removeEventListener("error", onError);
			};
			const onOpen = () => {
				cleanup();
				resolve(new CliClient(socket, session));
			};
			const onError = () => {
				cleanup();
				reject(
					new DgCliError(
						`cannot connect to dg daemon on port ${session.port}; the daemon may be stopped or the session capability may be invalid`,
					),
				);
			};
			const timer = setTimeout(() => {
				cleanup();
				socket.close();
				reject(
					new DgCliError(
						`timed out connecting to dg daemon on port ${session.port}`,
					),
				);
			}, timeoutMs);
			socket.addEventListener("open", onOpen, { once: true });
			socket.addEventListener("error", onError, { once: true });
		});
	}

	/** Sends a typed frame on the authenticated socket; response handling remains the caller's responsibility. */
	send(frame: CliRequest): void {
		this.socket.send(JSON.stringify(frame));
	}

	/** Waits only for replies accepted by the caller's type predicate; cleans listeners on timeout/disconnect. */
	request<T>(
		frame: CliRequest,
		accept: (value: unknown) => value is T,
		timeoutMs: number,
	): Promise<T> {
		return new Promise((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer);
				this.socket.removeEventListener("message", onMessage);
				this.socket.removeEventListener("close", onClose);
				this.socket.removeEventListener("error", onError);
			};
			const onMessage = (event: MessageEvent) => {
				let parsed: unknown;
				try {
					parsed = JSON.parse(event.data as string);
				} catch {
					return;
				}
				if (!accept(parsed)) return;
				cleanup();
				resolve(parsed);
			};
			const onClose = () => {
				cleanup();
				reject(new DgCliError("dg daemon closed the CLI connection"));
			};
			const onError = () => {
				cleanup();
				reject(new DgCliError("the dg daemon CLI connection failed"));
			};
			const timer = setTimeout(() => {
				cleanup();
				reject(new DgCliError("dg daemon did not answer the CLI request"));
			}, timeoutMs);
			this.socket.addEventListener("message", onMessage);
			this.socket.addEventListener("close", onClose, { once: true });
			this.socket.addEventListener("error", onError, { once: true });
			this.send(frame);
		});
	}

	/** Runs the handler once when the socket closes, for any reason. */
	onClose(handler: () => void): void {
		this.socket.addEventListener("close", handler, { once: true });
	}

	/** Closes the host-owned connection once all required requests have settled. */
	close(): void {
		this.socket.close();
	}
}

/** Builds a private authenticated envelope for frame types that require the session token. */
export function frameEnvelope(session: ResolvedSession) {
	return {
		sessionId: session.sessionId,
		token: session.token,
		protocolVersion: CHAT_PROTOCOL_VERSION,
	};
}
