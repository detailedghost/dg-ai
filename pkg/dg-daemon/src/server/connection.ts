import {
	createSerialQueue,
	describeError,
	type SessionAdopt,
} from "@dg/common";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import type { ServerWebSocket } from "bun";
import type { SessionRecord, SessionRegistry } from "../session/registry";
import type { Logger } from "./log";

export type SocketKind = "ws" | "cli";

export type SocketState = {
	kind: SocketKind;
	capabilities: Map<string, string>;
	invalidFrameCount: number;
	enqueue: (task: () => Promise<void>) => Promise<void>;
	drainWaiters: Array<() => void>;
	closeWaiters: Set<() => void>;
	originHeader?: string;
	extensionVersion?: string;
	pwExtVerbs?: readonly string[];
	phiSitesSent?: string;
	localPage: boolean;
	pageHidden?: boolean;
	stillPinned?: () => boolean;
};

export function createSocketState(
	kind: SocketKind,
	logger: Logger,
	originHeader?: string,
): SocketState {
	return {
		kind,
		capabilities: new Map(),
		invalidFrameCount: 0,
		enqueue: createSerialQueue((err) => {
			logger.error(`outbound send failed: ${describeError(err)}`);
		}),
		drainWaiters: [],
		closeWaiters: new Set(),
		originHeader,
		localPage: false,
	};
}

export type DaemonLink = { port: number; daemonId: string };

export type AdoptableSession = Pick<
	SessionRecord,
	"sessionId" | "token" | "agentIdentity" | "friendlyName" | "cwd"
>;

const GROUP_LABEL_LENGTH = 33;

function realCwd(cwd: string): string {
	try {
		return realpathSync(cwd);
	} catch {
		return cwd;
	}
}

/** Stable browser tab-group key for one agent name in one folder. */
export function groupKeyOf(cwd: string, agentIdentity: string): string {
	return createHash("sha256")
		.update(`${realCwd(cwd)}\0${agentIdentity}`)
		.digest("hex")
		.slice(0, 16);
}

export function groupLabelOf(cwd: string, friendlyName: string): string {
	return `${friendlyName} · ${basename(realCwd(cwd))}`.slice(
		0,
		GROUP_LABEL_LENGTH,
	);
}

export function sessionAdoptPayload(
	record: AdoptableSession,
	link: DaemonLink,
): string {
	return JSON.stringify({
		type: "session-adopt",
		bootstrap: {
			port: link.port,
			sessionId: record.sessionId,
			token: record.token,
			agentIdentity: record.agentIdentity,
			friendlyName: record.friendlyName,
			daemonId: link.daemonId,
			groupKey: groupKeyOf(record.cwd, record.agentIdentity),
			groupLabel: groupLabelOf(record.cwd, record.friendlyName),
		},
	} satisfies SessionAdopt);
}

export function adoptActiveSessions(
	ws: ServerWebSocket<SocketState>,
	registry: Pick<SessionRegistry, "list" | "get">,
	link: DaemonLink,
): void {
	for (const { sessionId } of registry.list()) {
		const record = registry.get(sessionId);
		if (record) void sendViaQueue(ws, sessionAdoptPayload(record, link));
	}
}

/** A chat socket from the extension, the only peer that can serve browser relays and overwatch opens. */
export function isExtensionPeer(ws: ServerWebSocket<SocketState>): boolean {
	return (
		ws.data.kind === "ws" &&
		!ws.data.localPage &&
		(ws.data.stillPinned?.() ?? true)
	);
}

/** Registers work to abandon when the socket goes away; returns the de-registration for the settled path. */
export function onSocketClose(
	ws: ServerWebSocket<SocketState>,
	cancel: () => void,
): () => void {
	ws.data.closeWaiters.add(cancel);
	return () => ws.data.closeWaiters.delete(cancel);
}

export function abortPendingWork(ws: ServerWebSocket<SocketState>): void {
	const waiters = [...ws.data.closeWaiters];
	ws.data.closeWaiters.clear();
	for (const cancel of waiters) cancel();
}

export function sendViaQueue(
	ws: ServerWebSocket<SocketState>,
	payload: string,
): Promise<void> {
	return ws.data.enqueue(async () => {
		const result = ws.send(payload);
		if (result === -1) {
			await new Promise<void>((resolve) => {
				ws.data.drainWaiters.push(resolve);
			});
		}
	});
}

