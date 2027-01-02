import { randomUUID } from "node:crypto";
import {
	type AnyRelayFeature,
	authorizeFrame,
	fillSitesOf,
	parsePwExtCredentialRef,
	pwExtCredentialName,
	applyOverwatchLaneUpdate,
	CHAT_MAX_MANIFEST_BYTES,
	CHAT_MAX_MESSAGE_BODY_BYTES,
	CHAT_MAX_PAYLOAD_BYTES,
	CHAT_PROTOCOL_VERSION,
	type ChatErrorCode,
	type ChatFrame,
	type CliFrame,
	type CliNoticeClaimResult,
	type CredentialsCliRequest,
	describeError,
	isLinkFrame,
	isRecord,
	type LinkFrame,
	type OverwatchBoard,
	OVERWATCH_SESSION_ID,
	OVERWATCH_MAX_LANES,
	OVERWATCH_MAX_MERGES,
	INBOX_RELAY,
	PROTO_RELAY,
	PW_EXT_RELAY,
	validateChatFrame,
	validateCredentialsCliRequest,
	validateCommandManifest,
	validateOverwatchAction,
	validateOverwatchLaneUpdate,
	validateOverwatchMerge,
	validateIsoTimestamp,
	validateProtoIdentifier,
	validateLinkFrame,
} from "@dg/common";
import {
	type DgPaths,
	ManifestLoadError,
	resolveManifestForPublish,
} from "@dg/common/node";
import type { ServerWebSocket } from "bun";
import {
	ASSET_DIRECTORY_CONFIG_KEY,
	getAssetDirectorySetting,
	setConfiguredAssetDirectory,
	validateAssetDirectory,
} from "../assets/config";
import {
	type DispatchScheduler,
	dispatchCommand,
	resolveSubagentMention,
} from "../dispatch";
import { sessionCapacityRefusal } from "../session/limits";
import type { SessionRegistry } from "../session/registry";
import {
	CHAT_STORE_MESSAGE_EVENT,
	type ChatStore,
	type ClaimedAgentMessage,
	type ClaimedMessage,
	type PeekedMessage,
} from "../store";
import type { CredentialStore } from "../store/credentials-store";
import {
	type BrowserRelay,
	createBrowserRelay,
	type RelayHooks,
} from "./browser-relay";
import type { ConnectionManager } from "./connection";
import {
	adoptActiveSessions,
	isExtensionPeer,
	onSocketClose,
	registerInvalidFrame,
	type SocketState,
	sendViaQueue,
} from "./connection";
import {
	handleCredentialsRequest,
	sendCredentialsResult,
} from "./credentials";
import { handleInboxCli } from "./inbox";
import type { Logger } from "./log";
import { pinOriginIfUnset } from "./origin";
import type { PageCodes } from "./page-codes";
import { protoRelayHooks } from "./proto";
import { pwExtRelayHooks, readPhiSitesFrame, revokePwExt } from "./pw-ext";
import type { SecretIntent } from "./secret-intake";

export type FrameHandlerDeps = {
	registry: SessionRegistry;
	connections: ConnectionManager;
	logger: Logger;
	paths: DgPaths;
	noteActivity: () => void;
	store: ChatStore;
	credentials: CredentialStore;
	secretIntents: PageCodes<SecretIntent>;
	dispatchScheduler: DispatchScheduler;
	port: number;
	daemonId: string;
	overwatchOpenRequests: Map<string, OverwatchOpenRequest>;
};

type OverwatchOpenOutcome = { ok: true } | { ok: false; error: string };

type OverwatchOpenRequest = {
	resolve(outcome: OverwatchOpenOutcome): void;
	timer: ReturnType<typeof setTimeout>;
	remaining: Set<ServerWebSocket<SocketState>>;
};

function sendFrame(
	ws: ServerWebSocket<SocketState>,
	sessionId: string,
	frame: Record<string, unknown>,
): Promise<void> {
	return sendViaQueue(
		ws,
		JSON.stringify({
			sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			...frame,
		}),
	);
}

function sendError(
	ws: ServerWebSocket<SocketState>,
	sessionId: string,
	message: string,
	code?: ChatErrorCode,
): Promise<void> {
	return sendFrame(ws, sessionId, {
		type: "error",
		message,
		...(code ? { code } : {}),
	});
}

function broadcastPageFrame(
	deps: FrameHandlerDeps,
	sessionId: string,
	frame: Record<string, unknown>,
): Promise<void> {
	const sends: Promise<void>[] = [];
	const payload = JSON.stringify({
		sessionId,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		...frame,
	});
	deps.connections.forEachCapableOf(sessionId, (socket) => {
		if (socket.data.kind === "ws") sends.push(sendViaQueue(socket, payload));
	});
	return Promise.all(sends).then(() => undefined);
}

function sendOverwatchFrame(
	deps: FrameHandlerDeps,
	frame: Record<string, unknown>,
): {
	targets: Set<ServerWebSocket<SocketState>>;
	sent: Promise<void>;
} {
	const sends: Promise<void>[] = [];
	const targets = new Set<ServerWebSocket<SocketState>>();
	const candidate = {
		sessionId: OVERWATCH_SESSION_ID,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		...frame,
	};
	validateChatFrame(candidate);
	const payload = JSON.stringify(candidate);
	deps.connections.forEachExtension((socket) => {
		targets.add(socket);
		sends.push(sendViaQueue(socket, payload));
	});
	return { targets, sent: Promise.all(sends).then(() => undefined) };
}

async function broadcastOverwatchState(deps: FrameHandlerDeps): Promise<void> {
	await sendOverwatchFrame(deps, {
		type: "overwatch-state",
		board: deps.store.getBoard(),
	}).sent;
}

