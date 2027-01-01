import { DG_SITE_BUSY, phiHostListed } from "@dg/common";
import type { BrowserContext } from "playwright-core";
import type { SisterBlock } from "../../utils/phi-block";
import type { PhiList } from "../../utils/phi-config";
import type { SharedLogins } from "./cookies";
import { normalizeUrl } from "./url";
import { type AskInput, type Asked, NO_EXTENSION, undecided } from "./phi-ask";
import { phiOrigin } from "./phi";

export const ALIVE_MS = 5_000;

class AllowSet extends Set<string> {
	removed = 0;
	override delete(entry: string): boolean {
		const had = super.delete(entry);
		if (had) this.removed += 1;
		return had;
	}
}

export const CHANGED_ERROR = "The browser changed while the question was open. Next: run the command again.";
export const ENDED_ERROR = "The person ended the access while this command ran, so its reply is dropped. Next: run the command again.";
export const STOPPED_ERROR = "The person ended the access while the question was open. Next: run the command again.";

export const GONE_ERROR = "The command that asked is gone, so its approval was not used. Next: run the command again.";
export const LATE_LOGIN_ERROR = "Another agent got a login for this site in this browser while this command waited. Next: run the command again.";

export const LIST_CHANGED_ERROR = "The site list changed while the question was open. Next: run the command again.";