export function resolveDrainWaiters(ws: ServerWebSocket<SocketState>): void {
	const waiters = ws.data.drainWaiters.splice(0);
	for (const resolve of waiters) resolve();
}

const INVALID_FRAME_BUDGET = 10;

export function registerInvalidFrame(state: SocketState): boolean {
	state.invalidFrameCount++;
	return state.invalidFrameCount > INVALID_FRAME_BUDGET;
}

export class ConnectionManager {
	private readonly sockets = new Set<ServerWebSocket<SocketState>>();
	private readonly noticed = new Map<string, ServerWebSocket<SocketState> | "shown">();
	private readonly peerWaiters = new Map<string, Set<() => void>>();

	add(ws: ServerWebSocket<SocketState>): void {
		this.sockets.add(ws);
	}

	remove(ws: ServerWebSocket<SocketState>): void {
		this.sockets.delete(ws);
		for (const [sessionId, holder] of this.noticed) if (holder === ws) this.noticed.delete(sessionId);
	}

	openCount(): number {
		return this.sockets.size;
	}

	extensionVersion(): string | null {
		let latest: string | null = null;
		for (const ws of this.sockets) {
			if (isExtensionPeer(ws) && ws.data.extensionVersion) {
				latest = ws.data.extensionVersion;
			}
		}
		return latest;
	}

	broadcastToPages(frame: Record<string, unknown>): void {
		const payload = JSON.stringify(frame);
		for (const ws of this.sockets) {
			if (ws.data.kind !== "ws") continue;
			if (ws.data.capabilities.size === 0) continue;
			void sendViaQueue(ws, payload);
		}
	}

	forEachExtension(fn: (ws: ServerWebSocket<SocketState>) => void): number {
		let count = 0;
		for (const ws of this.sockets) {
			if (!isExtensionPeer(ws)) continue;
			count++;
			fn(ws);
		}
		return count;
	}

	pushSessionAdopt(record: AdoptableSession, link: DaemonLink): number {
		const payload = sessionAdoptPayload(record, link);
		return this.forEachExtension((ws) => void sendViaQueue(ws, payload));
	}

	/** True when no visible chat page holds the session and no other CLI holds or showed the notice of this question. */
	claimQuestionNotice(ws: ServerWebSocket<SocketState>, sessionId: string): boolean {
		if (this.noticed.has(sessionId) || this.hasVisiblePage(sessionId)) return false;
		this.noticed.set(sessionId, ws);
		return true;
	}

	questionNoticeShown(ws: ServerWebSocket<SocketState>, sessionId: string): void {
		if (this.noticed.get(sessionId) === ws) this.noticed.set(sessionId, "shown");
	}

	/** Ends the current question, so the next one can show its own notice. */
	endQuestion(sessionId: string): void {
		this.noticed.delete(sessionId);
	}

	private hasVisiblePage(sessionId: string): boolean {
		let visible = false;
		this.forEachCapableOf(sessionId, (ws) => {
			if (ws.data.localPage && !ws.data.pageHidden) visible = true;
		});
		return visible;
	}

	hasExtensionPeer(sessionId: string): boolean {
		let found = false;
		this.forEachCapableOf(sessionId, (ws) => {
			if (isExtensionPeer(ws)) found = true;
		});
		return found;
	}

	/** Resolves true once an extension holds the session, false after timeoutMs. */
	awaitExtensionPeer(sessionId: string, timeoutMs: number): Promise<boolean> {
		if (this.hasExtensionPeer(sessionId)) return Promise.resolve(true);
		return new Promise((resolve) => {
			const waiters = this.peerWaiters.get(sessionId) ?? new Set<() => void>();
			this.peerWaiters.set(sessionId, waiters);
			const settle = (linked: boolean) => {
				clearTimeout(timer);
				waiters.delete(check);
				if (waiters.size === 0) this.peerWaiters.delete(sessionId);
				resolve(linked);
			};
			const check = () => {
				if (this.hasExtensionPeer(sessionId)) settle(true);
			};
			const timer = setTimeout(() => settle(false), timeoutMs);
			waiters.add(check);
		});
	}

	noteCapability(sessionId: string): void {
		for (const check of [...(this.peerWaiters.get(sessionId) ?? [])]) check();
	}

	forEachCapableOf(
		sessionId: string,
		fn: (ws: ServerWebSocket<SocketState>) => void,
	): void {
		for (const ws of this.sockets) {
			if (ws.data.capabilities.has(sessionId)) fn(ws);
		}
	}
}
