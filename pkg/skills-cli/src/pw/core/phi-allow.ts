import { DG_SITE_BUSY } from "@dg/common";
import type { BrowserContext } from "playwright-core";
import type { PhiList } from "../../utils/phi-config";
import type { SharedLogins } from "./cookies";
import { normalizeUrl } from "./url";
import { type AskInput, type Asked, NO_EXTENSION } from "./phi-ask";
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

export const LIST_CHANGED_ERROR = "The site list changed while the question was open. Next: run the command again.";

export const DENIED_ERROR = (site: string, reason: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. The person was asked and did not allow it (${reason}). Next: open a page that is not on the list, or use pw --ext.`;

export const BUSY_ERROR = (site: string): string => `${site} is on the PHI site list, so dg's own browser does not open it. ${DG_SITE_BUSY}`;

export const NO_EXTENSION_ERROR = (site: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. Nobody was asked: ${NO_EXTENSION}. Next: open a page that is not on the list, or use pw --ext.`;

export const NO_ASK_ERROR = (site: string): string =>
	`${site} is on the PHI site list, so dg's own browser does not open it. This browser cannot ask the person here. Next: open a page that is not on the list, or use pw --ext.`;

/** The entries that cover an address, so the person decides each one. */
export const coveringEntries = (address: string, entries: readonly string[]): string[] =>
	entries.filter((entry) => phiOrigin(address, [entry]) !== undefined);

const endLeft = (allowed: Set<string>, whole: readonly string[]): void => {
	for (const entry of allowed) if (!whole.includes(entry)) allowed.delete(entry);
};

/** The list without the allowed entries; `all` stays whole, and an entry that left the list loses its allowance. */
export function withAllowances(list: PhiList, allowed: Set<string>): PhiList {
	const minus = (sites: readonly string[]): readonly string[] => {
		endLeft(allowed, list.all?.() ?? sites);
		return sites.filter((site) => !allowed.has(site));
	};
	return {
		get: () => minus(list.get()),
		refresh: () => minus(list.refresh()),
		all: () => list.get(),
		failure: () => list.failure(),
		...(list.stamp ? { stamp: () => list.stamp?.() } : {}),
	};
}

export type Plan =
	| { kind: "refused"; text: string }
	| { kind: "go"; instance: number; allow: string[]; yes: string[]; host: string | undefined; owner: string | undefined };

export type FlowOps = {
	relaunch(): Promise<void>;
	context(): BrowserContext;
};

export type FlowDeps = {
	list: PhiList;
	logins: SharedLogins;
	ask(input: AskInput): Promise<Asked>;
	browserSession: string;
	instance(): number;
	newId?: () => string;
};

const hostnameOf = (address: string): string | undefined => {
	try {
		const { protocol, hostname } = new URL(address);
		return protocol === "http:" || protocol === "https:" ? hostname : undefined;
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
	const owners = new Map<string, string>();
	const joined = new Map<string, Promise<Asked>>();
	let armed: string | undefined;
	let relaunchDue = false;
	let endedOwners = 0;

	const drop = (key: string): void => {
		if (!owners.delete(key)) return;
		endedOwners += 1;
		const [kind, entry] = key.split("\n") as [string, string];
		if (kind === "allow") {
			allowed.delete(entry);
			if ((list.all?.() ?? list.get()).includes(entry)) relaunchDue = true;
		}
		logins.revoke(entry);
	};
	const endAll = (): void => {
		for (const entry of [...allowed]) allowed.delete(entry);
		for (const key of [...owners.keys()]) drop(key);
		logins.endAll();
	};

	const everything = (): readonly string[] => {
		const whole = list.all?.() ?? list.get();
		if ((allowed.size > 0 || owners.size > 0) && list.stamp !== undefined && list.stamp() !== armed) endAll();
		for (const entry of [...allowed]) if (!whole.includes(entry)) allowed.delete(entry);
		for (const key of [...owners.keys()]) {
			const [kind, entry] = key.split("\n") as [string, string];
			if (whole.includes(entry) && (kind === "login" || allowed.has(entry))) continue;
			drop(key);
		}
		return whole;
	};

	const ask = (input: AskInput): Promise<Asked> => {
		const key = `${input.mode}\n${input.entry}\n${input.site ?? ""}`;
		let held = joined.get(key);
		if (!held) {
			held = deps.ask({ ...input, id: newId(), browserSession }).finally(() => joined.delete(key));
			joined.set(key, held);
		}
		return held;
	};

	const aliveFor = async (session: string): Promise<boolean> => (await deps.ask({ mode: "alive", agentSession: session, browserSession })).yes;

	return {
		allowed,
		active: (): boolean => (everything(), owners.size > 0 || relaunchDue),
		/** Counts the allowances and logins that ended; a verb that saw a different count than it started with has its reply dropped. */
		ended: (): number => allowed.removed + endedOwners + logins.ended(),

		/** Asks the person about each listed entry that covers the address, then about each shared login that the address would reach. It runs outside the verb queue. */
		async plan(typed: string, agentSession: string | undefined, askable: boolean): Promise<Plan> {
			const address = normalizeUrl(typed);
			const instance = deps.instance();
			const covering = coveringEntries(address, everything().filter((entry) => !allowed.has(entry)));
			for (const entry of covering) {
				if (!askable || agentSession === undefined) return { kind: "refused", text: NO_ASK_ERROR(entry) };
				const answer = await ask({ mode: "ask", agentSession, browserSession, entry, instance });
				if (!answer.yes) return { kind: "refused", text: refusalText(entry, answer.reason) };
			}
			const host = hostnameOf(address);
			const yes: string[] = [];
			if (covering.length === 0 && askable && agentSession !== undefined && host !== undefined) {
				for (const entry of logins.pending(everything(), host)) {
					const answer = await ask({ mode: "login", agentSession, browserSession, entry, site: new URL(address).origin, instance });
					if (answer.yes) yes.push(entry);
					else if (answer.reason !== DG_SITE_BUSY) logins.drop(entry);
				}
			}
			return { kind: "go", instance, allow: covering, yes, host, owner: agentSession };
		},

		/** Runs inside the verb queue. A plan from another launch of the browser is dropped, and so is a plan whose asking session ended while the goto waited. A login Yes never outlives the launch that it was given for. */
		async apply(plan: Extract<Plan, { kind: "go" }>, ops: FlowOps): Promise<string | undefined> {
			if (plan.allow.length === 0 && plan.yes.length === 0) return undefined;
			if (plan.instance !== deps.instance()) return CHANGED_ERROR;
			if (plan.owner === undefined) return CHANGED_ERROR;
			if (!(await aliveFor(plan.owner))) return STOPPED_ERROR;
			if (plan.instance !== deps.instance()) return CHANGED_ERROR;
			const live = list.refresh();
			const whole = list.all?.() ?? live;
			if (list.failure() !== undefined || plan.allow.some((entry) => !whole.includes(entry)) || plan.yes.some((entry) => !whole.includes(entry))) return LIST_CHANGED_ERROR;
			if (allowed.size === 0 && owners.size === 0) armed = list.stamp?.();
			for (const entry of plan.allow) {
				allowed.add(entry);
				owners.set(`allow\n${entry}`, plan.owner);
			}
			if (plan.allow.length > 0) {
				try {
					await ops.relaunch();
				} catch (error) {
					for (const entry of plan.allow) {
						allowed.delete(entry);
						owners.delete(`allow\n${entry}`);
					}
					throw error;
				}
				for (const entry of plan.allow) await logins.approve(ops.context(), entry, new URL(entry).hostname, whole);
				return undefined;
			}
			if (plan.host === undefined) return CHANGED_ERROR;
			for (const entry of plan.yes) {
				await logins.approve(ops.context(), entry, plan.host, whole);
				owners.set(`login\n${entry}`, plan.owner);
			}
			return undefined;
		},

		/** Applies the list and file checks now, without asking the dg daemon; true when an allowance ended and the browser needs a relaunch with the full block. */
		settle(): boolean {
			everything();
			const relaunch = relaunchDue;
			relaunchDue = false;
			return relaunch;
		},

		/** The relaunch ended every login approval of the old launch; the daemon calls it after it clears the restored cookies. */
		relaunched(): void {
			for (const key of [...owners.keys()]) if (key.startsWith("login\n")) drop(key);
			logins.endAll();
			relaunchDue = false;
		},

		/** Asks the dg daemon whether each asking session still runs. It returns true when an allowance ended and the browser needs a relaunch with the full block. */
		async sweep(): Promise<boolean> {
			everything();
			for (const session of new Set(owners.values())) {
				if (await aliveFor(session)) continue;
				for (const [key, owner] of [...owners]) if (owner === session) drop(key);
			}
			return this.settle();
		},
	};
}

export type AllowFlow = ReturnType<typeof createAllowFlow>;