function prospectiveBoard(
	board: OverwatchBoard,
	frame: Extract<
		CliFrame,
		{
			type:
				| "cli-overwatch-set"
				| "cli-overwatch-remove"
				| "cli-overwatch-merged"
				| "cli-overwatch-launch";
		}
	>,
	publisher: string,
): OverwatchBoard {
	const now = new Date().toISOString();
	switch (frame.type) {
		case "cli-overwatch-set": {
			const lane = applyOverwatchLaneUpdate(
				board.lanes.find((item) => item.chat === frame.chat),
				frame,
				publisher,
				now,
			);
			return {
				...board,
				lanes: [lane, ...board.lanes.filter((item) => item.chat !== frame.chat)],
			};
		}
		case "cli-overwatch-remove":
			return {
				...board,
				lanes: board.lanes.filter((lane) => lane.chat !== frame.chat),
			};
		case "cli-overwatch-merged":
			return {
				...board,
				merges: [
					{ mr: frame.mr, title: frame.title, at: now },
					...board.merges.filter((merge) => merge.mr !== frame.mr),
				].slice(0, OVERWATCH_MAX_MERGES),
			};
		case "cli-overwatch-launch":
			return {
				...board,
				goLive: frame.goLive,
				...(frame.goNoGo === undefined
					? { goNoGo: undefined }
					: { goNoGo: frame.goNoGo }),
			};
	}
}

function validateProspectiveBoard(board: OverwatchBoard): void {
	validateChatFrame({
		type: "overwatch-state",
		sessionId: OVERWATCH_SESSION_ID,
		protocolVersion: CHAT_PROTOCOL_VERSION,
		board,
	});
}

function notifyOverwatchPublisher(
	deps: FrameHandlerDeps,
	mutatedBySessionId: string,
): void {
	deps.store.insertAgentMessage({
		senderSessionId: OVERWATCH_SESSION_ID,
		senderIdentity: "dg-daemon",
		recipientIdentity: "overwatch-board",
		id: randomUUID(),
		body: JSON.stringify({
			overwatch: { event: "board-changed", mutatedBySessionId },
		}),
	});
}

async function sendMutationResult(
	ws: ServerWebSocket<SocketState>,
	operation: "set" | "remove" | "merged" | "launch",
	board: OverwatchBoard,
): Promise<void> {
	await sendViaQueue(
		ws,
		JSON.stringify({
			type: "cli-overwatch-mutation-result",
			operation,
			board,
		}),
	);
}

function awaitOverwatchOpen(
	deps: FrameHandlerDeps,
	requestId: string,
	targets: Set<ServerWebSocket<SocketState>>,
): Promise<OverwatchOpenOutcome> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			deps.overwatchOpenRequests.delete(requestId);
			resolve({ ok: false, error: "extension did not complete the open request" });
		}, 4_000);
		deps.overwatchOpenRequests.set(requestId, { resolve, timer, remaining: targets });
	});
}

const TRANSPORT_ERROR_SESSION_ID = "transport-error";

const MIN_PEEKED_MESSAGE_BYTES =
	new TextEncoder().encode(
		JSON.stringify({
			seq: 1,
			id: "a",
			role: "user",
			body: "",
			createdAt: "2024-01-01T00:00:00.000Z",
		} satisfies PeekedMessage),
	).length + 1;

export const HISTORY_TAIL_ROW_LIMIT = Math.ceil(
	CHAT_MAX_PAYLOAD_BYTES / MIN_PEEKED_MESSAGE_BYTES,
);

export const CLI_RECV_MAX_TIMEOUT_MS = 300_000;

/** Safety net for a blocked cli-recv in case its wake event is ever missed — delivery normally comes from CHAT_STORE_MESSAGE_EVENT instead. */
export const CLI_RECV_BACKSTOP_POLL_MS = 5_000;

function noteInvalid(ws: ServerWebSocket<SocketState>): void {
	if (registerInvalidFrame(ws.data)) {
		ws.close(1008, "invalid frame budget exceeded");
	}
}

type ConnectHandshake = {
	type: "connect";
	sessionId: string;
	token: string;
	protocolVersion: number;
	extensionVersion?: string;
	pwExtVerbs?: string[];
};

const MAX_PW_EXT_VERBS = 64;
const MAX_PW_EXT_VERB_CHARS = 32;

type RelayResultFrame = Parameters<BrowserRelay["handleResult"]>[1];
type RelayProgressFrame = Parameters<BrowserRelay["handleProgress"]>[1];

type RelayRole = keyof AnyRelayFeature["frames"];

type RelayEntry = {
	feature: AnyRelayFeature;
	hooks?: RelayHooks;
	handleCliRequest?(input: {
		requester: ServerWebSocket<SocketState>;
		sessionId: string;
		cli: { requestId: string };
		deps: FrameHandlerDeps;
		relay: BrowserRelay;
	}): Promise<void>;
};

type RelayRoute = {
	relay: BrowserRelay;
	role: RelayRole;
	handleCliRequest: Required<RelayEntry>["handleCliRequest"];
};

type RelayRoutes = {
	byName: Map<string, BrowserRelay>;
	byFrame: Map<string, RelayRoute>;
};

const relayRoutes = new WeakMap<ConnectionManager, RelayRoutes>();

const CLI_REQUEST_ID_MAX_CHARS = 128;
const CLI_ERROR_MAX_CHARS = 2048;

export function buildRelayRoutes(
	deps: FrameHandlerDeps,
	entries: readonly RelayEntry[],
): RelayRoutes {
	const byName = new Map<string, BrowserRelay>();
	const byFrame = new Map<string, RelayRoute>();
	for (const listed of entries) {
		const { feature } = listed;
		const relay = createBrowserRelay({ deps, feature, hooks: listed.hooks });
		const handleCliRequest: RelayRoute["handleCliRequest"] =
			listed.handleCliRequest ??
			(({ requester, sessionId, cli }) =>
				relay.handleRequest(requester, sessionId, cli));
		byName.set(feature.name, relay);
		for (const role of Object.keys(feature.frames) as RelayRole[]) {
			const type = feature.frames[role];
			if (type === undefined) continue;
			if (byFrame.has(type))
				throw new Error(`relay frame type ${type} is registered twice`);
			byFrame.set(type, { relay, role, handleCliRequest });
		}
	}
	return { byName, byFrame };
}

