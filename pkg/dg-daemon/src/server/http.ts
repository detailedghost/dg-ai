import { randomUUID } from "node:crypto";
import {
	ASSET_FILENAME_HEADER,
	AssetTooLargeError,
	CHAT_ASSETS_PATH,
	CHAT_ATTACH_PATH,
	CHAT_CLI_PATH,
	CHAT_CODE_PATH,
	CHAT_EXCHANGE_PATH,
	CHAT_HEALTH_PATH,
	CHAT_JOBS_PATH,
	CHAT_LEGACY_HEALTH_PATH,
	CHAT_MAX_ASSET_BYTES,
	CHAT_MAX_PAYLOAD_BYTES,
	CHAT_PROTOCOL_VERSION,
	CHAT_SESSIONS_CLEAR_PATH,
	CHAT_SESSIONS_LOCAL_PATH,
	CHAT_START_PATH,
	CHAT_STATUS_PATH,
	CHAT_WS_PATH,
	CLI_SESSION_ID_HEADER,
	CLI_SESSION_TOKEN_HEADER,
	decideLocalAttach,
	describeError,
	JOB_CREDENTIALS_PATH_PATTERN,
	noteSecret,
	OVERWATCH_SESSION_ID,
	type OverwatchAction,
	OWNER_TOKEN_HEADER,
	SECRET_INTAKE_PATH,
	SERVICE_API_CREDENTIALS_PATH,
	type SessionRole,
	validateAttachRequest,
	validateOverwatchAction,
} from "@dg/common";
import { type DgPaths, readOwnerToken, tokensEqual } from "@dg/common/node";
import type { Server } from "bun";
import { installAssetLifecycle } from "../assets/cleanup";
import {
	assetContentDisposition,
	resolveAssetContentType,
} from "../assets/content-type";
import { deleteStagedAsset } from "../assets/delete";
import { registerAsset } from "../assets/register";
import { assertFlatSegment } from "../assets/safe-path";
import { type AssetServeResult, resolveAssetForServing } from "../assets/serve";
import type { DispatchScheduler } from "../dispatch";
import type { ParsedJob } from "../jobs/config";
import type { JobControl } from "../jobs/control";
import {
	DEFAULT_ARCHIVE_MAX_ROWS,
	DEFAULT_ARCHIVE_TTL_MS,
	WAL_CHECKPOINT_PAGE_THRESHOLD,
} from "../session/archive";
import { SESSION_MAX_ACTIVE_DEFAULT } from "../session/limits";
import { projectLocalSessions } from "../session/local-sessions";
import type { CreateSessionInput, SessionRegistry } from "../session/registry";
import type { ChatStore } from "../store";
import type { CredentialStore } from "../store/credentials-store";
import { readEnvNumber } from "../utils/env";
import { type AttachLimiter, createAttachLimiter } from "./attach-limiter";
import { readCappedBody, refuse } from "./capped-body";
import {
	abortPendingWork,
	type ConnectionManager,
	createSocketState,
	resolveDrainWaiters,
	type SocketState,
} from "./connection";
import { hasCredentialGrant } from "./credentials";
import { isLoopbackHost } from "./host-guard";
import { handleJobCredentials } from "./job-credentials";
import type { Logger } from "./log";
import {
	bearerToken,
	claimsLocalPage,
	getPinnedOrigin,
	isBrowserOrigin,
	isExtensionOrigin,
	isLocalPageOrigin,
	isTrustedExtensionOrigin,
	pinOriginIfUnset,
	requireLocalPageOrigin,
} from "./origin";
import {
	createPageCodes,
	type PageCodes,
	SECRET_INTENT_TTL_MS,
} from "./page-codes";
import { localPageResponse } from "./pages";
import {
	handleSecretIntake,
	handleSecretName,
	type SecretIntent,
} from "./secret-intake";
import { handleServiceApiCredentials, type ServiceApiRefresh } from "./service-api";
import { renderStatus, type StatusDeps } from "./status";

const ASSET_TOO_LARGE_MESSAGE = "refused: asset exceeds CHAT_MAX_ASSET_BYTES";

export type HttpServerDeps = {
	port: number;
	instanceId: string;
	daemonId: string;
	paths: DgPaths;
	registry: SessionRegistry;
	connections: ConnectionManager;
	logger: Logger;
	noteActivity: () => void;
	statusDeps: Omit<StatusDeps, "instanceId" | "boundPort" | "registry">;
	store: ChatStore;
	credentials: CredentialStore;
	dispatchScheduler: DispatchScheduler;
	jobs: JobControl;
	readJobs: () => ParsedJob[];
	refresh: Omit<ServiceApiRefresh, "paths" | "readJobs">;
};

