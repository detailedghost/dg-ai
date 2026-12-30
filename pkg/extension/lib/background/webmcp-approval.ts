import { approvalAreaOf, type WebMcpApprovalClass, type WebMcpArea } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import type { ApprovalAnswer, Approvals } from "./approval";
import { escapeControlChars } from "./deny-reason";
import {
	createGrantStore,
	createRejectingQueue,
	REMEMBER_DAYS,
	type GrantStorage,
	type SharedGrants,
	type StoredScope,
} from "./grant-store";
import { createOpenQuestions } from "./open-questions";
import { createRevokeMarks } from "./revoke-marks";
import { grantSiteOf } from "./site-key";
import type { GrantNonces } from "./webmcp-grant-nonces";
import type { WebMcpSigner } from "./webmcp-signing";

/** One tool on one site, keyed by the registrable-domain site key that the pw --ext allowlist also uses, or by the full host behind the mcas.ms proxy. */
export type WebMcpGrant = { site: string; tool: string };
export type WebMcpSessionGrant = WebMcpGrant & { sessionId: string };
export type WebMcpRememberedGrant = WebMcpGrant & {
	scope: StoredScope;
	groupKey?: string;
	approvedAt: number;
	expiresAt: number;
};

export { REMEMBER_DAYS };
const REMEMBERED_KEY = "webmcpRemembered";
const ARGS_MAX_CHARS = 600;
const PREFIX = "webmcpGrants:";
const keyOf = (sessionId: string) => `${PREFIX}${sessionId}`;
const same = (a: WebMcpGrant, b: WebMcpGrant) => a.site === b.site && a.tool === b.tool;
const isGrant = (value: unknown): value is WebMcpGrant =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as WebMcpGrant).site === "string" &&
	typeof (value as WebMcpGrant).tool === "string";

/** Classes whose Allow may be kept for the session or remembered; read and each never store a grant. */
const GRANTABLE: ReadonlySet<WebMcpApprovalClass> = new Set(["session", "area"]);
const AREA_GRANT_PREFIX = "area:";

/** The class that decides the question, and the grant that an Allow keeps; no grant when the tool asks every time. */
export function webMcpGrantOf({ tool, origin, class: given }: { tool: string; origin: string; class: WebMcpApprovalClass }): { effective: WebMcpApprovalClass; area?: WebMcpArea; grant?: WebMcpGrant } {
	const area = given === "area" ? approvalAreaOf(tool) : undefined;
	const effective = given === "area" && area === undefined ? "each" : given;
	return {
		effective,
		...(area === undefined ? {} : { area }),
		...(GRANTABLE.has(effective) ? { grant: { site: grantSiteOf(origin).key, tool: area === undefined ? tool : `${AREA_GRANT_PREFIX}${area}` } } : {}),
	};
}

