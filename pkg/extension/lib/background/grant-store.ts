import { createSerialQueue } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import type { GrantNonces } from "./webmcp-grant-nonces";
import type { WebMcpSigner } from "./webmcp-signing";

export type GrantKind = "site" | "tool";
/** all covers every agent session; group covers the sessions sharing one folder and agent group key. */
export type StoredScope = "all" | "group";
/** Which sessions an Allow answer covers: only the asking one, or every agent session. */
export type AnswerScope = "session" | "all";
export type AnswerDuration = "session" | "30d";
export type GrantChoice = "allow" | "read" | "phi" | "deny";
export type GrantAnswer = { choice: GrantChoice; scope: AnswerScope; remember: AnswerDuration; reason?: string; always?: true };

export const REMEMBER_DAYS = 30;
export const REMEMBER_MS = REMEMBER_DAYS * 24 * 60 * 60 * 1000;
const MAC_V1 = "webmcp-grant:v1\n";
const MAC_V2 = "grant-store:v2\n";
const SHARED_PREFIX = "sharedGrants:";

export type GrantSubject = {
	kind: GrantKind;
	scope: StoredScope;
	groupKey?: string;
	site: string;
	tool?: string;
	phi?: boolean;
};
export type GrantRecord = GrantSubject & { approvedAt: number; expiresAt: number };
type StoredGrant = GrantRecord & { nonce: string; mac: string };
export type GrantQuery = { site: string; tool?: string; groupKey?: string };
/** find gives verified grants only; mayBePhi also counts a PHI grant that could not be verified or that is being replaced, because PHI only restricts. phiSites names the sites of those PHI grants for every group. */
export type GrantLookup = { find(query: GrantQuery): GrantRecord | undefined; mayBePhi(query: GrantQuery): boolean; phiSites: readonly string[] };

export type GrantStorage = {
	local: {
		get(keys: string): Promise<Record<string, unknown>>;
		set(items: Record<string, unknown>): Promise<void>;
	};
};

const STORED_SCOPES: ReadonlySet<unknown> = new Set(["all", "group"]);

const parseDuration = (value: unknown): AnswerDuration => (value === "30d" ? "30d" : "session");
const parseScope = (value: unknown): AnswerScope => (value === "all" ? "all" : "session");

/** An unknown choice reads as deny, so a malformed answer never grants. */
export function parseGrantAnswer(message: Record<string, unknown>): GrantAnswer {
	const { choice, scope, remember, reason, always } = message;
	const known: GrantChoice = choice === "allow" || choice === "read" || choice === "phi" ? choice : "deny";
	return {
		choice: known,
		scope: known === "read" ? "session" : parseScope(scope),
		remember: known === "read" ? "session" : parseDuration(remember),
		...(typeof reason === "string" && reason.trim() !== "" ? { reason } : {}),
		...(always === true ? { always: true as const } : {}),
	};
}

const same = (a: GrantSubject, b: GrantSubject) =>
	a.kind === b.kind && a.scope === b.scope && a.groupKey === b.groupKey && a.site === b.site && a.tool === b.tool;

const newNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export function createRejectingQueue() {
	const enqueue = createSerialQueue();
	return (task: () => Promise<void>): Promise<void> => {
		let failure: { error: unknown } | undefined;
		return enqueue(async () => {
			try {
				await task();
			} catch (error) {
				failure = { error };
			}
		}).then(() => {
			if (failure) throw failure.error;
		});
	};
}

function isStored(entry: unknown, kind: GrantKind): entry is StoredGrant {
	if (typeof entry !== "object" || entry === null) return false;
	const held = entry as Partial<StoredGrant>;
	if (
		typeof held.site !== "string" ||
		!Number.isSafeInteger(held.approvedAt) ||
		!Number.isSafeInteger(held.expiresAt) ||
		typeof held.nonce !== "string" ||
		typeof held.mac !== "string"
	)
		return false;
	if (held.kind === undefined) return kind === "tool" && held.scope === undefined && typeof held.tool === "string";
	return (
		held.kind === kind &&
		STORED_SCOPES.has(held.scope) &&
		(held.scope === "group" ? typeof held.groupKey === "string" : held.groupKey === undefined) &&
		(kind === "tool" ? typeof held.tool === "string" : held.tool === undefined) &&
		(held.phi === undefined || typeof held.phi === "boolean")
	);
}