function relaysFor(deps: FrameHandlerDeps): RelayRoutes {
	let routes = relayRoutes.get(deps.connections);
	if (!routes) {
		routes = buildRelayRoutes(deps, [
			{ feature: INBOX_RELAY, handleCliRequest: handleInboxCli },
			{ feature: PROTO_RELAY, hooks: protoRelayHooks() },
			{ feature: PW_EXT_RELAY, hooks: pwExtRelayHooks(deps) },
		]);
		relayRoutes.set(deps.connections, routes);
	}
	return routes;
}

function routeOf(
	deps: FrameHandlerDeps,
	type: unknown,
): RelayRoute | undefined {
	return typeof type === "string"
		? relaysFor(deps).byFrame.get(type)
		: undefined;
}

function invalidRequestId(frame: Record<string, unknown>): string {
	return typeof frame.requestId === "string" &&
		frame.requestId.length <= CLI_REQUEST_ID_MAX_CHARS
		? frame.requestId
		: "invalid-request";
}

function parseRelayCli(
	route: RelayRoute,
	value: Record<string, unknown>,
): CliFrame | undefined {
	const { feature } = route.relay;
	try {
		const parsed =
			route.role === "cliRequest"
				? feature.validateCliRequest(value)
				: feature.validateCliCancel?.(value);
		return parsed as CliFrame | undefined;
	} catch {
		return undefined;
	}
}

function parseCliFrame(
	value: unknown,
	deps: FrameHandlerDeps,
): CliFrame | undefined {
	if (!isRecord(value)) return undefined;
	const route = routeOf(deps, value.type);
	if (route?.role === "cliRequest" || route?.role === "cliCancel")
		return parseRelayCli(route, value);
	const hasOnlyKeys = (allowed: readonly string[]) =>
		Object.keys(value).every(
			(key) => key === "protocolVersion" || allowed.includes(key),
		);
	switch (value.type) {
		case "cli-recv":
			if (
				typeof value.block === "boolean" &&
				(value.timeoutMs === undefined ||
					(typeof value.timeoutMs === "number" &&
						Number.isFinite(value.timeoutMs) &&
						value.timeoutMs >= 0 &&
						value.timeoutMs <= CLI_RECV_MAX_TIMEOUT_MS))
			) {
				return value as CliFrame;
			}
			return undefined;
		case "cli-ack":
			return typeof value.claimId === "string" && value.claimId.length > 0
				? (value as CliFrame)
				: undefined;
		case "cli-send":
			return typeof value.body === "string" &&
				(value.to === undefined ||
					(typeof value.to === "string" && value.to.trim().length > 0))
				? (value as CliFrame)
				: undefined;
		case "cli-progress":
			return value.state === "running" || value.state === "awaiting-input"
				? (value as CliFrame)
				: undefined;
		case "cli-notice-claim":
		case "cli-notice-shown":
			return value as CliFrame;
		case "cli-manifest-publish":
			try {
				validateCommandManifest(value.commands);
				if (value.subagents !== undefined) {
					if (!Array.isArray(value.subagents)) return undefined;
					value.subagents.forEach((name, index) => {
						validateProtoIdentifier(name, `subagents[${index}]`);
					});
				}
				return value as CliFrame;
			} catch {
				return undefined;
			}
		case "cli-overwatch-set":
			try {
				if (
					!hasOnlyKeys([
						"type",
						"chat",
						"task",
						"stage",
						"mr",
						"eta",
						"next",
						"url",
						"kind",
						"clearNext",
					])
				) {
					return undefined;
				}
				validateOverwatchLaneUpdate(value, "cli-overwatch-set");
				return value as CliFrame;
			} catch {
				return undefined;
			}
		case "cli-overwatch-remove":
			try {
				if (!hasOnlyKeys(["type", "chat"])) return undefined;
				validateOverwatchAction({ chat: value.chat, action: "approve" });
				return value as CliFrame;
			} catch {
				return undefined;
			}
		case "cli-overwatch-merged":
			try {
				if (!hasOnlyKeys(["type", "mr", "title"])) return undefined;
				validateOverwatchMerge({
					mr: value.mr,
					title: value.title,
					at: new Date(0).toISOString(),
				});
				return value as CliFrame;
			} catch {
				return undefined;
			}
		case "cli-overwatch-launch":
			try {
				if (!hasOnlyKeys(["type", "goLive", "goNoGo"])) return undefined;
				validateIsoTimestamp(value.goLive, "cli-overwatch-launch.goLive");
				if (value.goNoGo !== undefined) {
					validateIsoTimestamp(value.goNoGo, "cli-overwatch-launch.goNoGo");
				}
				return value as CliFrame;
			} catch {
				return undefined;
			}
		case "cli-overwatch-open":
			return hasOnlyKeys(["type"]) ? (value as CliFrame) : undefined;
		case "cli-overwatch-snapshot":
			return hasOnlyKeys(["type"]) ? (value as CliFrame) : undefined;
		default:
			return undefined;
	}
}

function cliSessionId(ws: ServerWebSocket<SocketState>): string | undefined {
	return ws.data.kind === "cli"
		? ws.data.capabilities.keys().next().value
		: undefined;
}

function sendCliRecvResult(
	ws: ServerWebSocket<SocketState>,
	result:
		| { outcome: "delivered"; message: Record<string, unknown> }
		| { outcome: "empty" | "timeout" | "closed" },
): Promise<void> {
	return sendViaQueue(
		ws,
		JSON.stringify({ type: "cli-recv-result", ...result }),
	);
}

