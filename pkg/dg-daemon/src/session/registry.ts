import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import type { SessionPresence, SessionRole, SessionSummary } from "@dg/common";
import {
	type DgPaths,
	mintToken,
	removeSessionToken,
	tokensEqual,
} from "@dg/common/node";
import type { SessionPersistence } from "./persistence";
import { triggerAssetCleanup } from "../utils/asset-cleanup";
import { generateFriendlyName } from "./friendly-names";
import {
	DEFAULT_AGENT_GONE_MS,
	DEFAULT_CLI_REATTACH_GRACE_MS,
	isManuallyClearable,
	shouldReapSession,
	shouldReleaseClaim,
} from "./liveness";

export type SessionState = "active" | "closed";

export type SessionRecord = {
	sessionId: string;
	token: string;
	cwd: string;
	agentIdentity: string;
	friendlyName: string;
	workset?: string;
	role: SessionRole;
	state: SessionState;
	cliAttached: boolean;
	createdAt: number;
	lastActivityAt: number;
	/** Set when the last CLI socket closed while the claim is still held. */
	cliQuietSince?: number;
	cliDetachedAt?: number;
	closedAt?: number;
};

export type CreateSessionInput = {
	cwd: string;
	agentIdentity: string;
	workset?: string;
	role: SessionRole;
};

export type CloseReason = "cli" | "canvas" | "daemon-shutdown" | "expired";

export type SessionRegistrySeams = {
	now?: () => number;
	store?: SessionPersistence;
	random?: () => number;
};

/** Bounds how long a closed record lingers for `get()`/asset-serving distinctions before eviction. */
const CLOSED_RECORD_RETENTION_MS = 10 * 60 * 1000;

export class SessionRegistry extends EventEmitter {
	private readonly sessions = new Map<string, SessionRecord>();
	private readonly now: () => number;
	private readonly store: SessionPersistence | undefined;
	private readonly random: () => number;

	constructor(
		private readonly paths: DgPaths,
		seams: SessionRegistrySeams = {},
	) {
		super();
		this.now = seams.now ?? Date.now;
		this.store = seams.store;
		this.random = seams.random ?? Math.random;
		const stamped = new Set<string>();
		const loaded = (this.store?.loadSessions() ?? [])
			.filter((record) => record.state === "active")
			.map((record) => {
				if (!record.cliAttached || record.cliQuietSince !== undefined) return record;
				stamped.add(record.sessionId);
				return { ...record, cliQuietSince: this.now() };
			});
		for (const record of loaded) {
			if (record.friendlyName === undefined) continue;
			const active: SessionRecord = {
				...record,
				friendlyName: record.friendlyName,
				state: "active",
			};
			this.sessions.set(record.sessionId, active);
			if (stamped.has(record.sessionId)) this.persist(active);
		}
		for (const record of loaded) {
			if (record.friendlyName !== undefined) continue;
			const named: SessionRecord = {
				...record,
				friendlyName: this.newFriendlyName(),
				state: "active",
			};
			this.sessions.set(record.sessionId, named);
			this.persist(named);
		}
	}

	private newFriendlyName(): string {
		const taken = new Set<string>();
		for (const record of this.sessions.values())
			if (record.state === "active") taken.add(record.friendlyName);
		return generateFriendlyName(taken, this.random);
	}

	private persist(record: SessionRecord): void {
		this.store?.saveSession(record);
	}

	create(input: CreateSessionInput): SessionRecord {
		const createdAt = this.now();
		const record: SessionRecord = {
			sessionId: randomUUID(),
			token: mintToken(),
			cwd: realpathSync(input.cwd),
			agentIdentity: input.agentIdentity,
			friendlyName: this.newFriendlyName(),
			workset: input.workset,
			role: input.role,
			state: "active",
			cliAttached: false,
			createdAt,
			lastActivityAt: createdAt,
		};
		this.sessions.set(record.sessionId, record);
		this.persist(record);
		this.emit("changed", { sessionId: record.sessionId });
		return record;
	}

	get(sessionId: string): SessionRecord | undefined {
		return this.sessions.get(sessionId);
	}

	touch(sessionId: string): void {
		const record = this.sessions.get(sessionId);
		if (!record || record.state !== "active") return;
		record.lastActivityAt = this.now();
		this.persist(record);
	}

	noteCliAttached(sessionId: string): void {
		const record = this.sessions.get(sessionId);
		if (!record || record.state !== "active") return;
		if (
			record.cliAttached &&
			record.cliQuietSince === undefined &&
			record.cliDetachedAt === undefined
		) {
			return;
		}
		record.cliAttached = true;
		record.cliQuietSince = undefined;
		record.cliDetachedAt = undefined;
		record.lastActivityAt = this.now();
		this.persist(record);
		this.emit("changed", { sessionId });
	}