const normalize = (entry: StoredGrant): StoredGrant =>
	entry.kind === undefined ? { ...entry, kind: "tool", scope: "all" } : entry;

/** Nonce binding: a tool grant for all sessions keeps the v1 shape, so old nonces still match. */
const bindingOf = (entry: GrantSubject) => ({
	site: entry.site,
	tool:
		entry.kind === "tool" && entry.scope === "all"
			? (entry.tool as string)
			: `${entry.kind}|${entry.scope}|${entry.groupKey ?? ""}|${entry.tool ?? ""}`,
});

/** 30-day grants in storage.local, signed so a content script cannot forge or extend one, and tied to a live nonce so it cannot replay a revoked one. */
export function createGrantStore({
	storage,
	storageKey,
	kind,
	signer,
	nonces,
	now = Date.now,
}: {
	storage: GrantStorage;
	storageKey: string;
	kind: GrantKind;
	signer: WebMcpSigner;
	nonces: GrantNonces;
	now?: () => number;
}) {
	const enqueue = createRejectingQueue();
	const encode = (text: string) => new TextEncoder().encode(text);
	const payload = (entry: StoredGrant, legacy: boolean) =>
		encode(
			legacy
				? MAC_V1 + JSON.stringify([entry.site, entry.tool, entry.approvedAt, entry.expiresAt, entry.nonce])
				: MAC_V2 +
						JSON.stringify([
							entry.kind,
							entry.scope,
							entry.groupKey ?? null,
							entry.site,
							entry.tool ?? null,
							entry.phi === true,
							entry.approvedAt,
							entry.expiresAt,
							entry.nonce,
						]),
		);

	const failed = (): "unknown" => "unknown";

	/** The stored grants whose signature is not known to be false. One without its nonce was revoked or is being replaced. */
	async function held(
		match: (entry: StoredGrant) => boolean = () => true,
	): Promise<{ entry: StoredGrant; state: "verified" | "unknown" | "revoked" }[]> {
		const at = now();
		const value = (await storage.local.get(storageKey))[storageKey];
		const raw = (Array.isArray(value) ? value : []).filter(
			(entry): entry is StoredGrant => isStored(entry, kind) && match(entry),
		);
		const checks = await Promise.all(
			raw.map(async (entry) => {
				const legacy = entry.kind === undefined;
				const full = normalize(entry);
				if (full.expiresAt - full.approvedAt !== REMEMBER_MS || full.approvedAt > at || full.expiresAt <= at) return false;
				const signed = await signer.verify(payload(entry, legacy), entry.mac).catch(failed);
				if (signed !== true) return signed;
				return nonces.has(entry.nonce, bindingOf(full)).then((live) => (live ? "verified" : "revoked"), failed);
			}),
		);
		return raw.flatMap((entry, index) => {
			const state = checks[index];
			return state ? [{ entry, state }] : [];
		});
	}

	const live = async (): Promise<StoredGrant[]> => (await held()).filter(({ state }) => state === "verified").map(({ entry }) => entry);
	const writable = async (): Promise<StoredGrant[]> => (await held()).filter(({ state }) => state !== "revoked").map(({ entry }) => entry);

	const view = ({ kind, scope, groupKey, site, tool, phi, approvedAt, expiresAt }: StoredGrant): GrantRecord => ({
		kind,
		scope,
		...(groupKey === undefined ? {} : { groupKey }),
		site,
		...(tool === undefined ? {} : { tool }),
		...(phi === true ? { phi } : {}),
		approvedAt,
		expiresAt,
	});

	/** Verifies the grants once and answers each query from that moment. A match limits which stored grants it verifies. */
	async function read(match?: (entry: StoredGrant) => boolean): Promise<GrantLookup> {
		const all = (await held(match)).map(({ entry, state }) => ({ entry: normalize(entry), verified: state === "verified" }));
		const covering = ({ site, tool, groupKey }: GrantQuery) =>
			all.filter(
				({ entry }) =>
					entry.site === site &&
					entry.tool === tool &&
					(entry.scope === "all" || (entry.scope === "group" && groupKey !== undefined && entry.groupKey === groupKey)),
			);
		return {
			find(query) {
				const grants = covering(query).flatMap(({ entry, verified }) => (verified ? [entry] : []));
				const match = grants.find((entry) => entry.scope === "group") ?? grants[0];
				if (match === undefined) return undefined;
				return view(grants.some((entry) => entry.phi === true) ? { ...match, phi: true } : match);
			},
			mayBePhi: (query) => covering(query).some(({ entry }) => entry.phi === true),
			phiSites: all.flatMap(({ entry }) => (entry.phi === true ? [entry.site] : [])),
		};
	}

	return {
		read,

		/** The live grant covering the query: the group's own first, then one for all sessions; phi holds if any covering grant has it. */
		async find(query: GrantQuery): Promise<GrantRecord | undefined> {
			return (await read((entry) => entry.site === query.site && entry.tool === query.tool)).find(query);
		},

		/** stale is asked right before the write; a true answer writes nothing. */
		add(subject: Omit<GrantSubject, "kind">, stale?: () => boolean): Promise<void> {
			return enqueue(async () => {
				if (stale?.()) return;
				const full: GrantSubject = {
					kind,
					scope: subject.scope,
					...(subject.groupKey === undefined ? {} : { groupKey: subject.groupKey }),
					site: subject.site,
					...(subject.tool === undefined ? {} : { tool: subject.tool }),
					...(subject.phi === true ? { phi: true } : {}),
				};
				const approvedAt = now();
				const nonce = newNonce();
				const record: StoredGrant = { ...full, approvedAt, expiresAt: approvedAt + REMEMBER_MS, nonce, mac: "" };
				record.mac = await signer.sign(payload(record, false));
				const held = await writable();
				const replaced: StoredGrant[] = [];
				for (const entry of held)
					if (same(normalize(entry), full) && (await nonces.has(entry.nonce, bindingOf(normalize(entry))))) replaced.push(entry);
				const takeBack = async () => {
					for (const entry of replaced) await nonces.add(entry.nonce, bindingOf(normalize(entry)));
					await nonces.remove(nonce);
				};
				try {
					await nonces.add(nonce, bindingOf(full));
					for (const entry of replaced) await nonces.remove(entry.nonce);
					if (stale?.()) return await takeBack();
					await storage.local.set({ [storageKey]: [...held.filter((entry) => !same(normalize(entry), full)), record] });
				} catch (error) {
					await takeBack();
					throw error;
				}
			});
		},

		async list(): Promise<GrantRecord[]> {
			return (await live()).map(normalize).map(view);
		},

		revoke(identity: Omit<GrantSubject, "kind" | "phi">): Promise<void> {
			return enqueue(async () => {
				const full: GrantSubject = { ...identity, kind };
				await nonces.removeGrant(bindingOf(full));
				const held = await writable();
				await storage.local.set({ [storageKey]: held.filter((entry) => !same(normalize(entry), full)) });
			});
		},

		/** Removes the grants of a tool for every scope, also one that cannot be verified now. */
		revokeEveryScope({ site, tool }: { site: string; tool: string }): Promise<void> {
			return enqueue(async () => {
				const covers = (entry: StoredGrant) => entry.site === site && entry.tool === tool;
				const held = await writable();
				await nonces.removeGrant(bindingOf({ kind, scope: "all", site, tool }));
				for (const entry of held.filter(covers)) await nonces.removeGrant(bindingOf(normalize(entry)));
				await storage.local.set({ [storageKey]: held.filter((entry) => !covers(entry)) });
			});
		},

		forgetAll(): Promise<void> {
			return enqueue(async () => {
				await nonces.clear();
				await storage.local.set({ [storageKey]: [] });
			});
		},
	};
}