function claimForSession(
	deps: FrameHandlerDeps,
	sessionId: string,
): ClaimedMessage | ClaimedAgentMessage | undefined {
	const fromHuman = deps.store.claimNext(sessionId);
	if (fromHuman) return fromHuman;
	const identity = deps.registry.get(sessionId)?.agentIdentity;
	if (!identity) return undefined;
	return deps.store.claimNextAgentMessage(identity, sessionId);
}

async function handleCliRecv(
	ws: ServerWebSocket<SocketState>,
	sessionId: string,
	frame: Extract<CliFrame, { type: "cli-recv" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const first = claimForSession(deps, sessionId);
	if (first) {
		await sendCliRecvResult(ws, { outcome: "delivered", message: first });
		return;
	}
	if (!frame.block) {
		await sendCliRecvResult(ws, { outcome: "empty" });
		return;
	}

	await new Promise<void>((resolve) => {
		let settled = false;
		const timeoutMs = frame.timeoutMs ?? 30_000;
		const finish = async (
			result:
				| { outcome: "delivered"; message: Record<string, unknown> }
				| { outcome: "timeout" | "closed" },
		) => {
			if (settled) return;
			settled = true;
			clearInterval(poll);
			clearTimeout(timeout);
			deps.registry.off("closed", onClosed);
			deps.store.off(CHAT_STORE_MESSAGE_EVENT, onMessage);
			offSocketClose();
			await sendCliRecvResult(ws, result);
			resolve();
		};
		const tryClaim = () => {
			const message = claimForSession(deps, sessionId);
			if (message) void finish({ outcome: "delivered", message });
		};
		const onClosed = ({ sessionId: closedId }: { sessionId: string }) => {
			if (closedId === sessionId) void finish({ outcome: "closed" });
		};
		const onMessage = () => tryClaim();
		const offSocketClose = onSocketClose(
			ws,
			() => void finish({ outcome: "closed" }),
		);
		const poll = setInterval(tryClaim, CLI_RECV_BACKSTOP_POLL_MS);
		const timeout = setTimeout(
			() => void finish({ outcome: "timeout" }),
			timeoutMs,
		);
		deps.registry.on("closed", onClosed);
		deps.store.on(CHAT_STORE_MESSAGE_EVENT, onMessage);
		if (deps.registry.get(sessionId)?.state !== "active") {
			void finish({ outcome: "closed" });
		}
	});
}

async function handleCliFrame(
	ws: ServerWebSocket<SocketState>,
	frame: CliFrame,
	deps: FrameHandlerDeps,
): Promise<void> {
	const sessionId = cliSessionId(ws);
	if (!sessionId) {
		await sendError(ws, TRANSPORT_ERROR_SESSION_ID, "cli frame requires /cli");
		noteInvalid(ws);
		return;
	}
	deps.registry.touch(sessionId);
	const route = routeOf(deps, frame.type);
	if (route?.role === "cliRequest")
		return route.handleCliRequest({
			requester: ws,
			sessionId,
			cli: frame as { requestId: string },
			deps,
			relay: route.relay,
		});
	if (route?.role === "cliCancel")
		return route.relay.handleCancel(ws, sessionId, frame as { requestId: string });
	switch (frame.type) {
		case "cli-recv":
			return handleCliRecv(ws, sessionId, frame, deps);
		case "cli-ack": {
			if (deps.store.ack(sessionId, frame.claimId)) return;
			const identity = deps.registry.get(sessionId)?.agentIdentity;
			if (identity) deps.store.ackAgentMessage(identity, frame.claimId);
			return;
		}
		case "cli-send": {
			const bodyBytes = Buffer.byteLength(frame.body, "utf8");
			if (bodyBytes > CHAT_MAX_MESSAGE_BODY_BYTES) {
				await sendError(
					ws,
					sessionId,
					`cli-send body of ${bodyBytes} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES (${CHAT_MAX_MESSAGE_BODY_BYTES})`,
				);
				return;
			}
			if (frame.to !== undefined) {
				const sender = deps.registry.get(sessionId);
				if (!sender) {
					await sendError(
						ws,
						sessionId,
						"cli-send to an agent identity requires a live session",
					);
					return;
				}
				deps.store.insertAgentMessage({
					senderSessionId: sessionId,
					senderIdentity: sender.agentIdentity,
					recipientIdentity: frame.to.trim(),
					id: randomUUID(),
					body: frame.body,
				});
				return;
			}
			deps.store.insertMessage({
				sessionId,
				id: randomUUID(),
				role: "agent",
				body: frame.body,
			});
			deps.connections.endQuestion(sessionId);
			await broadcastPageFrame(deps, sessionId, {
				type: "agent-message",
				body: frame.body,
			});
			return;
		}
		case "cli-progress":
			deps.store.insertStatusEvent({
				sessionId,
				state: frame.state,
			});
			await broadcastPageFrame(deps, sessionId, {
				type: "progress",
				state: frame.state,
			});
			return;
		case "cli-notice-claim":
			await sendViaQueue(
				ws,
				JSON.stringify({
					type: "cli-notice-claim-result",
					notify: deps.connections.claimQuestionNotice(ws, sessionId),
				} satisfies CliNoticeClaimResult),
			);
			return;
		case "cli-notice-shown":
			deps.connections.questionNoticeShown(ws, sessionId);
			return;
		case "cli-manifest-publish": {
			const manifestBytes = Buffer.byteLength(
				JSON.stringify(frame.commands),
				"utf8",
			);
			if (manifestBytes > CHAT_MAX_MANIFEST_BYTES) {
				await sendError(
					ws,
					sessionId,
					`command manifest of ${manifestBytes} bytes exceeds CHAT_MAX_MANIFEST_BYTES (${CHAT_MAX_MANIFEST_BYTES})`,
				);
				return;
			}
			try {
				resolveManifestForPublish(frame.commands);
			} catch (err) {
				await sendError(
					ws,
					sessionId,
					err instanceof ManifestLoadError ? err.message : String(err),
				);
				return;
			}
			deps.store.saveCommandManifest({
				sessionId,
				commands: frame.commands,
				subagentNames: frame.subagents ?? [],
			});
			setTimeout(() => {
				void broadcastPageFrame(deps, sessionId, {
					type: "manifest-publish",
					commands: frame.commands,
					...(frame.subagents ? { subagents: frame.subagents } : {}),
				});
			}, 25);
			return;
		}
		case "cli-overwatch-set": {
			const publisher = deps.registry.get(sessionId)?.agentIdentity;
			if (!publisher) {
				await sendError(ws, sessionId, "overwatch publisher session is not active");
				return;
			}
			const board = deps.store.getBoard();
			if (
				!board.lanes.some((lane) => lane.chat === frame.chat) &&
				board.lanes.length >= OVERWATCH_MAX_LANES
			) {
				await sendError(
					ws,
					sessionId,
					`overwatch board already has ${OVERWATCH_MAX_LANES} lanes`,
				);
				return;
			}
			try {
				validateProspectiveBoard(
					prospectiveBoard(deps.store.getBoard(), frame, publisher),
				);
			} catch (error) {
				await sendError(ws, sessionId, describeError(error));
				return;
			}
			deps.store.upsertLane({
				chat: frame.chat,
				...(frame.task === undefined ? {} : { task: frame.task }),
				...(frame.stage === undefined ? {} : { stage: frame.stage }),
				...(frame.mr === undefined ? {} : { mr: frame.mr }),
				...(frame.eta === undefined ? {} : { eta: frame.eta }),
				...(frame.next === undefined ? {} : { next: frame.next }),
				...(frame.url === undefined ? {} : { url: frame.url }),
				...(frame.kind === undefined ? {} : { kind: frame.kind }),
				...(frame.clearNext === undefined
					? {}
					: { clearNext: frame.clearNext }),
				publisher,
			});
			await broadcastOverwatchState(deps);
			notifyOverwatchPublisher(deps, sessionId);
			await sendMutationResult(ws, "set", deps.store.getBoard());
			return;
		}
		case "cli-overwatch-remove": {
			try {
				validateProspectiveBoard(
					prospectiveBoard(deps.store.getBoard(), frame, sessionId),
				);
			} catch (error) {
				await sendError(ws, sessionId, describeError(error));
				return;
			}
			if (deps.store.removeLane(frame.chat)) {
				await broadcastOverwatchState(deps);
				notifyOverwatchPublisher(deps, sessionId);
			}
			await sendMutationResult(ws, "remove", deps.store.getBoard());
			return;
		}
		case "cli-overwatch-merged": {
			try {
				validateProspectiveBoard(
					prospectiveBoard(deps.store.getBoard(), frame, sessionId),
				);
			} catch (error) {
				await sendError(ws, sessionId, describeError(error));
				return;
			}
			deps.store.addMerge({ mr: frame.mr, title: frame.title });
			await broadcastOverwatchState(deps);
			notifyOverwatchPublisher(deps, sessionId);
			await sendMutationResult(ws, "merged", deps.store.getBoard());
			return;
		}
		case "cli-overwatch-launch": {
			try {
				validateProspectiveBoard(
					prospectiveBoard(deps.store.getBoard(), frame, sessionId),
				);
			} catch (error) {
				await sendError(ws, sessionId, describeError(error));
				return;
			}
			deps.store.setLaunch({
				goLive: frame.goLive,
				goNoGo: frame.goNoGo,
			});
			await broadcastOverwatchState(deps);
			notifyOverwatchPublisher(deps, sessionId);
			await sendMutationResult(ws, "launch", deps.store.getBoard());
			return;
		}
		case "cli-overwatch-open": {
			const requestId = randomUUID();
			const delivery = sendOverwatchFrame(deps, {
				type: "overwatch-open",
				requestId,
			});
			if (delivery.targets.size === 0) {
				await sendError(ws, sessionId, "extension not connected");
				return;
			}
			const outcome = awaitOverwatchOpen(deps, requestId, delivery.targets);
			await delivery.sent;
			const completed = await outcome;
			if (!completed.ok) {
				await sendError(ws, sessionId, completed.error);
				return;
			}
			await sendViaQueue(
				ws,
				JSON.stringify({ type: "cli-overwatch-open-result" }),
			);
			return;
		}
		case "cli-overwatch-snapshot":
			await sendViaQueue(
				ws,
				JSON.stringify({
					type: "cli-overwatch-snapshot-result",
					board: deps.store.getBoard(),
				}),
			);
			return;
	}
}

export function isConnectHandshake(value: unknown): value is ConnectHandshake {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		record.type === "connect" &&
		typeof record.sessionId === "string" &&
		typeof record.token === "string" &&
		typeof record.protocolVersion === "number" &&
		(record.extensionVersion === undefined ||
			typeof record.extensionVersion === "string") &&
		(record.pwExtVerbs === undefined ||
			(Array.isArray(record.pwExtVerbs) &&
				record.pwExtVerbs.length <= MAX_PW_EXT_VERBS &&
				record.pwExtVerbs.every(
					(verb) => typeof verb === "string" && verb.length <= MAX_PW_EXT_VERB_CHARS,
				)))
	);
}

