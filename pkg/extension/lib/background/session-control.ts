import { createSerialQueue } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import { createRevokeMarks } from "./revoke-marks";
import { phiSiteKey } from "./site-key";
import { createUnmaskGrants } from "./unmask-grants";
import { toHex } from "./webmcp-signing";

/** Entries of storage.local whose key starts with prefix; reads only those keys when getKeys exists. */
export async function readLocalByPrefix(
	local: AgentTabsStorage["local"],
	prefix: string,
): Promise<[string, unknown][]> {
	if (!local) return [];
	const keys = (await local.getKeys?.())?.filter((key) => key.startsWith(prefix));
	if (keys?.length === 0) return [];
	return Object.entries(await local.get(keys ?? null)).filter(([key]) => key.startsWith(prefix));
}

/** Most sites one session keeps allowed; the oldest drops out first. */
export const MAX_SESSION_SITES = 100;

export const STOP_TTL_MS = 24 * 60 * 60 * 1000;

export const stopExpired = (stoppedAt: number): boolean => Date.now() - stoppedAt > STOP_TTL_MS;

const STOPPED_PREFIX = "pwExtStopped:";
const ENDED_PREFIX = "pwExtEnded:";
const endedKey = (sessionId: string) => `${ENDED_PREFIX}${sessionId}`;
const SITES_PREFIX = "pwExtSites:";
const sitesKey = (sessionId: string) => `${SITES_PREFIX}${sessionId}`;
const stoppedKey = (sessionId: string) => `${STOPPED_PREFIX}${sessionId}`;
const VALUES_PREFIX = "pwExtValues:";
const valuesKey = (sessionId: string) => `${VALUES_PREFIX}${sessionId}`;
const GROUP_SITES_PREFIX = "pwExtGroupSites:";
const groupSitesKey = (groupKey: string) => `${GROUP_SITES_PREFIX}${groupKey}`;
const SESSION_KEY_PREFIX = "pwExtSessionKey:";
const PHI_GROUP_PREFIX = "pwExtPhiGroup:";
const CAPTURE_EPOCHS = "pwExtCaptureEpochs";
const SCOPED_PREFIX = "pwExtScoped:";
const phiGroupKeyKey = (sessionId: string) => `${PHI_GROUP_PREFIX}${sessionId}`;
const scopedKey = (sessionId: string) => `${SCOPED_PREFIX}${sessionId}`;
const sessionKeyKey = (sessionId: string) => `${SESSION_KEY_PREFIX}${sessionId}`;

/** Most group keys whose site lists are kept; the oldest drops out first. */
export const MAX_GROUP_SITE_LISTS = 50;

export type ScopedGrant = {
	site: string;
	access: "read";
	expiresAt?: number;
	source: "prompt" | "passkey" | "app";
	rid?: string;
};

const SCOPED_SOURCES: ReadonlySet<unknown> = new Set(["prompt", "passkey", "app"]);

const isScoped = (held: unknown): held is ScopedGrant => {
	const entry = held as Partial<ScopedGrant> | null;
	return (
		typeof entry === "object" &&
		entry !== null &&
		typeof entry.site === "string" &&
		entry.access === "read" &&
		SCOPED_SOURCES.has(entry.source) &&
		(entry.expiresAt === undefined || typeof entry.expiresAt === "number")
	);
};

const live = (grant: ScopedGrant, now: number) => grant.expiresAt === undefined || grant.expiresAt > now;

type KeptSites = { sites: string[]; at: number };

type CaptureEpochs = { all: string; revoked: Record<string, string> };

export type EndedBy = "stop" | "last-tab";

export const ENDED_MESSAGE: Record<EndedBy, string> = {
	stop: "The person clicked Stop in the browser. This dg session no longer controls the browser; start a new dg session to drive it again.",
	"last-tab":
		"The last tab of this agent's group was closed in the browser. This dg session no longer controls the browser; start a new dg session to drive it again.",
};

const endedByOf = (held: unknown): EndedBy => ((held as { by?: unknown } | null)?.by === "last-tab" ? "last-tab" : "stop");

const stoppedAtOf = (held: unknown): number | undefined => {
	if (typeof held === "number") return held;
	const at = (held as { at?: unknown } | null | undefined)?.at;
	return typeof at === "number" ? at : undefined;
};