export const DENIED_ERROR = (site: string, reason: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. The person was asked and did not allow it (${reason}). Next: open a page that is not on the list, or use pw --ext.`;

export const BUSY_ERROR = (site: string): string => `${site} is on the PHI site list, so dg's own browser does not open it. ${DG_SITE_BUSY}`;

export const NO_EXTENSION_ERROR = (site: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. Nobody was asked: ${NO_EXTENSION}. Next: open a page that is not on the list, or use pw --ext.`;

export const NO_ASK_ERROR = (site: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. This browser cannot ask the person here. Next: open a page that is not on the list, or use pw --ext.`;

const REASON = (reason: string): string => (reason === DG_SITE_BUSY ? reason : reason === NO_EXTENSION ? `Nobody was asked: ${NO_EXTENSION}.` : `The person was asked and did not allow it (${reason}).`);

/** The refusal for a host that can share a login with an allowed entry. */
export const SISTER_ERROR = (site: string, entry: string, reason: string): string =>
	`${site} can share a login with ${entry}, which the person allowed in this browser, so it stays closed here until that access ends. ${REASON(reason)}`;

/** The refusal for a host whose shared login is in use for another agent session. */
export const OTHER_OWNER_ERROR = (site: string, entry: string, reason: string): string =>
	`${site} uses a login that it shares with ${entry}, and the person said Yes to another agent in this browser, not to this one. ${REASON(reason)}`;

/** The entries that cover an address, so the person decides each one. */
export const coveringEntries = (address: string, entries: readonly string[]): string[] =>
	entries.filter((entry) => phiOrigin(address, [entry]) !== undefined);

const endLeft = (allowed: Set<string>, whole: readonly string[]): void => {
	for (const entry of allowed) if (!whole.includes(entry)) allowed.delete(entry);
};

/** The list without the allowed entries; `all` stays whole, and an entry that left the list loses its allowance. */
export function withAllowances(list: PhiList, allowed: Set<string> & { readonly removed?: number }, sisters?: () => SisterBlock): PhiList {
	const minus = (sites: readonly string[]): readonly string[] => {
		endLeft(allowed, list.all?.() ?? sites);
		return sites.filter((site) => !allowed.has(site));
	};
	return {
		get: () => minus(list.get()),
		refresh: () => minus(list.refresh()),
		all: () => list.get(),
		failure: () => list.failure(),
		changes: () => list.changes() + (allowed.removed ?? 0),
		onChange: (listener) => list.onChange(listener),
		...(sisters ? { sisters } : {}),
		...(list.stamp ? { stamp: () => list.stamp?.() } : {}),
	};
}

export type Plan =
	| { kind: "refused"; text: string }
	| { kind: "go"; instance: number; allow: string[]; yes: string[]; host: string | undefined; owner: string | undefined; stamp: string | undefined };

export type FlowOps = {
	relaunch(): Promise<void>;
	context(): BrowserContext;
	/** True when the command that asked no longer waits. */
	gone?(): boolean;
};

export type FlowDeps = {
	list: PhiList;
	logins: SharedLogins;
	ask(input: AskInput): Promise<Asked>;
	/** The widest parent domain through which a host can share a cookie. */
	parentOf(context: BrowserContext, host: string): Promise<string | undefined>;
	browserSession: string;
	instance(): number;
	newId?: () => string;
};

type Approval = { kind: "allow" | "login"; entry: string; host: string; owner: string };
const keyOf = ({ owner, kind, entry, host }: Approval): string => [owner, kind, entry, host].join("\n");
const entryHost = (entry: string): string => new URL(entry).hostname;

const hostnameOf = (address: string): string | undefined => {
	try {
		const { protocol, hostname } = new URL(address);
		return protocol === "http:" || protocol === "https:" ? hostname.replace(/\.$/, "") : undefined;
	} catch {
		return undefined;
	}
};

const refusalText = (entry: string, reason: string): string =>
	reason === DG_SITE_BUSY ? BUSY_ERROR(entry) : reason === NO_EXTENSION ? NO_EXTENSION_ERROR(entry) : DENIED_ERROR(entry, reason);

export function createAllowFlow(deps: FlowDeps) {
	const { list, logins, browserSession } = deps;
	const newId = deps.newId ?? (() => crypto.randomUUID().replaceAll("-", ""));
	const allowed = new AllowSet();
	const records = new Map<string, Approval>();
	const parents = new Map<string, string>();
	const declined = new Map<string, string>();
	const endedFor = new Map<string, number>();
	const joined = new Map<string, Promise<Asked>>();
	let opening: { entry: string; host: string }[] = [];
	let armed: string | undefined;
	let relaunchDue = false;

	const wholeList = (): readonly string[] => list.all?.() ?? list.get();
	const pairKey = (entry: string, host: string): string => `${entry}\n${host}`;
	const hasLogin = (entry: string, host: string): boolean => [...records.values(), ...opening].some((held) => (!("kind" in held) || held.kind === "login") && held.entry === entry && held.host === host);
	const sharesWith = (host: string): string[] =>
		phiHostListed(host, [...allowed])
			? []
			: [...allowed].filter((entry) => {
					const parent = parents.get(entry);
					return parent !== undefined && (host === parent || host.endsWith(`.${parent}`));
				});

	const forget = (record: Approval): void => {
		records.delete(keyOf(record));
		endedFor.set(record.owner, (endedFor.get(record.owner) ?? 0) + 1);
	};
	const drop = (record: Approval): void => {
		if (!records.has(keyOf(record))) return;
		forget(record);
		const { kind, entry, host } = record;
		if (kind === "login") {
			if (hasLogin(entry, host)) return;
			logins.revokePair(entry, host);
			if (allowed.has(entry)) relaunchDue = true;
			return;
		}
		allowed.delete(entry);
		if (wholeList().includes(entry) || parents.has(entry)) relaunchDue = true;
		parents.delete(entry);
		for (const key of [...declined.keys()]) if (key.startsWith(`${entry}\n`)) declined.delete(key);
		for (const other of [...records.values()]) if (other.entry === entry) forget(other);
		logins.revoke(entry);
	};
	const endAll = (): void => {
		for (const record of [...records.values()]) drop(record);
		for (const entry of [...allowed]) allowed.delete(entry);
		logins.endAll();
	};

	const everything = (): readonly string[] => {
		const whole = wholeList();
		if ((allowed.size > 0 || records.size > 0) && list.stamp !== undefined && list.stamp() !== armed) endAll();
		for (const entry of [...allowed]) if (!whole.includes(entry)) allowed.delete(entry);
		for (const record of [...records.values()]) if (!whole.includes(record.entry) || (record.kind === "allow" && !allowed.has(record.entry))) drop(record);
		return whole;
	};

	const ask = (input: AskInput): Promise<Asked> => {
		const key = [input.agentSession, input.mode, input.entry, input.site ?? "", input.instance, list.stamp?.() ?? ""].join("\n");
		let held = joined.get(key);
		if (!held) {
			held = deps.ask({ ...input, id: newId(), browserSession }).finally(() => joined.delete(key));
			joined.set(key, held);
		}
		return held;
	};

	const grant = async (record: Approval, context: BrowserContext, whole: readonly string[]): Promise<void> => {
		records.set(keyOf(record), record);
		try {
			await logins.approve(context, record.entry, record.host, whole);
		} catch (error) {
			drop(record);
			throw error;
		}
	};

	const aliveFor = async (session: string): Promise<boolean> => (await deps.ask({ mode: "alive", agentSession: session, browserSession })).yes;

	const endSession = (owner: string): void => {
		for (const record of [...records.values()]) if (record.owner === owner) drop(record);
	};

	return {
		allowed,
		active: (): boolean => (everything(), records.size > 0 || relaunchDue),
		/** Counts the allowances and logins that ended in the browser, and the approvals of one asking session that ended; a verb that saw a different count than it started with has its reply dropped. */
		ended: (session?: string): number => allowed.removed + logins.ended() + (session === undefined ? 0 : (endedFor.get(session) ?? 0)),

		/** The hosts that stay closed while an entry is allowed. A host opens when the person said Yes for each allowed entry that it can share a login with. */
		sisters(): SisterBlock {
			const hosts = new Set([...records.values(), ...opening].filter((held) => !("kind" in held) || held.kind === "login").map((held) => held.host));
			return {
				parents: [...new Set([...allowed].flatMap((entry) => parents.get(entry) ?? []))],
				openSites: [...allowed],
				openHosts: [...hosts].filter((host) => sharesWith(host).every((entry) => hasLogin(entry, host))),
			};
		},

		/** Asks the person about each listed entry that covers the address, then about each shared login that the address would reach. It runs outside the verb queue. */
		async plan(typed: string, agentSession: string | undefined, askable: boolean, waiting: () => void = () => undefined): Promise<Plan> {
			const question = async (input: AskInput): Promise<Asked> => {
				waiting();
				const answer = await ask(input);
				waiting();
				return answer;
			};
			const address = normalizeUrl(typed);
			const instance = deps.instance();
			const stamp = list.stamp?.();
			const covering = coveringEntries(address, everything().filter((entry) => !allowed.has(entry)));
			for (const entry of covering) {
				if (!askable || agentSession === undefined) return { kind: "refused", text: NO_ASK_ERROR(entry) };
				const answer = await question({ mode: "ask", agentSession, browserSession, entry, instance });
				if (!answer.yes) return { kind: "refused", text: refusalText(entry, answer.reason) };
			}
			const host = hostnameOf(address);
			const yes: string[] = [];
			if (covering.length === 0 && host !== undefined) {
				const { protocol, port } = new URL(address);
				const site = `${protocol}//${host}${port ? `:${port}` : ""}`;
				const whole = everything();
				const lacksOwn = (entry: string): boolean => !records.has(keyOf({ kind: "login", entry, host, owner: agentSession ?? "" }));
				const closed = sharesWith(host).filter(lacksOwn);
				const inUse = whole.filter((entry) => !closed.includes(entry) && !phiHostListed(host, [entry]) && logins.approved(entry, host) && lacksOwn(entry));
				for (const entry of [...closed, ...inUse]) {
					if (!askable || agentSession === undefined) return { kind: "refused", text: NO_ASK_ERROR(site) };
					const refusal = closed.includes(entry) ? SISTER_ERROR : OTHER_OWNER_ERROR;
					const before = declined.get(pairKey(entry, host));
					if (before !== undefined) return { kind: "refused", text: refusal(site, entry, before) };
					const answer = await question({ mode: "login", agentSession, browserSession, entry, site, instance });
					if (answer.yes) {
						yes.push(entry);
						continue;
					}
					if (allowed.has(entry) && !undecided(answer.reason)) declined.set(pairKey(entry, host), answer.reason);
					return { kind: "refused", text: refusal(site, entry, answer.reason) };
				}
				if (askable && agentSession !== undefined) {
					for (const entry of logins.pending(whole, host).filter((candidate) => !yes.includes(candidate))) {
						const answer = await question({ mode: "login", agentSession, browserSession, entry, site, instance });
						if (answer.yes) yes.push(entry);
						else if (!undecided(answer.reason)) logins.drop(entry);
					}
				}
			}
			return { kind: "go", instance, allow: covering, yes, host, owner: agentSession, stamp };
		},

		/** Runs inside the verb queue. A plan from another launch of the browser is dropped, and so is a plan whose asking session ended while the goto waited. A login Yes never outlives the launch that it was given for, and no Yes stays when the command that asked is gone. */
		async apply(plan: Extract<Plan, { kind: "go" }>, ops: FlowOps): Promise<string | undefined> {
			const borrowed = ({ host, owner = "", yes }: typeof plan): boolean =>
				host !== undefined && wholeList().some((entry) => !yes.includes(entry) && !phiHostListed(host, [entry]) && logins.approved(entry, host) && !records.has(keyOf({ kind: "login", entry, host, owner })));
			if (plan.allow.length === 0 && borrowed(plan)) return LATE_LOGIN_ERROR;
			if (plan.allow.length === 0 && plan.yes.length === 0) return undefined;
			if (plan.instance !== deps.instance()) return CHANGED_ERROR;
			if (plan.owner === undefined) return CHANGED_ERROR;
			if (!(await aliveFor(plan.owner))) {
				endSession(plan.owner);
				return STOPPED_ERROR;
			}
			if (plan.instance !== deps.instance()) return CHANGED_ERROR;
			const live = list.refresh();
			const whole = list.all?.() ?? live;
			if (list.failure() !== undefined || plan.allow.some((entry) => !whole.includes(entry)) || plan.yes.some((entry) => !whole.includes(entry))) return LIST_CHANGED_ERROR;
			const listMoved = (): boolean => list.stamp?.() !== plan.stamp;
			if (listMoved()) return LIST_CHANGED_ERROR;
			if (ops.gone?.()) return GONE_ERROR;
			if (allowed.size === 0 && records.size === 0) armed = plan.stamp;
			const { owner, host } = plan;
			const keep = (): string | undefined => {
				if (!ops.gone?.()) return undefined;
				for (const entry of plan.allow) drop({ kind: "allow", entry, host: "", owner });
				added.forEach(drop);
				return GONE_ERROR;
			};
			const added: Approval[] = [];
			const grantAll = async (site: string): Promise<void> => {
				for (const entry of plan.yes) {
					const record: Approval = { kind: "login", entry, host: site, owner };
					if (!records.has(keyOf(record))) added.push(record);
					await grant(record, ops.context(), whole);
				}
			};
			const ownHosts = async (): Promise<void> => {
				for (const entry of allowed) await logins.approve(ops.context(), entry, entryHost(entry), whole);
			};
			if (plan.allow.length > 0) {
				const found = new Map<string, string>();
				for (const entry of plan.allow) {
					const parent = await deps.parentOf(ops.context(), entryHost(entry));
					if (parent !== undefined) found.set(entry, parent);
				}
				if (listMoved()) return LIST_CHANGED_ERROR;
				if (ops.gone?.()) return GONE_ERROR;
				for (const [entry, parent] of found) parents.set(entry, parent);
				for (const entry of plan.allow) {
					allowed.add(entry);
					const record: Approval = { kind: "allow", entry, host: "", owner };
					records.set(keyOf(record), record);
				}
				try {
					await ops.relaunch();
				} catch (error) {
					for (const entry of plan.allow) drop({ kind: "allow", entry, host: "", owner });
					throw error;
				}
				if (listMoved()) return LIST_CHANGED_ERROR;
				await ownHosts();
				return keep();
			}
			if (host === undefined) return CHANGED_ERROR;
			const opened = plan.yes.filter((entry) => allowed.has(entry));
			if (opened.some((entry) => !hasLogin(entry, host))) {
				opening = plan.yes.map((entry) => ({ entry, host }));
				try {
					await ops.relaunch();
				} finally {
					opening = [];
				}
				if (listMoved() || opened.some((entry) => !allowed.has(entry))) {
					relaunchDue = true;
					return listMoved() ? LIST_CHANGED_ERROR : STOPPED_ERROR;
				}
				try {
					await ownHosts();
					await grantAll(host);
				} catch (error) {
					relaunchDue = true;
					throw error;
				}
				return keep();
			}
			await grantAll(host);
			return keep();
		},

		/** Applies the list and file checks now, without asking the dg daemon; true when an allowance ended and the browser needs a relaunch with the full block. */
		settle(): boolean {
			const relaunch = this.due();
			relaunchDue = false;
			return relaunch;
		},

		/** The same checks, but a due relaunch stays due. */
		due: (): boolean => (everything(), relaunchDue),

		/** The relaunch ended every login approval of the old launch; the daemon calls it after it clears the restored cookies. */
		relaunched(): void {
			for (const record of [...records.values()]) if (record.kind === "login") drop(record);
			logins.endAll();
			relaunchDue = false;
		},

		/** Asks the dg daemon whether each asking session still runs. It returns true when an allowance ended and the browser needs a relaunch with the full block. */
		async sweep(): Promise<boolean> {
			everything();
			const sessions = [...new Set([...records.values()].map(({ owner }) => owner))];
			const alive = await Promise.all(sessions.map(aliveFor));
			sessions.filter((_, at) => alive[at] === false).forEach(endSession);
			return this.settle();
		},
	};
}

/** The checks of the asking sessions, one at a time. While one is open nobody knows if the access still stands, so a verb waits for its end. */
export function createAliveChecks(active: () => boolean, check: () => Promise<void>, now: () => number = Date.now) {
	let open: Promise<void> | undefined;
	let answeredFor = Number.NEGATIVE_INFINITY;
	const start = (): Promise<void> =>
		(open ??= (async () => {
			const at = now();
			await check();
			answeredFor = at;
		})().finally(() => (open = undefined)));
	const ended = async (): Promise<void> => {
		while (open) await open.catch(() => undefined);
	};
	/** The end of the open check, or undefined when none is open. */
	const settled = (): Promise<void> | undefined => (open ? ended() : undefined);
	return {
		settled,
		/** Joins the open check or starts one. */
		join: async (): Promise<void> => (active() ? start() : undefined),
		/** Ends with an answer that is not older than `ALIVE_MS`. */
		async recent(): Promise<void> {
			await settled();
			if (active() && now() - answeredFor >= ALIVE_MS) await start();
		},
		/** Ends with an answer to a question of now. */
		async fresh(): Promise<void> {
			await settled();
			if (active()) await start();
		},
	};
}

export type AllowFlow = ReturnType<typeof createAllowFlow>;