export const WS_PAYLOAD_HEADROOM_BYTES = 4096;
const NOSNIFF_HEADERS = { "X-Content-Type-Options": "nosniff" };

function json(body: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(body), {
		...init,
		headers: {
			"Content-Type": "application/json",
			...NOSNIFF_HEADERS,
			...init.headers,
		},
	});
}

/** An Origin must pass the extension gate, and every request needs the credential: Origin binds browsers only. */
function refuseForeignOrigin(
	req: Request,
	paths: DgPaths,
	hasCredential: () => boolean,
): Response | undefined {
	if (req.headers.get("origin") !== null) {
		const refusal = requireExtensionOrigin(req, paths);
		if (refusal) return refusal;
	}
	return hasCredential()
		? undefined
		: new Response("refused", { status: 403, headers: NOSNIFF_HEADERS });
}

/** The WebSocket upgrade keeps the stricter gate: a browser always sends an Origin. */
function requireExtensionOrigin(
	req: Request,
	paths: DgPaths,
): Response | undefined {
	const origin = req.headers.get("origin");
	if (!isTrustedExtensionOrigin(origin)) {
		return new Response("refused: requires the DeeGee extension Origin", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	const pinnedOrigin = getPinnedOrigin(paths);
	if (pinnedOrigin !== undefined && pinnedOrigin !== origin) {
		return new Response(
			"refused: Origin does not match the pinned extension origin — if the " +
				"extension moved (e.g. an unpacked reload from a new path), run " +
				"`dg daemon origin clear` and reconnect",
			{ status: 400, headers: NOSNIFF_HEADERS },
		);
	}
	return undefined;
}

function requirePinnedExtensionOrigin(
	req: Request,
	paths: DgPaths,
): Response | undefined {
	const origin = req.headers.get("origin");
	const pinnedOrigin = getPinnedOrigin(paths);
	if (pinnedOrigin === undefined) {
		return new Response(
			"refused: no authenticated extension origin is pinned",
			{
				status: 400,
				headers: NOSNIFF_HEADERS,
			},
		);
	}
	if (origin === null) {
		return new Response("refused", { status: 403, headers: NOSNIFF_HEADERS });
	}
	if (!isExtensionOrigin(origin) || origin !== pinnedOrigin) {
		return new Response(
			"refused: Origin does not match a pinned extension origin",
			{
				status: 400,
				headers: NOSNIFF_HEADERS,
			},
		);
	}
	return undefined;
}

function requireLocalOrPinnedOrigin(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Response | undefined {
	if (claimsLocalPage(req, url, deps.port)) {
		return requireLocalPageOrigin(req, url, deps.port, (token) =>
			deps.registry.tokenIsLive(token),
		);
	}
	return requirePinnedExtensionOrigin(req, deps.paths);
}

function requireLoopbackHost(req: Request, port: number): Response | undefined {
	if (isLoopbackHost(req.headers.get("host"), port)) return undefined;
	return new Response("refused: Host header is not the loopback authority", {
		status: 400,
	});
}

function handleHealthCheck(
	req: Request,
	port: number,
	ids: { instanceId: string; daemonId: string },
): Response {
	const failsHostOrOrigin =
		!isLoopbackHost(req.headers.get("host"), port) ||
		isBrowserOrigin(req.headers.get("origin"));
	if (failsHostOrOrigin) {
		return new Response(null, { status: 204 });
	}
	return json({
		daemon: "dg-daemon",
		protocolVersion: CHAT_PROTOCOL_VERSION,
		...ids,
	});
}

export function createHttpServer(deps: HttpServerDeps): Server<SocketState> {
	const {
		port,
		paths,
		registry,
		connections,
		logger,
		noteActivity,
		store,
		credentials,
		dispatchScheduler,
	} = deps;

	const secretIntents = createPageCodes<SecretIntent>({
		ttlMs: SECRET_INTENT_TTL_MS,
	});
	let handleSocketMessage: typeof import("./frame-handlers").handleSocketMessage;
	const frameDeps = {
		registry,
		connections,
		logger,
		paths,
		noteActivity,
		store,
		credentials,
		secretIntents,
		dispatchScheduler,
		port,
		daemonId: deps.daemonId,
		overwatchOpenRequests: new Map(),
	};

	const attachLimiter = createAttachLimiter();
	const pageCodes = createPageCodes();
	const exchangeLimiter = createAttachLimiter();
	const secretLimiter = createAttachLimiter();

	const boundServer = Bun.serve<SocketState>({
		hostname: "127.0.0.1",
		port,
		reusePort: false,
		idleTimeout: 255,
		maxRequestBodySize: CHAT_MAX_ASSET_BYTES,
		development: false,
		error(err) {
			logger.error(`unhandled request error: ${describeError(err)}`);
			return new Response("internal error", {
				status: 500,
				headers: {
					"Content-Type": "text/plain; charset=utf-8",
					...NOSNIFF_HEADERS,
				},
			});
		},
		websocket: {
			idleTimeout: 120,
			sendPings: true,
			maxPayloadLength: CHAT_MAX_PAYLOAD_BYTES + WS_PAYLOAD_HEADROOM_BYTES,
			open(ws) {
				connections.add(ws);
				noteActivity();
			},
			message(ws, message) {
				handleSocketMessage(ws, message, frameDeps).catch((err: unknown) => {
					frameDeps.logger.error(
						`frame handling failed: ${describeError(err)}`,
					);
					ws.close(1011, "internal error");
				});
			},
			close(ws) {
				const cliSessions =
					ws.data.kind === "cli" ? [...ws.data.capabilities.keys()] : [];
				resolveDrainWaiters(ws);
				abortPendingWork(ws);
				connections.remove(ws);
				noteActivity();
				for (const sessionId of cliSessions) {
					let stillAttached = false;
					connections.forEachCapableOf(sessionId, (other) => {
						if (other.data.kind === "cli") stillAttached = true;
					});
					// send/progress/recv each open a socket and close it. That close
					// starts the reattach grace; it does not drop the claim.
					if (!stillAttached) registry.noteCliQuiet(sessionId);
				}
			},
			drain(ws) {
				resolveDrainWaiters(ws);
			},
		},
		fetch(req, server) {
			const url = new URL(req.url);

			const isHealth =
				url.pathname === CHAT_HEALTH_PATH ||
				url.pathname === CHAT_LEGACY_HEALTH_PATH;
			if (isHealth) {
				return handleHealthCheck(req, port, {
					instanceId: deps.instanceId,
					daemonId: deps.daemonId,
				});
			}

			const hostError = requireLoopbackHost(req, port);
			if (hostError) return hostError;

			if (url.pathname === CHAT_STATUS_PATH && req.method === "GET") {
				return json(
					renderStatus({
						...deps.statusDeps,
						instanceId: deps.instanceId,
						boundPort: port,
						registry,
					}),
				);
			}

			if (req.method === "GET") {
				const page = localPageResponse(url.pathname, port);
				if (page) return page;
			}

			if (url.pathname === CHAT_START_PATH && req.method === "POST") {
				return handleRegisterSession(req, deps);
			}

			if (url.pathname === CHAT_ATTACH_PATH && req.method === "POST") {
				return handleAttach(req, url, deps, attachLimiter);
			}

			if (url.pathname === CHAT_CODE_PATH && req.method === "POST") {
				return handleChatCodeMint(req, deps, pageCodes, attachLimiter);
			}

			if (url.pathname === CHAT_EXCHANGE_PATH && req.method === "POST") {
				return handleChatCodeExchange(req, deps, pageCodes, exchangeLimiter);
			}

			if (url.pathname === SECRET_INTAKE_PATH && req.method === "GET") {
				return handleSecretName(req, { port }, secretIntents, secretLimiter);
			}

			if (url.pathname === SECRET_INTAKE_PATH && req.method === "POST") {
				return handleSecretIntake(
					req,
					{ port, credentials },
					secretIntents,
					secretLimiter,
				);
			}

			if (url.pathname === CHAT_SESSIONS_CLEAR_PATH && req.method === "POST") {
				return handleSessionClear(req, deps);
			}

			if (url.pathname === CHAT_SESSIONS_LOCAL_PATH && req.method === "GET") {
				return handleLocalSessions(req, url, deps);
			}

			if (url.pathname === CHAT_WS_PATH || url.pathname === CHAT_CLI_PATH) {
				// Load the relay and frame validators before upgrade so even the
				// first message dispatches synchronously, in arrival order.
				return import("./frame-handlers").then((handlers) => {
					handleSocketMessage = handlers.handleSocketMessage;
					return url.pathname === CHAT_WS_PATH
						? handleWsUpgrade(req, url, server, deps)
						: handleCliUpgrade(req, server, deps);
				});
			}

			if (url.pathname === CHAT_ASSETS_PATH && req.method === "POST") {
				return handleAssetPost(req, deps);
			}

			if (
				url.pathname.startsWith(`${CHAT_ASSETS_PATH}/`) &&
				req.method === "GET"
			) {
				return handleAssetGet(req, url, deps);
			}

			if (
				url.pathname.startsWith(`${CHAT_ASSETS_PATH}/`) &&
				req.method === "DELETE"
			) {
				return handleAssetDelete(req, url, deps);
			}

			if (
				url.pathname === "/overwatch" ||
				url.pathname === "/overwatch/action"
			) {
				return handleOverwatchRoute(req, url, deps);
			}

			if (url.pathname === SERVICE_API_CREDENTIALS_PATH) {
				return handleServiceApiCredentials(
					req,
					deps.credentials,
					deps.logger,
					{ ...deps.refresh, paths, readJobs: deps.readJobs },
				);
			}

			const jobCredentials = JOB_CREDENTIALS_PATH_PATTERN.exec(url.pathname);
			if (jobCredentials) {
				const job = decodeSegment(jobCredentials[1] as string);
				if (job === undefined) return refuse("malformed job name", 400);
				return handleJobCredentials(req, job, {
					paths,
					store: credentials,
					readJobs: deps.readJobs,
					isOwner: (request) => hasOwnerCredential(request, paths),
					logger,
				});
			}

			if (
				url.pathname === CHAT_JOBS_PATH ||
				url.pathname.startsWith(`${CHAT_JOBS_PATH}/`)
			) {
				return handleJobRoute(req, url, deps);
			}

			return new Response("not found", { status: 404 });
		},
	});

	installAssetLifecycle(paths, store, logger, port);
	return boundServer;
}

async function handleOverwatchRoute(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Promise<Response> {
	const refusal =
		requireLoopbackHost(req, deps.port) ??
		requireLocalOrPinnedOrigin(req, url, deps);
	if (refusal) {
		refusal.headers.set("Cache-Control", "no-store");
		return refusal;
	}
	if (url.pathname === "/overwatch" && req.method === "GET") {
		return json(deps.store.getBoard(), {
			headers: { "Cache-Control": "no-store" },
		});
	}
	if (url.pathname !== "/overwatch/action" || req.method !== "POST") {
		return new Response("not found", {
			status: 404,
			headers: { ...NOSNIFF_HEADERS, "Cache-Control": "no-store" },
		});
	}

	let action: OverwatchAction;
	try {
		action = validateOverwatchAction(await req.json());
	} catch (err) {
		return new Response(describeError(err), {
			status: 400,
			headers: { ...NOSNIFF_HEADERS, "Cache-Control": "no-store" },
		});
	}
	const lane = deps.store
		.getBoard()
		.lanes.find((candidate) => candidate.chat === action.chat);
	if (!lane?.publisher) {
		return new Response("no such overwatch lane", {
			status: 404,
			headers: { ...NOSNIFF_HEADERS, "Cache-Control": "no-store" },
		});
	}
	deps.store.insertAgentMessage({
		senderSessionId: OVERWATCH_SESSION_ID,
		senderIdentity: "overwatch-board",
		recipientIdentity: lane.publisher,
		id: randomUUID(),
		body: JSON.stringify({
			overwatch: {
				chat: action.chat,
				action: action.action,
				note: action.note,
			},
		}),
	});
	return json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

async function handleRegisterSession(
	req: Request,
	deps: HttpServerDeps,
): Promise<Response> {
	if (req.headers.get("origin") !== null) {
		return new Response("refused: /start accepts only local CLI callers", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	const ownerRefused = requireOwnerCredential(req, deps.paths);
	if (ownerRefused) return ownerRefused;
	const capacityError = requireSessionCapacity(deps);
	if (capacityError) return capacityError;
	const contentType = (req.headers.get("content-type") ?? "")
		.split(";")[0]
		.trim();
	if (contentType !== "application/json") {
		return new Response("Content-Type must be application/json", {
			status: 415,
		});
	}

	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return new Response("invalid JSON body", { status: 400 });
	}
	if (typeof body !== "object" || body === null) {
		return new Response("body must be an object", { status: 400 });
	}
	const input = body as Record<string, unknown>;
	if (typeof input.cwd !== "string" || input.cwd.trim().length === 0) {
		return new Response("cwd is required", { status: 400 });
	}
	const role: SessionRole =
		input.role === "orchestrator" ? "orchestrator" : "agent";
	const workset =
		typeof input.workset === "string"
			? input.workset.trim() || undefined
			: undefined;
	const agentIdentity =
		typeof input.agentIdentity === "string" &&
		input.agentIdentity.trim().length > 0
			? input.agentIdentity.trim()
			: "agent";

	return createSessionResponse(deps, {
		cwd: input.cwd,
		agentIdentity,
		workset,
		role,
	}, input.waitForExtension === true);
}

const EXTENSION_LINK_WAIT_DEFAULT_MS = 5000;
const EXTENSION_LINK_WAIT_MAX_MS = 60_000;

function requireSessionCapacity(deps: HttpServerDeps): Response | undefined {
	const maxSessions = readEnvNumber(
		process.env,
		"DG_MAX_SESSIONS",
		SESSION_MAX_ACTIVE_DEFAULT,
	);
	if (deps.registry.activeCount() >= maxSessions) {
		return new Response(
			`refused: daemon already holds the maximum of ${maxSessions} active sessions`,
			{ status: 429 },
		);
	}
	return undefined;
}

async function createSessionResponse(
	deps: HttpServerDeps,
	input: CreateSessionInput,
	waitForExtension: boolean,
): Promise<Response> {
	let record: ReturnType<typeof deps.registry.create>;
	try {
		record = deps.registry.create(input);
	} catch {
		return new Response(`cwd does not resolve: ${input.cwd}`, { status: 400 });
	}
	deps.noteActivity();
	const pushed = deps.connections.pushSessionAdopt(record, {
		port: deps.port,
		daemonId: deps.daemonId,
	});
	const extensionLinked =
		pushed > 0 &&
		(!waitForExtension ||
			(await deps.connections.awaitExtensionPeer(
				record.sessionId,
				Math.min(
					Math.max(
						readEnvNumber(
							process.env,
							"DG_EXTENSION_LINK_WAIT_MS",
							EXTENSION_LINK_WAIT_DEFAULT_MS,
						),
						0,
					),
					EXTENSION_LINK_WAIT_MAX_MS,
				),
			)));

	if (deps.registry.get(record.sessionId)?.state !== "active")
		return new Response("session closed while waiting for the extension", { status: 409 });

	return json({
		port: deps.port,
		sessionId: record.sessionId,
		token: record.token,
		agentIdentity: record.agentIdentity,
		friendlyName: record.friendlyName,
		extensionLinked,
	});
}

const PAIR_HEADERS = { ...NOSNIFF_HEADERS, "Cache-Control": "no-store" };

function pairJson(body: unknown, status = 200): Response {
	return json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function handleLocalAttach(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
	limiter: AttachLimiter,
	bearer: string,
): Promise<Response> {
	const refuse = (text: string, status: number) =>
		new Response(text, { status, headers: NOSNIFF_HEADERS });
	const originError =
		req.headers.get("origin") === null
			? refuse("refused", 400)
			: requireLocalPageOrigin(req, url, deps.port, (token) =>
					deps.registry.tokenIsLive(token),
				);
	if (originError) return originError;
	if (!limiter.allow(bearer)) {
		return refuse("too many attach requests", 429);
	}
	let request: ReturnType<typeof validateAttachRequest>;
	try {
		request = validateAttachRequest(await req.json());
	} catch (err) {
		return refuse(describeError(err), 400);
	}
	const records = deps.registry.list().flatMap((summary) => {
		const record = deps.registry.get(summary.sessionId);
		return record ? [record] : [];
	});
	const decision = decideLocalAttach({
		sessionId: request.sessionId,
		callerSessionId: records.find((record) => tokensEqual(record.token, bearer))
			?.sessionId,
		registry: records.map((record) => ({
			sessionId: record.sessionId,
			role: record.role,
			presence: deps.registry.presence(record),
			state: record.state,
		})),
	});
	if (decision.action === "reject") {
		return refuse(decision.message, decision.status);
	}
	const match = records.find(
		(record) => record.sessionId === decision.sessionIds[0],
	);
	if (!match) return refuse("That session is not active.", 404);
	noteSecret(match.token);
	return json({
		sessions: [
			{
				port: deps.port,
				sessionId: match.sessionId,
				token: match.token,
				agentIdentity: match.agentIdentity,
				friendlyName: match.friendlyName,
			},
		],
	});
}

async function handleChatCodeMint(
	req: Request,
	deps: HttpServerDeps,
	codes: PageCodes,
	limiter: AttachLimiter,
): Promise<Response> {
	if (req.headers.has(OWNER_TOKEN_HEADER)) {
		return handleOwnerCodeMint(req, deps, codes, limiter);
	}
	const originError = requireExtensionOrigin(req, deps.paths);
	if (originError) return originError;
	const bearer = bearerToken(req);
	const record =
		bearer === undefined
			? undefined
			: deps.registry
					.list()
					.flatMap((summary) => {
						const found = deps.registry.get(summary.sessionId);
						return found ? [found] : [];
					})
					.find(
						(candidate) =>
							candidate.state === "active" &&
							tokensEqual(candidate.token, bearer),
					);
	if (bearer === undefined || record === undefined) {
		return new Response("refused", { status: 403, headers: NOSNIFF_HEADERS });
	}
	if (!limiter.allow(bearer)) {
		return new Response("too many requests", {
			status: 429,
			headers: NOSNIFF_HEADERS,
		});
	}
	return pairJson({ code: codes.mint(record.sessionId) });
}

const OWNER_MINT_LIMIT_KEY = "owner";

async function handleOwnerCodeMint(
	req: Request,
	deps: HttpServerDeps,
	codes: PageCodes,
	limiter: AttachLimiter,
): Promise<Response> {
	const refuse = (text: string, status: number) =>
		new Response(text, { status, headers: PAIR_HEADERS });
	if (req.headers.get("origin") !== null) {
		return refuse("refused: the owner token takes no Origin", 400);
	}
	if (!hasOwnerCredential(req, deps.paths)) return refuse("refused", 401);
	if (!limiter.allow(OWNER_MINT_LIMIT_KEY)) {
		return refuse("too many requests", 429);
	}
	let sessionId: unknown;
	try {
		sessionId = ((await req.json()) as { sessionId?: unknown }).sessionId;
	} catch {
		return refuse("invalid JSON body", 400);
	}
	if (typeof sessionId !== "string" || sessionId.length === 0) {
		return refuse("body must carry a sessionId", 400);
	}
	const record = deps.registry.get(sessionId);
	if (record === undefined || record.state !== "active") {
		return refuse("no such session", 404);
	}
	return pairJson({ code: codes.mint(record.sessionId) });
}

async function handleChatCodeExchange(
	req: Request,
	deps: HttpServerDeps,
	codes: PageCodes,
	limiter: AttachLimiter,
): Promise<Response> {
	const refuse = (text: string, status: number) =>
		new Response(text, { status, headers: PAIR_HEADERS });
	if (!isLocalPageOrigin(req.headers.get("origin"), deps.port)) {
		return refuse("refused", 400);
	}
	if (!limiter.allow("exchange")) return refuse("too many requests", 429);
	let code: unknown;
	try {
		code = ((await req.json()) as { code?: unknown }).code;
	} catch {
		return refuse("invalid JSON body", 400);
	}
	if (typeof code !== "string" || code.length === 0) {
		return refuse("refused: body must carry a code", 400);
	}
	const sessionId = codes.redeem(code);
	const record =
		sessionId === undefined ? undefined : deps.registry.get(sessionId);
	if (record === undefined || record.state !== "active") {
		return refuse("no such code", 404);
	}
	noteSecret(record.token);
	return pairJson({
		port: deps.port,
		sessionId: record.sessionId,
		token: record.token,
		agentIdentity: record.agentIdentity,
		friendlyName: record.friendlyName,
	});
}

async function handleAttach(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
	limiter: AttachLimiter,
): Promise<Response> {
	const bearer = bearerToken(req);
	if (bearer !== undefined && claimsLocalPage(req, url, deps.port)) {
		return handleLocalAttach(req, url, deps, limiter, bearer);
	}
	return new Response("refused: attach requires a local page", {
		status: 400,
		headers: NOSNIFF_HEADERS,
	});
}

function hasOwnerCredential(req: Request, paths: DgPaths): boolean {
	const presented = req.headers.get(OWNER_TOKEN_HEADER) ?? "";
	const expected = readOwnerToken(paths) ?? "";
	return (
		presented.length > 0 &&
		expected.length > 0 &&
		tokensEqual(presented, expected)
	);
}

function requireOwnerCredential(
	req: Request,
	paths: DgPaths,
): Response | undefined {
	if (hasOwnerCredential(req, paths)) return undefined;
	return new Response("refused", { status: 401, headers: NOSNIFF_HEADERS });
}

function handleLocalSessions(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Response {
	if (req.headers.get("origin") !== null) {
		return new Response("refused: /sessions/local is loopback-only", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	const refused = requireOwnerCredential(req, deps.paths);
	if (refused) return refused;
	const sessions = deps.registry.list().flatMap((summary) => {
		const record = deps.registry.get(summary.sessionId);
		if (!record || record.state !== "active" || record.token.length === 0)
			return [];
		return [
			{
				sessionId: record.sessionId,
				token: record.token,
				cwd: record.cwd,
				agentIdentity: record.agentIdentity,
				friendlyName: record.friendlyName,
			},
		];
	});
	const projected = projectLocalSessions(
		sessions,
		url.searchParams.get("session"),
	);
	if (projected.status === 404) {
		return new Response("refused", { status: 404, headers: NOSNIFF_HEADERS });
	}
	return json({ sessions: projected.sessions });
}

function handleSessionClear(req: Request, deps: HttpServerDeps): Response {
	const origin = req.headers.get("origin");
	if (origin !== null) {
		const originError = requirePinnedExtensionOrigin(req, deps.paths);
		if (originError) return originError;
	} else {
		const refused = requireOwnerCredential(req, deps.paths);
		if (refused) return refused;
	}
	const closed = deps.registry.clearDisconnected();
	deps.store.maintainArchive(
		Date.now(),
		{
			maxRows: readEnvNumber(
				process.env,
				"DG_ARCHIVE_MAX_ROWS",
				DEFAULT_ARCHIVE_MAX_ROWS,
			),
			ttlMs: readEnvNumber(
				process.env,
				"DG_ARCHIVE_TTL_MS",
				DEFAULT_ARCHIVE_TTL_MS,
			),
		},
		deps.store.walPageCount(),
		WAL_CHECKPOINT_PAGE_THRESHOLD,
	);
	return json({ closed });
}

function decodeSegment(segment: string): string | undefined {
	try {
		return decodeURIComponent(segment);
	} catch {
		return undefined;
	}
}

const SERVICE_ACTION_STATUS = { unknown: 404, invalid: 400, conflict: 409 };

async function handleJobRoute(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Promise<Response> {
	const refusal =
		requireLoopbackHost(req, deps.port) ??
		refuseForeignOrigin(req, deps.paths, () =>
			hasOwnerCredential(req, deps.paths),
		);
	if (refusal) return refusal;
	const { jobs } = deps;
	const segments = url.pathname
		.slice(CHAT_JOBS_PATH.length)
		.split("/")
		.filter((segment) => segment.length > 0)
		.map(decodeSegment);
	if (segments.includes(undefined)) {
		return new Response("malformed service path", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	const [label, verb, ...extra] = segments as string[];

	if (label === undefined && req.method === "GET") {
		return json({ instanceId: deps.instanceId, jobs: jobs.status() });
	}

	const isAction =
		label !== undefined &&
		extra.length === 0 &&
		req.method === "POST" &&
		(verb === "start" || verb === "stop");
	if (!isAction) return new Response("not found", { status: 404 });

	const result = verb === "start" ? jobs.start(label) : await jobs.stop(label);
	const failure =
		!result.ok && result.kind === "unknown"
			? `no job named "${label}"`
			: !result.ok
				? result.error
				: undefined;
	return result.ok
		? json(result.status)
		: new Response(failure, {
				status: SERVICE_ACTION_STATUS[result.kind],
				headers: NOSNIFF_HEADERS,
			});
}

function handleWsUpgrade(
	req: Request,
	url: URL,
	server: Server<SocketState>,
	deps: HttpServerDeps,
): Response {
	const origin = req.headers.get("origin");
	const localPage = isLocalPageOrigin(origin, deps.port);
	const originError = localPage
		? requireLocalPageOrigin(req, url, deps.port, (token) =>
				deps.registry.tokenIsLive(token),
			)
		: requireExtensionOrigin(req, deps.paths);
	if (originError) return originError;
	if (!localPage) pinOriginIfUnset(deps.paths, origin as string);
	const data = localPage
		? { ...createSocketState("ws", deps.logger), localPage: true }
		: {
				...createSocketState("ws", deps.logger, origin as string),
				stillPinned: () => getPinnedOrigin(deps.paths) === origin,
			};
	const upgraded = server.upgrade(req, { data });
	if (!upgraded) return new Response("upgrade failed", { status: 500 });
	return new Response(null, { status: 101 });
}

function requireSessionCredentials(
	req: Request,
	registry: SessionRegistry,
): { sessionId: string; token: string } | Response {
	const sessionId = req.headers.get(CLI_SESSION_ID_HEADER);
	const token = req.headers.get(CLI_SESSION_TOKEN_HEADER);
	if (!sessionId || !token || !registry.validate(sessionId, token)) {
		return new Response("refused: invalid or unknown session capability", {
			status: 401,
			headers: NOSNIFF_HEADERS,
		});
	}
	return { sessionId, token };
}

function handleCliUpgrade(
	req: Request,
	server: Server<SocketState>,
	deps: HttpServerDeps,
): Response {
	const origin = req.headers.get("origin");
	if (isBrowserOrigin(origin)) {
		return new Response("refused: /cli rejects a browser Origin", {
			status: 400,
		});
	}
	const data = createSocketState("cli", deps.logger);
	if (!hasCredentialGrant(req, deps.credentials)) {
		const credentials = requireSessionCredentials(req, deps.registry);
		if (credentials instanceof Response) return credentials;
		data.capabilities.set(credentials.sessionId, credentials.token);
		deps.registry.noteCliAttached(credentials.sessionId);
	}
	const upgraded = server.upgrade(req, { data });
	if (!upgraded) return new Response("upgrade failed", { status: 500 });
	return new Response(null, { status: 101 });
}

function isPlainAssetFilename(filename: string): boolean {
	try {
		assertFlatSegment(filename);
		return true;
	} catch {
		return false;
	}
}

async function handleAssetPost(
	req: Request,
	deps: HttpServerDeps,
): Promise<Response> {
	if (isBrowserOrigin(req.headers.get("origin"))) {
		return new Response("refused: /assets rejects a browser Origin", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}

	const credentials = requireSessionCredentials(req, deps.registry);
	if (credentials instanceof Response) return credentials;
	const { sessionId } = credentials;

	const rawFilename = req.headers.get(ASSET_FILENAME_HEADER);
	if (!rawFilename) {
		return new Response(`refused: ${ASSET_FILENAME_HEADER} is required`, {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	let filename: string;
	try {
		filename = decodeURIComponent(rawFilename);
	} catch {
		return new Response(
			`refused: ${ASSET_FILENAME_HEADER} is not valid percent-encoding`,
			{ status: 400, headers: NOSNIFF_HEADERS },
		);
	}
	if (!isPlainAssetFilename(filename)) {
		return new Response(
			`refused: ${ASSET_FILENAME_HEADER} must be a plain basename`,
			{ status: 400, headers: NOSNIFF_HEADERS },
		);
	}

	const bytes = await readCappedBody(req, CHAT_MAX_ASSET_BYTES);
	if (!bytes) {
		return new Response(ASSET_TOO_LARGE_MESSAGE, {
			status: 413,
			headers: NOSNIFF_HEADERS,
		});
	}

	const id = randomUUID();
	try {
		await registerAsset(
			{ paths: deps.paths, store: deps.store },
			{
				sessionId,
				id,
				filename,
				contentType: resolveAssetContentType(filename).contentType,
				bytes,
			},
		);
	} catch (err) {
		if (err instanceof AssetTooLargeError) {
			return new Response(ASSET_TOO_LARGE_MESSAGE, {
				status: 413,
				headers: NOSNIFF_HEADERS,
			});
		}
		deps.logger.error(
			`asset upload failed: ${err instanceof Error ? err.name : "unknown error"}`,
		);
		return new Response("failed to register asset", {
			status: 500,
			headers: NOSNIFF_HEADERS,
		});
	}

	deps.noteActivity();
	return json({ assetId: id });
}

type AssetErrorStatus = Exclude<AssetServeResult["status"], "ok">;

const ASSET_ERROR_RESPONSES: Record<
	AssetErrorStatus,
	{ status: number; message: string }
> = {
	unauthorized: { status: 401, message: "refused: invalid session capability" },
	"session-closed": {
		status: 404,
		message: "asset not found: session closed",
	},
	unknown: { status: 404, message: "asset not found: unknown" },
	pruned: { status: 404, message: "asset not found: pruned" },
	"missing-file": {
		status: 404,
		message: "asset not found: staged bytes are gone",
	},
	"unsafe-path": { status: 500, message: "refused: asset path is unsafe" },
	"too-large": {
		status: 500,
		message: "refused: staged asset exceeds the maximum size",
	},
	corrupt: {
		status: 500,
		message: "refused: staged asset failed integrity checks",
	},
};

function handleAssetDelete(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Response {
	const credentials = requireSessionCredentials(req, deps.registry);
	if (credentials instanceof Response) return credentials;
	let id: string;
	try {
		id = decodeURIComponent(url.pathname.slice(`${CHAT_ASSETS_PATH}/`.length));
		deleteStagedAsset(
			{ paths: deps.paths, store: deps.store },
			credentials.sessionId,
			id,
		);
	} catch {
		return new Response("refused: invalid asset id", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}
	deps.noteActivity();
	return new Response(null, { status: 204, headers: NOSNIFF_HEADERS });
}

async function handleAssetGet(
	req: Request,
	url: URL,
	deps: HttpServerDeps,
): Promise<Response> {
	const sessionId = req.headers.get(CLI_SESSION_ID_HEADER);
	const token = req.headers.get(CLI_SESSION_TOKEN_HEADER);
	if (!sessionId || !token) {
		return new Response("refused: missing session credentials", {
			status: 401,
			headers: NOSNIFF_HEADERS,
		});
	}
	let id: string;
	try {
		id = decodeURIComponent(url.pathname.slice(`${CHAT_ASSETS_PATH}/`.length));
	} catch {
		return new Response("refused: asset id is not valid percent-encoding", {
			status: 400,
			headers: NOSNIFF_HEADERS,
		});
	}

	const result = await resolveAssetForServing(
		{ paths: deps.paths, store: deps.store, registry: deps.registry },
		{ sessionId, token, id },
	);

	if (result.status === "ok") {
		const disposition = assetContentDisposition(
			{ contentType: result.contentType, inline: result.inline },
			result.filename,
		);
		const body = new Uint8Array(
			result.bytes.buffer as ArrayBuffer,
			result.bytes.byteOffset,
			result.bytes.byteLength,
		);
		return new Response(body, {
			status: 200,
			headers: {
				"Content-Type": result.contentType,
				"Content-Disposition": disposition,
				...NOSNIFF_HEADERS,
			},
		});
	}

	const { status, message } = ASSET_ERROR_RESPONSES[result.status];
	return new Response(message, { status, headers: NOSNIFF_HEADERS });
}

export function newInstanceId(): string {
	return randomUUID();
}