/** Session grants in storage.session; they end with the MCP session, not with pw --ext Stop. */
export function createWebMcpGrants({ storage }: { storage: AgentTabsStorage }) {
	const enqueue = createRejectingQueue();
	const asking = createOpenQuestions<WebMcpDecision>();
	const epochs = new Map<string, number>();
	const marks = createRevokeMarks();
	const subjectOf = ({ site, tool }: WebMcpGrant, sessionId?: string) => (sessionId === undefined ? [site, tool] : [site, tool, sessionId]);

	async function read(sessionId: string): Promise<WebMcpGrant[]> {
		const stored = (await storage.session.get(keyOf(sessionId)))[keyOf(sessionId)];
		return Array.isArray(stored) ? stored.filter(isGrant) : [];
	}

	return {
		/** Counts the ends of a session, so a question can tell that its session ended while it was open. */
		epoch: (sessionId: string): number => epochs.get(sessionId) ?? 0,

		atRevoke: marks.atRevoke,

		/** Tells later if the person revoked a tool on a site, for every session or the grant that this one gave, or every grant, since this call. */
		revokeMark(): (grant: WebMcpGrant, sessionId: string) => boolean {
			const revoked = marks.since();
			return (grant, sessionId) => revoked(subjectOf(grant), subjectOf(grant, sessionId));
		},

		/** Runs the removal of one tool's grants, or of every grant when none is given, as one revoke for every session. */
		revoking(grant: WebMcpGrant | undefined, forget: () => Promise<unknown>): Promise<void> {
			return marks.during(grant && subjectOf(grant), forget);
		},

		async has(sessionId: string, grant: WebMcpGrant): Promise<boolean> {
			return (await read(sessionId)).some((held) => same(held, grant));
		},

		/** stale is asked right before the write; a true answer writes nothing. */
		add(sessionId: string, grant: WebMcpGrant, stale?: () => boolean): Promise<void> {
			return enqueue(async () => {
				const held = await read(sessionId);
				if (held.some((entry) => same(entry, grant)) || stale?.()) return;
				await storage.session.set({ [keyOf(sessionId)]: [...held, { site: grant.site, tool: grant.tool }] });
			});
		},

		/** Shares one open question per session grant, so concurrent calls show one popup. */
		once(sessionId: string, grant: WebMcpGrant, stale: () => boolean, ask: () => Promise<WebMcpDecision>): Promise<WebMcpDecision> {
			return asking.share(JSON.stringify([sessionId, grant.site, grant.tool]), stale, ask);
		},

		async list(): Promise<WebMcpSessionGrant[]> {
			const stored = await storage.session.get(null);
			return Object.entries(stored).flatMap(([key, value]) =>
				key.startsWith(PREFIX) && Array.isArray(value)
					? value
							.filter(isGrant)
							.map((grant) => ({ sessionId: key.slice(PREFIX.length), site: grant.site, tool: grant.tool }))
					: [],
			);
		},

		/** Removes the grant of one session; forgetShared removes the one that it gave to every session. */
		revoke(sessionId: string, grant: WebMcpGrant, forgetShared?: () => Promise<unknown>): Promise<void> {
			return marks.during(subjectOf(grant, sessionId), async () => {
				try {
					await enqueue(async () => {
						const kept = (await read(sessionId)).filter((held) => !same(held, grant));
						if (kept.length) await storage.session.set({ [keyOf(sessionId)]: kept });
						else await storage.session.remove(keyOf(sessionId));
					});
				} finally {
					await forgetShared?.();
				}
			});
		},

		/** Drops every grant of an ended session. */
		forget(sessionId: string): Promise<void> {
			epochs.set(sessionId, (epochs.get(sessionId) ?? 0) + 1);
			return enqueue(() => storage.session.remove(keyOf(sessionId)));
		},

		forgetAll(): Promise<void> {
			return marks.during(undefined, () =>
				enqueue(async () => {
					for (const key of Object.keys(await storage.session.get(null)))
						if (key.startsWith(PREFIX)) await storage.session.remove(key);
				}),
			);
		},
	};
}

export type WebMcpGrants = ReturnType<typeof createWebMcpGrants>;

export type RememberStorage = GrantStorage;

/** Web MCP tool grants kept for 30 days in storage.local, by group key or for every agent session. */
export function createRememberedWebMcpGrants({
	storage,
	signer,
	nonces,
	now = Date.now,
}: {
	storage: RememberStorage;
	signer: WebMcpSigner;
	nonces: GrantNonces;
	now?: () => number;
}) {
	const store = createGrantStore({ storage, storageKey: REMEMBERED_KEY, kind: "tool", signer, nonces, now });

	return {
		async has(grant: WebMcpGrant, groupKey?: string): Promise<boolean> {
			return (await store.find({ site: grant.site, tool: grant.tool, ...(groupKey === undefined ? {} : { groupKey }) })) !== undefined;
		},

		add(grant: WebMcpGrant, scope: StoredScope = "all", groupKey?: string, stale?: () => boolean): Promise<void> {
			return store.add({
				scope,
				...(groupKey === undefined ? {} : { groupKey }),
				site: grant.site,
				tool: grant.tool,
			}, stale);
		},

		async list(): Promise<WebMcpRememberedGrant[]> {
			return (await store.list()).map(({ scope, groupKey, site, tool, approvedAt, expiresAt }) => ({
				scope,
				...(groupKey === undefined ? {} : { groupKey }),
				site,
				tool: tool as string,
				approvedAt,
				expiresAt,
			}));
		},

		/** Removes the tool's grant at every scope, so a revoke from the panel leaves none behind. */
		revoke: ({ site, tool }: WebMcpGrant): Promise<void> => store.revokeEveryScope({ site, tool }),

		forgetAll: store.forgetAll,
	};
}

export type RememberedWebMcpGrants = ReturnType<typeof createRememberedWebMcpGrants>;

