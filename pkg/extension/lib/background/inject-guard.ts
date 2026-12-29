import type { PhiGate } from "./phi-gate";
import { PHI_FLAGGED_DURING, REVOKED_DURING } from "./phi-hidden";

export const TAB_CHANGED =
	"The tab left the agent's group or changed while the request ran; nothing was done. Retry.";
export const STILL_LOADING = "The page is still loading, so nothing ran. Wait for it, then retry.";
export const CANCELED_BEFORE_RUN = "The request was canceled before it ran.";

type GuardDeps = {
	tabs: { get(tabId: number): Promise<{ groupId?: number; url?: string; status?: string }> };
	agentTabs: { owns(agent: { sessionId: string; tabId: number }): Promise<boolean> };
};

type ReadyApi = { executeScript(details: never): Promise<unknown> };
const READY_DEADLINE_MS = 15_000;
const READY_RETRY_MS = 50;

export type InjectCheck = {
	tabId: number;
	/** The PHI state of the request, and the address that governs the page or frame of this injection. */
	phi: { gate: PhiGate; address: string | undefined };
	/** The agent session that must still own the tab; leave it out only for a tab outside any agent group. */
	sessionId?: string;
	groupId?: number;
	/** When set, the live tab must still be on this URL. */
	url?: string;
	signal?: AbortSignal;
	/** The document that an action runs in. The browser holds a script back until the document is loaded, so while the tab loads that wait comes before the checks. */
	page?: { scripting: ReadyApi; target: { tabId: number; frameIds?: number[]; documentIds?: string[] } };
	/** The last check, for example a grant or an allowed site; refuse when it answers false. */
	holds?: () => Promise<boolean>;
	heldError?: string;
};

export type Injected<T> = { ok: true; value: T } | { ok: false; error: string; canceled?: true };

function pwExtReady(): void {}

/** Waits until the browser runs scripts in the document, or until the request ends; false when the document went away first, after a short pause. */
async function whenLoaded({ scripting, target }: NonNullable<InjectCheck["page"]>, end: AbortSignal): Promise<boolean> {
	if (end.aborted) return true;
	const ended = new Promise<true>((resolve) => end.addEventListener("abort", () => resolve(true), { once: true }));
	const probe = async () => {
		try {
			await scripting.executeScript({ target, func: pwExtReady, args: [] } as never);
			return true;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, READY_RETRY_MS));
			return false;
		}
	};
	return Promise.race([ended, probe()]);
}

/**
 * Runs inject only after the abort signal, the session's ownership and then the live tab (still in its group, on its page),
 * the PHI gate, the optional last check and then the live tab once more pass. All of them run again after a wait for the page to load. The last check must be short, because the PHI answer is older. inject is called right after the final await, so no
 * state can change between the check and the call to executeScript inside it.
 */
export async function guardedInject<T>(deps: GuardDeps, check: InjectCheck, inject: () => Promise<T>): Promise<Injected<T>> {
	const canceled = { ok: false, error: CANCELED_BEFORE_RUN, canceled: true } as const;
	const needsLive = check.sessionId !== undefined || check.groupId !== undefined || check.url !== undefined || check.page !== undefined;
	let loading = false;
	const stillTheTab = async (): Promise<boolean> => {
		const owned = check.sessionId === undefined || (await deps.agentTabs.owns({ sessionId: check.sessionId, tabId: check.tabId }));
		const live = needsLive ? await deps.tabs.get(check.tabId).catch(() => undefined) : undefined;
		loading = live?.status === "loading";
		return !(
			!owned ||
			(needsLive && !live) ||
			(check.groupId !== undefined && live?.groupId !== check.groupId) ||
			(check.url !== undefined && live?.url !== check.url)
		);
	};
	const refusal = async (): Promise<Exclude<Injected<T>, { ok: true }> | undefined> => {
		if (check.signal?.aborted) return canceled;
		check.phi.gate.use(check.phi.address);
		if (check.holds && !(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
		if (!(await check.phi.gate.open())) return { ok: false, error: PHI_FLAGGED_DURING };
		if (check.holds && !(await check.holds())) return { ok: false, error: check.heldError ?? TAB_CHANGED };
		if (!(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
		if (check.signal?.aborted) return canceled;
		return check.phi.gate.revoked() ? { ok: false, error: REVOKED_DURING } : undefined;
	};
	const refused = await refusal();
	if (refused) return refused;
	if (loading && check.page) {
		const late = AbortSignal.timeout(READY_DEADLINE_MS);
		const end = AbortSignal.any([late, check.phi.gate.ended, ...(check.signal ? [check.signal] : [])]);
		for (let loaded = false; loading && !loaded; ) {
			loaded = await whenLoaded(check.page, end);
			if (late.aborted) return { ok: false, error: STILL_LOADING };
			const after = await refusal();
			if (after) return after;
		}
	}
	return { ok: true, value: await inject() };
}
