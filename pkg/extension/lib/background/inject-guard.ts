import type { PhiGate } from "./phi-gate";
import { PHI_FLAGGED_DURING, REVOKED_DURING } from "./phi-hidden";

export const TAB_CHANGED =
	"The tab left the agent's group or changed while the request ran; nothing was done. Retry.";
export const CANCELED_BEFORE_RUN = "The request was canceled before it ran.";

type GuardDeps = {
	tabs: { get(tabId: number): Promise<{ groupId?: number; url?: string }> };
	agentTabs: { owns(agent: { sessionId: string; tabId: number }): Promise<boolean> };
};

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
	/** The last check, for example a grant or an allowed site; refuse when it answers false. */
	holds?: () => Promise<boolean>;
	heldError?: string;
};

export type Injected<T> = { ok: true; value: T } | { ok: false; error: string; canceled?: true };

/**
 * Runs inject only after the abort signal, the session's ownership and then the live tab (still in its group, on its page),
 * the PHI gate, the optional last check and then the live tab once more pass. The last check must be short, because the PHI answer is older. inject is called right after the final await, so no
 * state can change between the check and the call to executeScript inside it.
 */
export async function guardedInject<T>(deps: GuardDeps, check: InjectCheck, inject: () => Promise<T>): Promise<Injected<T>> {
	const canceled = { ok: false, error: CANCELED_BEFORE_RUN, canceled: true } as const;
	const needsLive = check.sessionId !== undefined || check.groupId !== undefined || check.url !== undefined;
	const stillTheTab = async (): Promise<boolean> => {
		const owned = check.sessionId === undefined || (await deps.agentTabs.owns({ sessionId: check.sessionId, tabId: check.tabId }));
		const live = needsLive ? await deps.tabs.get(check.tabId).catch(() => undefined) : undefined;
		return !(
			!owned ||
			(needsLive && !live) ||
			(check.groupId !== undefined && live?.groupId !== check.groupId) ||
			(check.url !== undefined && live?.url !== check.url)
		);
	};
	if (check.signal?.aborted) return canceled;
	check.phi.gate.use(check.phi.address);
	if (check.holds && !(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
	if (!(await check.phi.gate.open())) return { ok: false, error: PHI_FLAGGED_DURING };
	if (check.holds && !(await check.holds())) return { ok: false, error: check.heldError ?? TAB_CHANGED };
	if (!(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
	if (check.signal?.aborted) return canceled;
	if (check.phi.gate.revoked()) return { ok: false, error: REVOKED_DURING };
	return { ok: true, value: await inject() };
}