	/** The last CLI socket for this claim closed. The claim itself stays held. */
	noteCliQuiet(sessionId: string): void {
		const record = this.sessions.get(sessionId);
		if (!record || record.state !== "active" || !record.cliAttached) return;
		if (record.cliQuietSince !== undefined) return;
		record.cliQuietSince = this.now();
		this.persist(record);
		this.emit("changed", { sessionId });
	}

	noteCliDetached(sessionId: string): void {
		const record = this.sessions.get(sessionId);
		if (!record || record.state !== "active" || !record.cliAttached) return;
		record.cliAttached = false;
		record.cliDetachedAt = this.now();
		this.persist(record);
		this.emit("agent-gone", { sessionId });
		this.emit("changed", { sessionId });
	}

	validate(sessionId: string, token: string): boolean {
		const record = this.sessions.get(sessionId);
		return (
			record !== undefined &&
			record.state === "active" &&
			tokensEqual(record.token, token)
		);
	}

	tokenIsLive(token: string): boolean {
		let live = false;
		for (const record of this.sessions.values()) {
			if (record.state === "active" && tokensEqual(record.token, token))
				live = true;
		}
		return live;
	}

	close(sessionId: string, reason: CloseReason): boolean {
		const record = this.sessions.get(sessionId);
		if (!record || record.state === "closed") return false;
		record.state = "closed";
		record.closedAt = this.now();
		if (reason === "daemon-shutdown") {
			this.store?.saveSession({ ...record, state: "active", cliAttached: false });
		} else {
			this.store?.archiveSession(record, reason);
			removeSessionToken(this.paths, sessionId);
			triggerAssetCleanup(sessionId);
		}
		this.emit("closed", { sessionId, reason });
		this.emit("changed", { sessionId });
		return true;
	}

	closeAll(reason: CloseReason): void {
		for (const sessionId of [...this.sessions.keys()])
			this.close(sessionId, reason);
	}

	reapExpired(
		ttlMs: number,
		isExempt: (sessionId: string) => boolean,
		limits: {
			agentGoneMs?: number;
			reattachGraceMs?: number;
		} = {},
	): string[] {
		const now = this.now();
		const graceMs = limits.reattachGraceMs ?? DEFAULT_CLI_REATTACH_GRACE_MS;
		for (const record of [...this.sessions.values()]) {
			if (
				!shouldReleaseClaim(
					{
						cliAttached: record.cliAttached,
						cliQuietSince: record.cliQuietSince,
						socketOpen: isExempt(record.sessionId),
					},
					now,
					graceMs,
				)
			) {
				continue;
			}
			this.noteCliDetached(record.sessionId);
		}
		const reapLimits = {
			sessionTtlMs: ttlMs,
			agentGoneMs: limits.agentGoneMs ?? DEFAULT_AGENT_GONE_MS,
		};
		const expired: string[] = [];
		for (const record of [...this.sessions.values()]) {
			if (
				!shouldReapSession(
					{
						state: record.state,
						createdAt: record.createdAt,
						lastActivityAt: record.lastActivityAt,
						cliAttached: record.cliAttached,
						cliDetachedAt: record.cliDetachedAt,
						exempt: isExempt(record.sessionId),
					},
					now,
					reapLimits,
				)
			) {
				continue;
			}
			this.close(record.sessionId, "expired");
			expired.push(record.sessionId);
		}
		for (const record of [...this.sessions.values()]) {
			if (record.state !== "closed" || record.closedAt === undefined) continue;
			if (now - record.closedAt < CLOSED_RECORD_RETENTION_MS) continue;
			this.sessions.delete(record.sessionId);
		}
		return expired;
	}

	presence(record: SessionRecord): SessionPresence {
		if (record.cliAttached) return "cli";
		if (record.cliDetachedAt !== undefined) return "gone";
		return "idle";
	}

	list(): SessionSummary[] {
		return [...this.sessions.values()]
			.filter((record) => record.state === "active")
			.map((record) => ({
				sessionId: record.sessionId,
				agentIdentity: record.agentIdentity,
				friendlyName: record.friendlyName,
				role: record.role,
				presence: this.presence(record),
				...(record.workset !== undefined ? { workset: record.workset } : {}),
			}));
	}

	clearDisconnected(): string[] {
		const closed: string[] = [];
		for (const record of [...this.sessions.values()]) {
			if (!isManuallyClearable(record)) continue;
			this.close(record.sessionId, "expired");
			closed.push(record.sessionId);
		}
		return closed;
	}

	activeCount(): number {
		let count = 0;
		for (const record of this.sessions.values())
			if (record.state === "active") count++;
		return count;
	}
}