async function handleConnectHandshake(
	ws: ServerWebSocket<SocketState>,
	handshake: ConnectHandshake,
	deps: FrameHandlerDeps,
): Promise<void> {
	if (handshake.protocolVersion !== CHAT_PROTOCOL_VERSION) {
		await sendError(
			ws,
			handshake.sessionId,
			`protocol version mismatch: daemon expects ${CHAT_PROTOCOL_VERSION}, frame declared ${handshake.protocolVersion}`,
		);
		noteInvalid(ws);
		return;
	}
	if (!deps.registry.validate(handshake.sessionId, handshake.token)) {
		await sendError(
			ws,
			handshake.sessionId,
			"connect handshake presented an invalid or closed session capability",
			"invalid-session",
		);
		noteInvalid(ws);
		return;
	}
	ws.data.capabilities.set(handshake.sessionId, handshake.token);
	if (handshake.extensionVersion) {
		ws.data.extensionVersion = handshake.extensionVersion;
	}
	if (handshake.pwExtVerbs) {
		ws.data.pwExtVerbs = handshake.pwExtVerbs;
	}
	deps.connections.noteCapability(handshake.sessionId);
	deps.noteActivity();
	await sendFrame(ws, handshake.sessionId, {
		type: "session-list",
		sessions: deps.registry.list(),
	});
	if (ws.data.kind === "ws" && ws.data.originHeader) {
		pinOriginIfUnset(deps.paths, ws.data.originHeader);
	}
	if (isExtensionPeer(ws)) await sendPhiSites(ws, handshake.sessionId, deps, true);
}