const phiGroupOf = (held: unknown): { groupKey: string; at: number } | undefined => {
	const { groupKey, at } = (held ?? {}) as { groupKey?: unknown; at?: unknown };
	return typeof groupKey === "string" ? { groupKey, at: typeof at === "number" ? at : 0 } : undefined;
};

const queues = new WeakMap<object, ReturnType<typeof createSerialQueue>>();
const queueOf = (storage: object | undefined) => {
	const held = (storage && queues.get(storage)) || createSerialQueue();
	if (storage) queues.set(storage, held);
	return held;
};

/** Per-session site allowlist, values grants and Stop state; the site list is also kept per group key. */
export function createSessionControl({ storage }: { storage: AgentTabsStorage }) {
	const enqueue = queueOf(storage);
	const marks = createRevokeMarks();
	const unmaskGrants = createUnmaskGrants({ storage });
	let afterRevoke: () => Promise<void> = async () => undefined;
	const subjectOf = (site: string, groupKey?: string) => (groupKey === undefined ? [site] : [site, groupKey]);
	const sessionSubjectOf = (site: string, sessionId: string) => [site, "session", sessionId];

	function exclusive<T>(task: () => Promise<T>): Promise<T> {
		let outcome: { value: T } | { error: unknown } | undefined;
		return enqueue(async () => {
			try {
				outcome = { value: await task() };
			} catch (error) {
				outcome = { error };
			}
		}).then(() => {
			if (outcome && "value" in outcome) return outcome.value;
			throw outcome && "error" in outcome ? outcome.error : new Error("session control task did not run");
		});
	}

	async function sites(sessionId: string): Promise<string[]> {
		const stored = (await storage.session.get(sitesKey(sessionId)))[sitesKey(sessionId)];
		return Array.isArray(stored) ? stored.filter((site): site is string => typeof site === "string") : [];
	}

	async function scoped(sessionId: string): Promise<ScopedGrant[]> {
		const stored = (await storage.session.get(scopedKey(sessionId)))[scopedKey(sessionId)];
		return Array.isArray(stored) ? stored.filter(isScoped) : [];
	}

	async function writeScoped(sessionId: string, held: ScopedGrant[]): Promise<void> {
		if (held.length === 0) await storage.session.remove(scopedKey(sessionId));
		else await storage.session.set({ [scopedKey(sessionId)]: held });
	}

	async function dropScoped(sessionId: string, site: string): Promise<void> {
		const held = await scoped(sessionId);
		if (held.some((entry) => entry.site === site)) await writeScoped(sessionId, held.filter((entry) => entry.site !== site));
	}

	async function valueSites(sessionId: string): Promise<string[]> {
		const stored = (await storage.session.get(valuesKey(sessionId)))[valuesKey(sessionId)];
		return Array.isArray(stored) ? stored.filter((site): site is string => typeof site === "string") : [];
	}

	async function readStopped(sessionId: string): Promise<boolean> {
		const key = stoppedKey(sessionId);
		const held = (await storage.session.get(key))[key];
		if (held === true) {
			await storage.session.set({ [key]: Date.now() });
			return true;
		}
		if (held === undefined) return restoreEnded(sessionId);
		return stoppedAtOf(held) !== undefined;
	}

	async function pruneEnded(listed: ReadonlySet<string>): Promise<void> {
		for (const [key, at] of await readLocalByPrefix(storage.local, ENDED_PREFIX))
			if (typeof at === "number" && stopExpired(at) && !listed.has(key.slice(ENDED_PREFIX.length)))
				await storage.local?.remove(key);
	}

	async function scanStopped() {
		return Object.entries(await storage.session.get(null)).flatMap(([key, held]) => {
			const stoppedAt = stoppedAtOf(held);
			return key.startsWith(STOPPED_PREFIX) && stoppedAt !== undefined
				? [{ sessionId: key.slice(STOPPED_PREFIX.length), stoppedAt, endedBy: endedByOf(held) }]
				: [];
		});
	}

	async function restoreEnded(sessionId: string): Promise<boolean> {
		const at = ((await storage.local?.get(endedKey(sessionId))) ?? {})[endedKey(sessionId)];
		if (typeof at !== "number") return false;
		if ((await storage.session.get(stoppedKey(sessionId)))[stoppedKey(sessionId)] !== undefined) return true;
		await storage.session.set({ [stoppedKey(sessionId)]: { at, by: "last-tab" } });
		return true;
	}

	/** Drops the sites at once and again after the grants are gone, all as one revoke. It rejects when the last removal failed. */
	function revoke(subject: readonly string[] | undefined, drop: () => Promise<void>, forgetGrants?: () => Promise<unknown>): Promise<void> {
		return marks.during(subject, async () => {
			const first = exclusive(drop);
			void first.catch(() => undefined);
			try {
				await forgetGrants?.();
			} finally {
				try {
					await (forgetGrants ? first.then(() => exclusive(drop), () => exclusive(drop)) : first);
				} finally {
					await afterRevoke();
				}
			}
		});
	}

	async function captureEpochs(): Promise<CaptureEpochs | undefined> {
		return (await storage.session.get(CAPTURE_EPOCHS))[CAPTURE_EPOCHS] as CaptureEpochs | undefined;
	}

	/** Starts a new capture epoch for the subject of a revoke, or for every page when none is given. */
	async function newEpoch(subject?: readonly string[]): Promise<CaptureEpochs> {
		const held = subject && (await captureEpochs());
		const next = { all: held?.all ?? crypto.randomUUID(), revoked: { ...held?.revoked, ...(subject ? { [subject.join("\n")]: crypto.randomUUID() } : {}) } };
		await storage.session.set({ [CAPTURE_EPOCHS]: next });
		return next;
	}

	async function phiGroupKey(sessionId: string): Promise<string | undefined> {
		const live = (await storage.session.get(sessionKeyKey(sessionId)))[sessionKeyKey(sessionId)];
		if (typeof live === "string") return live;
		return phiGroupOf(((await storage.local?.get(phiGroupKeyKey(sessionId))) ?? {})[phiGroupKeyKey(sessionId)])?.groupKey;
	}

	return {
		/** Reads without the queue unless the record needs a write, so a Stop never waits behind a plain read. */
		async stopped(sessionId: string): Promise<boolean> {
			const key = stoppedKey(sessionId);
			const held = (await storage.session.get(key))[key];
			if (held !== undefined && stoppedAtOf(held) !== undefined) return true;
			return exclusive(() => readStopped(sessionId));
		},

		async stoppedIds(): Promise<string[]> {
			return (await scanStopped()).filter(({ endedBy }) => endedBy === "stop").map(({ sessionId }) => sessionId);
		},

		async endedBy(sessionId: string): Promise<EndedBy> {
			const key = stoppedKey(sessionId);
			return endedByOf((await storage.session.get(key))[key]);
		},

		/** Frees Stops older than the TTL whose session the daemon no longer lists; a listed session keeps its Stop. */
		releaseGone(listed: ReadonlySet<string>): Promise<void> {
			return exclusive(async () => {
				const gone = (await scanStopped()).filter(({ sessionId, stoppedAt }) => stopExpired(stoppedAt) && !listed.has(sessionId));
				await Promise.all(gone.map(({ sessionId }) => storage.session.remove(stoppedKey(sessionId))));
				await pruneEnded(listed);
				for (const [key, held] of await readLocalByPrefix(storage.local, PHI_GROUP_PREFIX)) {
					const sessionId = key.slice(PHI_GROUP_PREFIX.length);
					if (listed.has(sessionId) || !stopExpired(phiGroupOf(held)?.at ?? 0)) continue;
					await storage.session.remove(sessionKeyKey(sessionId));
					await storage.local?.remove(key);
				}
			});
		},

		/** The folder and agent group key the session is bound to; undefined when it has none. */
		async groupKey(sessionId: string): Promise<string | undefined> {
			const held = (await storage.session.get(sessionKeyKey(sessionId)))[sessionKeyKey(sessionId)];
			return typeof held === "string" ? held : undefined;
		},

		/** The group key whose PHI flags bind the session. It outlives an extension reload and only restricts, so it gives no site or grant back. */
		phiGroupKey,

		/** Sets what runs at the end of each revoke, after the approvals are gone. */
		onRevoked(run: () => Promise<void>): void {
			afterRevoke = run;
		},

		/** Names this session and the time since the last revoke that covers the site in it. The page sees the name, so it is a hash. A page drops what it captured under another name, so a revoke holds for a page that it did not reach. */
		async captureEpoch(sessionId: string, site: string): Promise<string> {
			const { all, revoked } = (await captureEpochs()) ?? (await exclusive(async () => (await captureEpochs()) ?? newEpoch()));
			const groupKey = (await storage.session.get(sessionKeyKey(sessionId)))[sessionKeyKey(sessionId)];
			const subjects = [subjectOf(site), sessionSubjectOf(site, sessionId), ...(typeof groupKey === "string" ? [subjectOf(site, groupKey)] : [])];
			const name = JSON.stringify([all, sessionId, ...subjects.map((subject) => revoked[subject.join("\n")] ?? "")]);
			return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name)));
		},

		atRevoke: marks.atRevoke,

		/** Tells later if the person revoked a site, for all groups, for this group key or for this session, since this call. */
		revokeMark(): (site: string, sessionId: string, groupKey?: string) => boolean {
			const revoked = marks.since();
			return (site, sessionId, groupKey) => revoked(subjectOf(site), sessionSubjectOf(site, sessionId), ...(groupKey === undefined ? [] : [subjectOf(site, groupKey)]));
		},

		/** True when a live session, other than the one that ended, is bound to the group key. */
		async groupHeld(groupKey: string, ended?: string): Promise<boolean> {
			const bound = [
				...Object.entries(await storage.session.get(null)).flatMap(([key, held]) => (key.startsWith(SESSION_KEY_PREFIX) ? [[key.slice(SESSION_KEY_PREFIX.length), held]] : [])),
				...(await readLocalByPrefix(storage.local, PHI_GROUP_PREFIX)).map(([key, held]) => [key.slice(PHI_GROUP_PREFIX.length), phiGroupOf(held)?.groupKey]),
			];
			return bound.some(([sessionId, held]) => held === groupKey && sessionId !== ended);
		},

		async allowed(sessionId: string, site: string): Promise<boolean> {
			return (await sites(sessionId)).includes(site);
		},

		/** stale is asked right before the write; a true answer writes nothing. */
		allow(sessionId: string, site: string, stale?: () => boolean): Promise<void> {
			return enqueue(async () => {
				if (await readStopped(sessionId)) return;
				const held = await sites(sessionId);
				if (stale?.()) return;
				if (!held.includes(site)) await storage.session.set({ [sitesKey(sessionId)]: [...held, site].slice(-MAX_SESSION_SITES) });
				await dropScoped(sessionId, site);
			});
		},

		/** Records a read-only site grant unless the site has full access; false when the session has ended. The latest grant of a site wins. */
		grantScoped(sessionId: string, grant: ScopedGrant): Promise<boolean> {
			return exclusive(async () => {
				if (await readStopped(sessionId)) return false;
				if ((await sites(sessionId)).includes(grant.site)) return true;
				const held = (await scoped(sessionId)).filter((entry) => entry.site !== grant.site);
				await writeScoped(sessionId, [...held, grant].slice(-MAX_SESSION_SITES));
				return true;
			});
		},

		/** Reads without the queue; only an expired entry takes the queue to go away. */
		async readAllowed(sessionId: string, site: string, now: number): Promise<boolean> {
			const entry = (await scoped(sessionId)).find((held) => held.site === site);
			if (!entry) return false;
			if (live(entry, now)) return true;
			await enqueue(async () => {
				const held = await scoped(sessionId);
				const stale = held.filter((candidate) => !live(candidate, now));
				if (stale.length > 0) await writeScoped(sessionId, held.filter((candidate) => live(candidate, now)));
			});
			return false;
		},

		/** Removes the read-only grant of a site in one session, with the approvals of that site there, as one revoke. */
		revokeScoped(sessionId: string, site: string): Promise<void> {
			const subject = sessionSubjectOf(site, sessionId);
			return revoke(subject, async () => {
				await dropScoped(sessionId, site);
				const values = await valueSites(sessionId);
				if (values.includes(site)) await storage.session.set({ [valuesKey(sessionId)]: values.filter((entry) => entry !== site) });
				await newEpoch(subject);
				await unmaskGrants.dropSite(site, (held) => held === sessionId);
			});
		},

		/** Every live read-only grant of a session that has not ended. */
		async listScoped(): Promise<(ScopedGrant & { sessionId: string })[]> {
			const all = await storage.session.get(null);
			const now = Date.now();
			return Object.entries(all).flatMap(([key, held]) => {
				if (!key.startsWith(SCOPED_PREFIX) || !Array.isArray(held)) return [];
				const sessionId = key.slice(SCOPED_PREFIX.length);
				if (all[stoppedKey(sessionId)] !== undefined) return [];
				return held.filter(isScoped).filter((entry) => live(entry, now)).map((entry) => ({ sessionId, ...entry }));
			});
		},

		/** Removes one site from one session's allowlist; it rejects when the site stays. */
		removeSite(sessionId: string, site: string): Promise<void> {
			return exclusive(async () => {
				const held = await sites(sessionId);
				if (held.includes(site)) await storage.session.set({ [sitesKey(sessionId)]: held.filter((entry) => entry !== site) });
			});
		},

		async valuesAllowed(sessionId: string, site: string): Promise<boolean> {
			return (await valueSites(sessionId)).includes(site);
		},

		/** Records the person's one Allow to show network values on a site for the rest of the session, unless it is stale at the write. */
		allowValues(sessionId: string, site: string, stale?: () => boolean): Promise<void> {
			return enqueue(async () => {
				if (await readStopped(sessionId)) return;
				const held = await valueSites(sessionId);
				if (held.includes(site) || stale?.()) return;
				await storage.session.set({ [valuesKey(sessionId)]: [...held, site].slice(-MAX_SESSION_SITES) });
			});
		},

		/** Marks the session ended and drops its allowed sites and values grants. */
		stop(sessionId: string, by: EndedBy = "stop"): Promise<void> {
			return enqueue(async () => {
				if (by === "last-tab" && (await storage.session.get(stoppedKey(sessionId)))[stoppedKey(sessionId)] !== undefined) return;
				await storage.session.set({ [stoppedKey(sessionId)]: by === "stop" ? Date.now() : { at: Date.now(), by } });
				await storage.session.remove(sitesKey(sessionId));
				await storage.session.remove(valuesKey(sessionId));
				await storage.session.remove(scopedKey(sessionId));
				const groupKey = (await storage.session.get(sessionKeyKey(sessionId)))[sessionKeyKey(sessionId)];
				if (typeof groupKey === "string") await storage.local?.remove(groupSitesKey(groupKey));
				if (by === "last-tab") await storage.local?.set({ [endedKey(sessionId)]: Date.now() });
				else await storage.local?.remove(endedKey(sessionId));
			});
		},

		/** Keeps the session's allowed sites as its group key's list, minus the PHI sites, replacing the old list. */
		parkSites(sessionId: string, groupKey: string, phiSites: readonly string[] = []): Promise<void> {
			return enqueue(async () => {
				const kept: KeptSites = {
					sites: (await sites(sessionId)).filter((site) => !phiSites.includes(site) && !phiSites.includes(phiSiteKey(site))),
					at: Date.now(),
				};
				await storage.local?.set({ [groupSitesKey(groupKey)]: kept });
				const lists = Object.entries((await storage.local?.get(null)) ?? {})
					.filter(([key]) => key.startsWith(GROUP_SITES_PREFIX) && key !== groupSitesKey(groupKey))
					.map(([key, value]) => ({ key, at: (value as Partial<KeptSites>)?.at ?? 0 }))
					.sort((a, b) => b.at - a.at)
					.slice(MAX_GROUP_SITE_LISTS - 1);
				for (const stale of lists) await storage.local?.remove(stale.key);
			});
		},

		/** Removes the kept site list of one group key. */
		dropKeptSites(groupKey: string): Promise<void> {
			return enqueue(async () => {
				await storage.local?.remove(groupSitesKey(groupKey));
			});
		},

		/** Removes a site from the kept lists of one group key, or of every group key when none is given, and from the allowlists, the values approvals, the read-only grants and the unmask, iframe and real-input approvals of the live sessions under it. forgetGrants removes the kept grants of the site. */
		dropSite(site: string, groupKey?: string, forgetGrants?: () => Promise<unknown>): Promise<void> {
			const drop = async () => {
				const without = (listed: unknown) => (Array.isArray(listed) ? listed.filter((entry) => entry !== site) : []);
				const keptKeys =
					groupKey === undefined
						? Object.keys((await storage.local?.get(null)) ?? {}).filter((key) => key.startsWith(GROUP_SITES_PREFIX))
						: [groupSitesKey(groupKey)];
				for (const key of keptKeys) {
					const held = ((await storage.local?.get(key)) ?? {})[key] as Partial<KeptSites> | undefined;
					if (Array.isArray(held?.sites)) await storage.local?.set({ [key]: { ...held, sites: without(held.sites) } });
				}
				const all = await storage.session.get(null);
				const covers = (sessionId: string) => groupKey === undefined || all[sessionKeyKey(sessionId)] === groupKey;
				for (const [key, listed] of Object.entries(all)) {
					const prefix = [SITES_PREFIX, VALUES_PREFIX].find((candidate) => key.startsWith(candidate));
					if (prefix === undefined || !covers(key.slice(prefix.length))) continue;
					await storage.session.set({ [key]: without(listed) });
				}
				for (const key of Object.keys(all)) {
					if (!key.startsWith(SCOPED_PREFIX)) continue;
					const sessionId = key.slice(SCOPED_PREFIX.length);
					if (!covers(sessionId)) continue;
					await dropScoped(sessionId, site);
				}
				await newEpoch(subjectOf(site, groupKey));
				await unmaskGrants.dropSite(site, covers);
			};
			return revoke(subjectOf(site, groupKey), drop, forgetGrants);
		},

		/** Removes every kept group list and every allowlist and approval of the live sessions, so each session asks again. forgetGrants removes every kept grant. */
		dropAllSites(forgetGrants?: () => Promise<unknown>): Promise<void> {
			const drop = async () => {
				for (const key of Object.keys((await storage.local?.get(null)) ?? {}))
					if (key.startsWith(GROUP_SITES_PREFIX)) await storage.local?.remove(key);
				for (const key of Object.keys(await storage.session.get(null)))
					if (key.startsWith(SITES_PREFIX) || key.startsWith(VALUES_PREFIX) || key.startsWith(SCOPED_PREFIX)) await storage.session.remove(key);
				await newEpoch();
				await unmaskGrants.dropSite(undefined);
			};
			return revoke(undefined, drop, forgetGrants);
		},

		/** Ties the session to its group key and adds the key's kept sites to its allowlist. It rejects when the key was not kept, because the PHI flags of the group are found by it. */
		adoptSites(sessionId: string, groupKey: string): Promise<void> {
			return exclusive(async () => {
				await storage.local?.set({ [phiGroupKeyKey(sessionId)]: { groupKey, at: Date.now() } });
				await storage.session.set({ [sessionKeyKey(sessionId)]: groupKey });
				if (await readStopped(sessionId)) return;
				const stored = ((await storage.local?.get(groupSitesKey(groupKey))) ?? {})[groupSitesKey(groupKey)];
				const listed = (stored as Partial<KeptSites> | undefined)?.sites;
				const kept = Array.isArray(listed) ? listed.filter((site): site is string => typeof site === "string") : [];
				const held = await sites(sessionId);
				const merged = [...held, ...kept.filter((site) => !held.includes(site))];
				await storage.session.set({ [sitesKey(sessionId)]: merged.slice(-MAX_SESSION_SITES) });
				const covered = await scoped(sessionId);
				if (covered.some((entry) => kept.includes(entry.site))) await writeScoped(sessionId, covered.filter((entry) => !kept.includes(entry.site)));
			});
		},

		/** Drops the session's allowed sites and values grants; a Stop stays. */
		forget(sessionId: string): Promise<void> {
			return enqueue(async () => {
				await storage.session.remove(sitesKey(sessionId));
				await storage.session.remove(valuesKey(sessionId));
				await storage.session.remove(scopedKey(sessionId));
				await storage.session.remove(sessionKeyKey(sessionId));
				await storage.local?.remove(phiGroupKeyKey(sessionId));
			});
		},
	};
}

export type SessionControl = ReturnType<typeof createSessionControl>;