export type GrantStore = ReturnType<typeof createGrantStore>;

type SharedQuery = { kind: GrantKind; site: string; tool?: string };
export type SharedGrant = { kind: GrantKind; site: string; tool?: string; phi?: boolean };

const isShared = (value: unknown): value is SharedGrant =>
	typeof value === "object" &&
	value !== null &&
	((value as SharedGrant).kind === "site" || (value as SharedGrant).kind === "tool") &&
	typeof (value as SharedGrant).site === "string";

/** Grants for every agent session that last while the granting session lives, in storage.session. */
export function createSharedGrants({ storage }: { storage: AgentTabsStorage }) {
	const enqueue = createRejectingQueue();
	const keyOf = (sessionId: string) => `${SHARED_PREFIX}${sessionId}`;

	async function heldBy(sessionId: string): Promise<SharedGrant[]> {
		const stored = (await storage.session.get(keyOf(sessionId)))[keyOf(sessionId)];
		return Array.isArray(stored) ? stored.filter(isShared) : [];
	}

	async function listAll(): Promise<Array<{ sessionId: string; grant: SharedGrant }>> {
		return Object.entries(await storage.session.get(null)).flatMap(([key, value]) =>
			key.startsWith(SHARED_PREFIX) && Array.isArray(value)
				? value.filter(isShared).map((grant) => ({ sessionId: key.slice(SHARED_PREFIX.length), grant }))
				: [],
		);
	}

	/** Reads the grants once and answers each query from that moment. */
	async function read(): Promise<(query: SharedQuery) => SharedGrant | undefined> {
		const all = await listAll();
		return (query) => {
			const matches = all.filter(({ grant }) => grant.kind === query.kind && grant.site === query.site && grant.tool === query.tool);
			const first = matches[0]?.grant;
			if (first === undefined) return undefined;
			return matches.some(({ grant }) => grant.phi === true) ? { ...first, phi: true } : first;
		};
	}

	return {
		read,

		/** stale is asked right before the write; a true answer writes nothing. */
		add(sessionId: string, grant: SharedGrant, stale?: () => boolean): Promise<void> {
			return enqueue(async () => {
				const held = await heldBy(sessionId);
				const entry: SharedGrant = {
					kind: grant.kind,
					site: grant.site,
					...(grant.tool === undefined ? {} : { tool: grant.tool }),
					...(grant.phi === true ? { phi: true } : {}),
				};
				const kept = held.filter((other) => !(other.kind === entry.kind && other.site === entry.site && other.tool === entry.tool));
				if (stale?.()) return;
				await storage.session.set({ [keyOf(sessionId)]: [...kept, entry] });
			});
		},

		async find(query: SharedQuery): Promise<SharedGrant | undefined> {
			return (await read())(query);
		},

		/** Every shared grant with the session that made it. */
		list: listAll,

		/** Removes the matching grant from every session that holds it, or from one session when given. */
		remove(query: SharedQuery, onlySessionId?: string): Promise<void> {
			return enqueue(async () => {
				for (const { sessionId } of (await listAll()).filter((entry) => onlySessionId === undefined || entry.sessionId === onlySessionId)) {
					const held = await heldBy(sessionId);
					const kept = held.filter(
						(grant) => !(grant.kind === query.kind && grant.site === query.site && grant.tool === query.tool),
					);
					if (kept.length !== held.length) await storage.session.set({ [keyOf(sessionId)]: kept });
				}
			});
		},

		/** Removes every shared grant. */
		clear(): Promise<void> {
			return enqueue(async () => {
				for (const key of Object.keys(await storage.session.get(null)))
					if (key.startsWith(SHARED_PREFIX)) await storage.session.remove(key);
			});
		},

		/** Drops the grants a session made once it ends. */
		forget(sessionId: string): Promise<void> {
			return enqueue(() => storage.session.remove(keyOf(sessionId)));
		},
	};
}

export type SharedGrants = ReturnType<typeof createSharedGrants>;