async function sendPhiSites(
	ws: ServerWebSocket<SocketState>,
	sessionId: string,
	deps: FrameHandlerDeps,
	always: boolean,
): Promise<void> {
	const list = readPhiSitesFrame(deps);
	const key = list.readable ? `=${list.sites.join("\n")}` : "!";
	if (!always && ws.data.phiSitesSent === key) return;
	ws.data.phiSitesSent = key;
	await sendFrame(ws, sessionId, { type: "phi-sites", ...list });
}

async function handleSessionCreate(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "session-create" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	if (ws.data.kind !== "cli") {
		await sendError(
			ws,
			frame.sessionId,
			"session-create: only an agent connection may create sessions",
		);
		return;
	}
	const requester = deps.registry.get(frame.sessionId);
	if (!requester) {
		await sendError(ws, frame.sessionId, "session-create: requester unknown");
		return;
	}
	const refusal = sessionCapacityRefusal(deps.registry.activeCount());
	if (refusal !== undefined) {
		await sendError(ws, frame.sessionId, `session-create: ${refusal}`);
		return;
	}
	let record: ReturnType<typeof deps.registry.create>;
	try {
		record = deps.registry.create({
			cwd: requester.cwd,
			agentIdentity: frame.agentIdentity?.trim() ?? requester.agentIdentity,
			workset: frame.workset,
			role: frame.role,
		});
	} catch {
		await sendError(
			ws,
			frame.sessionId,
			"session-create: cwd does not resolve",
		);
		return;
	}
	ws.data.capabilities.set(record.sessionId, record.token);
	deps.noteActivity();
	deps.connections.pushSessionAdopt(record, {
		port: deps.port,
		daemonId: deps.daemonId,
	});
	await sendFrame(ws, frame.sessionId, {
		type: "session-pending",
		newSession: { sessionId: record.sessionId, token: record.token },
	});
}

async function handleSessionClose(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "session-close" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const closed = deps.registry.close(
		frame.sessionId,
		ws.data.kind === "cli" ? "cli" : "canvas",
	);
	if (!closed) {
		await sendError(
			ws,
			frame.sessionId,
			"session is already closed or unknown",
		);
		return;
	}
}

async function handleHistoryRequest(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "history-request" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const overhead = new TextEncoder().encode(
		JSON.stringify({
			sessionId: frame.sessionId,
			protocolVersion: CHAT_PROTOCOL_VERSION,
			type: "history-response",
			messages: [],
		}),
	).length;
	const messages = deps.store.peekTailForHistory(
		frame.sessionId,
		overhead,
		HISTORY_TAIL_ROW_LIMIT,
	);
	await sendFrame(ws, frame.sessionId, {
		type: "history-response",
		messages,
	});
}

/** Stores a value that the extension captured, under pw/<site>/<name>; only the extension socket may send it, and the reply never holds the value. */
async function handlePwExtCredentialStore(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "pw-ext-credential-store" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const reply = (answer: { ok: true; name: string } | { ok: false; error: string }) =>
		sendFrame(ws, frame.sessionId, { type: "pw-ext-credential-stored", requestId: frame.requestId, ...answer });
	if (!isExtensionPeer(ws))
		return reply({ ok: false, error: "pw-ext-credential-store is accepted only on the extension socket" });
	if (deps.registry.get(frame.sessionId)?.state !== "active")
		return reply({ ok: false, error: "The dg session is not active; nothing was saved." });
	let name: string;
	try {
		name = pwExtCredentialName(frame.site, frame.name);
		deps.credentials.setCredential(name, frame.value, frame.meta);
	} catch {
		return reply({ ok: false, error: "Credential storage failed; check daemon health and encryption key access. Nothing was saved." });
	}
	return reply({ ok: true, name });
}

/** Reads one stored pw/ value for the extension that is about to fill it; only the extension socket gets it, and nothing logs it. */
async function handlePwExtCredentialRead(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "pw-ext-credential-read" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const reply = (answer: { ok: true; value: string } | { ok: true; checked: true } | { ok: false; error: string }) =>
		sendFrame(ws, frame.sessionId, { type: "pw-ext-credential-value", requestId: frame.requestId, ...answer });
	if (!isExtensionPeer(ws))
		return reply({ ok: false, error: "pw-ext-credential-read is accepted only on the extension socket" });
	if (deps.registry.get(frame.sessionId)?.state !== "active")
		return reply({ ok: false, error: "The dg session is not active; nothing was read." });
	let record: ReturnType<typeof deps.credentials.getCredential>;
	try {
		record = deps.credentials.getCredential(frame.name);
	} catch {
		return reply({ ok: false, error: "Credential storage failed; check daemon health and encryption key access." });
	}
	if (record === undefined) return reply({ ok: false, error: `No stored credential named ${frame.name}.` });
	const bound = parsePwExtCredentialRef(frame.name).site;
	if (frame.site !== bound && !fillSitesOf(record.meta).includes(frame.site))
		return reply({
			ok: false,
			error: `${frame.name} is for ${bound} and may not be filled into ${frame.site}. A person lists extra sites with credentials set --meta fillSites=<domains>.`,
		});
	return frame.check ? reply({ ok: true, checked: true }) : reply({ ok: true, value: record.value });
}

