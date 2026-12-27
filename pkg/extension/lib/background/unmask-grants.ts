import type { AgentTabsStorage } from "./agent-tabs";
import { siteOf } from "./site-key";

/** A user-approved unmask for one site in one agent tab group, until a time. */
export type UnmaskGrant = { origin: string; groupId: number; until: number; frame?: true; trusted?: "mouse" | "keyboard" };

const PREFIX = "pwExtUnmask:";
const keyOf = (sessionId: string) => `${PREFIX}${sessionId}`;
const secretsKey = (sessionId: string) => `pwExtSecrets:${sessionId}`;

/** Most distinct secret fill values one session may hold for masking. */
export const MAX_FILLED_SECRETS = 50;

const tails = new WeakMap<object, Promise<unknown>>();

/** Unmask grants per session in storage.session; a grant ends at its time, on revoke, or when its tab group is gone. */
export function createUnmaskGrants({
	storage,
	now = Date.now,
}: {
	storage: AgentTabsStorage;
	now?: () => number;
}) {
	async function read(sessionId: string): Promise<UnmaskGrant[]> {
		const stored = (await storage.session.get(keyOf(sessionId)))[keyOf(sessionId)];
		return Array.isArray(stored) ? (stored as UnmaskGrant[]).filter((grant) => grant.until > now()) : [];
	}

	async function write(sessionId: string, grants: UnmaskGrant[]): Promise<void> {
		if (grants.length) await storage.session.set({ [keyOf(sessionId)]: grants });
		else await storage.session.remove(keyOf(sessionId));
	}

	/** One queue for each storage, so a revoke from another instance and a grant never write over each other. */
	function serial<T>(update: () => Promise<T>): Promise<T> {
		const next = (tails.get(storage) ?? Promise.resolve()).then(update);
		tails.set(storage, next.catch(() => undefined));
		return next;
	}

	async function secrets(sessionId: string): Promise<string[]> {
		const stored = (await storage.session.get(secretsKey(sessionId)))[secretsKey(sessionId)];
		return Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string") : [];
	}

	return {
		secrets,

		async active(
			sessionId: string,
			tab: { url?: string; groupId?: number },
		): Promise<UnmaskGrant | undefined> {
			if (!tab.url) return undefined;
			const origin = new URL(tab.url).origin;
			return (await read(sessionId)).find(
				(grant) => grant.origin === origin && grant.groupId === tab.groupId && !grant.frame && !grant.trusted,
			);
		},

		/** A grant for a password fill inside a frame; it never satisfies a top-page lookup. */
		async activeFrame(
			sessionId: string,
			frame: { url?: string; groupId?: number },
		): Promise<UnmaskGrant | undefined> {
			if (!frame.url) return undefined;
			const origin = new URL(frame.url).origin;
			return (await read(sessionId)).find(
				(grant) => grant.origin === origin && grant.groupId === frame.groupId && grant.frame === true && !grant.trusted,
			);
		},

		/** stale is asked right before the write; a true answer writes nothing. */
		grant(sessionId: string, grant: UnmaskGrant, stale?: () => boolean): Promise<void> {
			return serial(async () => {
				const others = (await read(sessionId)).filter(
					(held) => held.origin !== grant.origin || held.frame !== grant.frame || held.trusted !== grant.trusted,
				);
				if (stale?.()) return;
				await write(sessionId, [...others, grant]);
			});
		},

		/** Holds a secret fill value for masking before the fill runs. */
		reserve(sessionId: string, secret: string): Promise<"added" | "held" | "full"> {
			return serial(async () => {
				const held = await secrets(sessionId);
				if (held.includes(secret)) return "held";
				if (held.length >= MAX_FILLED_SECRETS) return "full";
				await storage.session.set({ [secretsKey(sessionId)]: [...held, secret] });
				return "added";
			});
		},

		/** Drops a reserved secret whose fill is known not to have changed the page. */
		release(sessionId: string, secret: string): Promise<void> {
			return serial(async () => {
				const held = await secrets(sessionId);
				const kept = held.filter((value) => value !== secret);
				if (kept.length === held.length) return;
				if (kept.length) await storage.session.set({ [secretsKey(sessionId)]: kept });
				else await storage.session.remove(secretsKey(sessionId));
			});
		},

		/** Drops every grant and remembered secret of an ended session. */
		forget(sessionId: string): Promise<void> {
			return serial(async () => {
				await storage.session.remove(keyOf(sessionId));
				await storage.session.remove(secretsKey(sessionId));
			});
		},

		/** The approval to send one kind of trusted input on one origin; a page and a frame of one origin hold separate ones. */
		async activeTrusted(
			sessionId: string,
			target: { url?: string; groupId?: number; frame: boolean; kind: "mouse" | "keyboard" },
		): Promise<UnmaskGrant | undefined> {
			if (!target.url) return undefined;
			const origin = new URL(target.url).origin;
			return (await read(sessionId)).find(
				(grant) =>
					grant.trusted === target.kind &&
					grant.origin === origin &&
					grant.groupId === target.groupId &&
					(grant.frame === true) === target.frame,
			);
		},

		/** Ends the trusted-input approvals of one tab group and leaves its unmask grants. */
		revokeTrusted(sessionId: string, groupId: number): Promise<boolean> {
			return serial(async () => {
				const held = await read(sessionId);
				const kept = held.filter((grant) => !(grant.trusted !== undefined && grant.groupId === groupId));
				await write(sessionId, kept);
				return kept.length !== held.length;
			});
		},

		/** Ends every grant of one tab group: the top page and all frames. */
		revokeGroup(sessionId: string, groupId: number): Promise<boolean> {
			return serial(async () => {
				const held = await read(sessionId);
				const kept = held.filter((grant) => grant.groupId !== groupId);
				await write(sessionId, kept);
				return kept.length !== held.length;
			});
		},

		/** Ends the grants of one site, or of every site when none is given, in each session that covers accepts. */
		dropSite(site: string | undefined, covers: (sessionId: string) => boolean = () => true): Promise<void> {
			return serial(async () => {
				for (const [key, stored] of Object.entries(await storage.session.get(null))) {
					const sessionId = key.slice(PREFIX.length);
					if (!key.startsWith(PREFIX) || !covers(sessionId)) continue;
					const held = Array.isArray(stored) ? (stored as UnmaskGrant[]) : [];
					await write(sessionId, site === undefined ? [] : held.filter((grant) => siteOf(grant.origin).key !== site));
				}
			});
		},

		revoke(sessionId: string, origin: string): Promise<boolean> {
			return serial(async () => {
				const held = await read(sessionId);
				const kept = held.filter((grant) => grant.origin !== origin);
				await write(sessionId, kept);
				return kept.length !== held.length;
			});
		},
	};
}

export type UnmaskGrants = ReturnType<typeof createUnmaskGrants>;