function argsLine(args: Record<string, unknown>): string {
	const json = escapeControlChars(JSON.stringify(args) ?? "{}");
	if (json.length <= ARGS_MAX_CHARS) return `Args: ${json}`;
	return `Args: ${json.slice(0, ARGS_MAX_CHARS)} (${json.length - ARGS_MAX_CHARS} more characters not shown)`;
}

const SCOPE_LINES: Record<Exclude<WebMcpApprovalClass, "read" | "area">, string> = {
	session: "Allow lets this agent use this tool on this site until its MCP session ends.",
	each: "This tool asks every time.",
};
const AREA_SCOPE_LINES: Record<WebMcpArea, string> = {
	mail: "Allow lets this agent list and search mail on this site until its MCP session ends. Reading a message body asks separately.",
	"mail-body": "Allow lets this agent read message bodies on this site until its MCP session ends.",
	calendar:
		"Allow lets this agent list and search calendar events on this site until its MCP session ends. Reading an event body asks separately.",
	"calendar-body": "Allow lets this agent read event details and bodies on this site until its MCP session ends.",
};


/** sharedBy names the sessions whose shared grant is the reason for the Allow. */
export type WebMcpDecision = { answer: ApprovalAnswer; reason?: string; sharedBy?: string[] };

/** Asks the person at the browser before a Web MCP tool runs; a session, shared or remembered grant skips the question. */
export async function requestWebMcpApproval({
	approvals,
	grants,
	shared,
	remembered,
	sessionId,
	groupKey,
	agentIdentity,
	tool,
	args,
	origin,
	class: approvalClass,
	tabTitle,
	revoked: requestRevoked = () => false,
}: {
	approvals: Pick<Approvals, "ask">;
	grants: WebMcpGrants;
	shared: SharedGrants;
	remembered: RememberedWebMcpGrants;
	sessionId: string;
	groupKey?: string;
	agentIdentity: string;
	tool: string;
	args: Record<string, unknown>;
	origin: string;
	class: WebMcpApprovalClass;
	tabTitle?: string;
	/** True when the person took back an approval that the whole request needs, for example the one of the site. */
	revoked?: () => boolean;
}): Promise<WebMcpDecision> {
	if (approvalClass === "read") return { answer: "allow" };
	const epoch = grants.epoch(sessionId);
	const revoked = grants.revokeMark();
	const site = grantSiteOf(origin);
	const { effective, area, grant } = webMcpGrantOf({ tool, origin, class: approvalClass });
	const scope = area !== undefined ? AREA_SCOPE_LINES[area] : SCOPE_LINES[effective as keyof typeof SCOPE_LINES];
	const ask = () =>
		approvals.ask({
			title: `Allow ${tool} on ${site.name}?`,
			sessionId,
			origin,
			lines: [
				`Agent: ${agentIdentity}`,
				...(tabTitle === undefined ? [] : [`Tab: ${tabTitle}`]),
				`Tool: ${tool}`,
				argsLine(args),
				scope,
			],
			denyText: `The user denied ${tool} in the browser.`,
			...(grant ? { durations: true, groupAvailable: groupKey !== undefined } : {}),
		});
	if (!grant) {
		const { answer, reason } = await ask();
		return { answer, ...(reason === undefined ? {} : { reason }) };
	}
	const stale = () => grants.epoch(sessionId) !== epoch || revoked(grant, sessionId) || requestRevoked();
	if (await grants.has(sessionId, grant)) return { answer: "allow" };
	const sharedBy = (await shared.list()).filter(({ grant: held }) => held.kind === "tool" && same(held as WebMcpGrant, grant)).map((entry) => entry.sessionId);
	if (sharedBy.length > 0) return { answer: "allow", sharedBy };
	if (await remembered.has(grant, groupKey)) return { answer: "allow" };
	return grants.once(sessionId, grant, stale, async () => {
		if (stale()) return { answer: "closed" };
		const { answer, reason, scope: reach, remember } = await ask();
		if (answer !== "allow") return { answer, ...(reason === undefined ? {} : { reason }) };
		await grants.add(sessionId, grant, stale);
		if (stale()) return { answer: "closed" };
		if (reach === "all" && remember) await remembered.add(grant, "all", undefined, stale).catch(() => undefined);
		else if (reach === "all") await shared.add(sessionId, { kind: "tool", ...grant }, stale).catch(() => undefined);
		else if (remember && groupKey !== undefined) await remembered.add(grant, "group", groupKey, stale).catch(() => undefined);
		return { answer };
	});
}