async function handleConfigFrame(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "config-get" | "config-set" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	if (frame.type === "config-set" && !isExtensionPeer(ws)) {
		await sendFrame(ws, frame.sessionId, {
			type: "config-result",
			key: frame.key,
			error: "config-set is accepted only on the extension socket",
		});
		return;
	}

	if (frame.key !== ASSET_DIRECTORY_CONFIG_KEY) {
		await sendFrame(ws, frame.sessionId, {
			type: "config-result",
			key: frame.key,
			error: `unknown config key "${frame.key}"`,
		});
		return;
	}

	if (frame.type === "config-get") {
		await sendFrame(ws, frame.sessionId, {
			type: "config-result",
			key: frame.key,
			value: getAssetDirectorySetting(deps.paths),
		});
		return;
	}

	if (typeof frame.value !== "string" || frame.value.length === 0) {
		await sendFrame(ws, frame.sessionId, {
			type: "config-result",
			key: frame.key,
			error: `${ASSET_DIRECTORY_CONFIG_KEY} value must be a non-empty string`,
		});
		return;
	}

	const validated = validateAssetDirectory(frame.value);
	if (!validated.ok) {
		await sendFrame(ws, frame.sessionId, {
			type: "config-result",
			key: frame.key,
			error: validated.reason,
		});
		return;
	}
	setConfiguredAssetDirectory(deps.paths, validated.value);
	await sendFrame(ws, frame.sessionId, {
		type: "config-result",
		key: frame.key,
		value: validated.value,
	});
}

async function handleUserMessage(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "user-message" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const bodyBytes = Buffer.byteLength(frame.body, "utf8");
	if (bodyBytes > CHAT_MAX_MESSAGE_BODY_BYTES) {
		await sendError(
			ws,
			frame.sessionId,
			`user-message body of ${bodyBytes} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES (${CHAT_MAX_MESSAGE_BODY_BYTES})`,
		);
		return;
	}
	const subagentNames = deps.store.getSubagentNames(frame.sessionId) ?? [];
	const subagentName = resolveSubagentMention(frame.body, subagentNames);
	deps.store.insertMessage({
		sessionId: frame.sessionId,
		id: frame.messageId,
		role: "user",
		body: frame.body,
		...(subagentName ? { subagentName } : {}),
	});
	deps.connections.endQuestion(frame.sessionId);
	await sendFrame(ws, frame.sessionId, {
		type: "ack",
		messageId: frame.messageId,
	});
}

async function handleCommandInvocation(
	ws: ServerWebSocket<SocketState>,
	frame: Extract<ChatFrame, { type: "command-invocation" }>,
	deps: FrameHandlerDeps,
): Promise<void> {
	const result = await dispatchCommand(
		frame.sessionId,
		frame.commandLabel,
		frame.params,
		{
			store: deps.store,
			registry: deps.registry,
			scheduler: deps.dispatchScheduler,
		},
	);
	await sendFrame(ws, frame.sessionId, { type: "command-result", ...result });
}

async function dispatchFrame(
	ws: ServerWebSocket<SocketState>,
	frame: ChatFrame,
	deps: FrameHandlerDeps,
): Promise<void> {
	if (frame.type === "keepalive") {
		deps.noteActivity();
		if (isExtensionPeer(ws)) await sendPhiSites(ws, frame.sessionId, deps, false);
		return;
	}
	deps.registry.touch(frame.sessionId);
	const route = routeOf(deps, frame.type);
	if (route?.role === "browserResult")
		return route.relay.handleResult(ws, frame as RelayResultFrame);
	if (route?.role === "browserProgress")
		return route.relay.handleProgress(ws, frame as RelayProgressFrame);
	switch (frame.type) {
		case "user-message":
			return handleUserMessage(ws, frame, deps);
		case "session-create":
			return handleSessionCreate(ws, frame, deps);
		case "session-close":
			return handleSessionClose(ws, frame, deps);
		case "session-disconnect":
			if (ws.data.kind !== "ws") {
				await sendError(ws, frame.sessionId, "session-disconnect is accepted only on the extension socket");
				return;
			}
			ws.data.capabilities.delete(frame.sessionId);
			await sendFrame(ws, frame.sessionId, { type: "session-disconnected" });
			return;
		case "history-request":
			return handleHistoryRequest(ws, frame, deps);
		case "config-get":
		case "config-set":
			return handleConfigFrame(ws, frame, deps);
		case "pw-ext-credential-store":
			return handlePwExtCredentialStore(ws, frame, deps);
		case "pw-ext-credential-read":
			return handlePwExtCredentialRead(ws, frame, deps);
		case "pw-ext-stop":
			if (isExtensionPeer(ws)) revokePwExt(deps, frame.sessionId);
			return;
		case "command-invocation":
			return handleCommandInvocation(ws, frame, deps);
		case "overwatch-open-result": {
			if (!isExtensionPeer(ws)) {
				await sendError(
					ws,
					frame.sessionId,
					"overwatch-open-result is accepted only on the extension socket",
				);
				return;
			}
			const pending = deps.overwatchOpenRequests.get(frame.requestId);
			if (!pending) return;
			if (!pending.remaining.delete(ws)) return;
			if (!frame.ok && pending.remaining.size > 0) return;
			clearTimeout(pending.timer);
			deps.overwatchOpenRequests.delete(frame.requestId);
			pending.resolve(
				frame.ok
					? { ok: true }
					: { ok: false, error: frame.error ?? "extension failed to open" },
			);
			return;
		}
		default:
			await sendError(
				ws,
				frame.sessionId,
				`frame type "${frame.type}" is not actionable inbound`,
			);
	}
}

/** Settles pending requests for an oversized result; true when the feature says to stop handling the frame. */
export function settleOversizedRelays(
	ws: ServerWebSocket<SocketState>,
	parsed: unknown,
	relays: Iterable<BrowserRelay>,
): boolean {
	for (const relay of relays) {
		const { rejected } = relay.feature;
		if (
			rejected &&
			relay.settleRejected(ws, parsed, rejected.oversizedReason) &&
			rejected.afterOversized === "return"
		)
			return true;
	}
	return false;
}

/** Fails every pending request of the extension for features that treat an unreadable frame as fatal. */
export function failUnreadableRelays(
	ws: ServerWebSocket<SocketState>,
	parsed: unknown,
	relays: Iterable<BrowserRelay>,
): void {
	for (const relay of relays) {
		const { flags, frames, strings } = relay.feature;
		if (
			flags.failAllOnUnreadable &&
			strings.unreadableFailAll !== undefined &&
			(parsed === undefined ||
				(isRecord(parsed) && parsed.type === frames.browserResult)) &&
			isExtensionPeer(ws)
		)
			relay.failAll(ws, strings.unreadableFailAll);
	}
}

export async function handleSocketMessage(
	ws: ServerWebSocket<SocketState>,
	raw: string | Buffer,
	deps: FrameHandlerDeps,
): Promise<void> {
	const bytes =
		typeof raw === "string" ? Buffer.byteLength(raw, "utf8") : raw.byteLength;
	if (bytes > CHAT_MAX_PAYLOAD_BYTES) {
		let parsedOversize: unknown;
		try {
			parsedOversize = JSON.parse(
				typeof raw === "string" ? raw : raw.toString("utf8"),
			);
		} catch {
			parsedOversize = undefined;
		}
		const { byName } = relaysFor(deps);
		if (settleOversizedRelays(ws, parsedOversize, byName.values())) return;
		failUnreadableRelays(ws, parsedOversize, byName.values());
		await sendError(
			ws,
			TRANSPORT_ERROR_SESSION_ID,
			`payload of ${bytes} bytes exceeds CHAT_MAX_PAYLOAD_BYTES (${CHAT_MAX_PAYLOAD_BYTES})`,
		);
		noteInvalid(ws);
		return;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
	} catch {
		noteInvalid(ws);
		return;
	}

	if (isConnectHandshake(parsed)) {
		await handleConnectHandshake(ws, parsed, deps);
		return;
	}

	if (ws.data.localPage && isRecord(parsed) && (parsed.type === "page-hidden" || parsed.type === "page-visible")) {
		ws.data.pageHidden = parsed.type === "page-hidden";
		return;
	}

	if (isLinkFrame(parsed)) {
		let link: LinkFrame;
		try {
			link = validateLinkFrame(parsed);
		} catch (err) {
			await sendError(ws, TRANSPORT_ERROR_SESSION_ID, describeError(err));
			noteInvalid(ws);
			return;
		}
		if (isExtensionPeer(ws)) {
			deps.noteActivity();
			if (link.type === "link-ready") {
				adoptActiveSessions(ws, deps.registry, {
					port: deps.port,
					daemonId: deps.daemonId,
				});
			}
		}
		return;
	}

	if (isRecord(parsed) && ws.data.kind === "cli") {
		const route = routeOf(deps, parsed.type);
		if (route?.role === "cliRequest") {
			try { route.relay.feature.validateCliRequest(parsed); }
			catch (err) {
				await route.relay.refuse({
					requester: ws,
					sessionId: cliSessionId(ws) ?? TRANSPORT_ERROR_SESSION_ID,
					requestId: invalidRequestId(parsed),
					error: describeError(err).slice(0, CLI_ERROR_MAX_CHARS),
				});
				noteInvalid(ws);
				return;
			}
		}
	}

	if (isRecord(parsed) && parsed.type === "cli-credentials-request") {
		let request: CredentialsCliRequest;
		try { request = validateCredentialsCliRequest(parsed); }
		catch (err) {
			const requestId = invalidRequestId(parsed);
			await sendCredentialsResult(ws, requestId, { ok: false, error: describeError(err).slice(0, CLI_ERROR_MAX_CHARS) });
			noteInvalid(ws);
			return;
		}
		await handleCredentialsRequest(ws, request, deps);
		return;
	}

	const cliFrame = parseCliFrame(parsed, deps);
	if (cliFrame) {
		if (ws.data.kind !== "cli") {
			await sendError(
				ws,
				TRANSPORT_ERROR_SESSION_ID,
				"cli-* frames are accepted only on /cli",
			);
			noteInvalid(ws);
			return;
		}
		await handleCliFrame(ws, cliFrame, deps);
		return;
	}

	const parsedSessionId =
		typeof parsed === "object" &&
		parsed !== null &&
		typeof (parsed as Record<string, unknown>).sessionId === "string"
			? ((parsed as Record<string, unknown>).sessionId as string)
			: "";
	const rawSessionId = parsedSessionId || TRANSPORT_ERROR_SESSION_ID;

	let frame: ChatFrame;
	try {
		frame = validateChatFrame(parsed);
	} catch (err) {
		for (const relay of relaysFor(deps).byName.values())
			if (relay.settleRejected(ws, parsed)) return;
		await sendError(ws, rawSessionId, describeError(err));
		noteInvalid(ws);
		return;
	}

	if (frame.protocolVersion !== CHAT_PROTOCOL_VERSION) {
		await sendError(
			ws,
			frame.sessionId,
			`protocol version mismatch: daemon expects ${CHAT_PROTOCOL_VERSION}, frame declared ${frame.protocolVersion}`,
		);
		noteInvalid(ws);
		return;
	}

	try {
		authorizeFrame(frame, ws.data.capabilities);
	} catch (err) {
		await sendError(ws, frame.sessionId, describeError(err));
		noteInvalid(ws);
		return;
	}

	await dispatchFrame(ws, frame, deps);
}
