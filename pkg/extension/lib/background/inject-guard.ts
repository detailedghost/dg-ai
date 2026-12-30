import type { PhiGate } from "./phi-gate";
import { PHI_CHANGED_DURING, REVOKED_DURING } from "./phi-hidden";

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

export type InjectTarget = { tabId: number; frameIds?: number[]; documentIds?: string[] };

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
	/** The page or frame that an action runs in. The browser holds a script back until the document is loaded, so that wait comes before the checks and inject gets the document that passed it. */
	page?: { scripting: ReadyApi; target: InjectTarget };
	/** The last check, for example a grant or an allowed site; refuse when it answers false. */
	holds?: () => Promise<boolean>;
	heldError?: string;
};

export type Injected<T> = { ok: true; value: T } | { ok: false; error: string; canceled?: true };

function pwExtReady(): void {}

/** Waits until the browser runs scripts in the document and names that document, or until the request ends; holds the error when the document went away first, after a short pause. */
async function whenLoaded({ scripting, target }: NonNullable<InjectCheck["page"]>, end: AbortSignal): Promise<{ target: InjectTarget } | { gone: unknown }> {
	if (end.aborted) return { target };
	const ended = new Promise<{ target: InjectTarget }>((resolve) => end.addEventListener("abort", () => resolve({ target }), { once: true }));
	const probe = async () => {
		try {
			const [frame] = ((await scripting.executeScript({ target, func: pwExtReady, args: [] } as never)) ?? []) as { documentId?: string }[];
			return { target: frame?.documentId === undefined ? target : { tabId: target.tabId, documentIds: [frame.documentId] } };
		} catch (gone) {
			await new Promise((resolve) => setTimeout(resolve, READY_RETRY_MS));
			return { gone };
		}
	};
	return Promise.race([ended, probe()]);
}

/**
 * Runs inject only after the abort signal, the session's ownership and then the live tab (still in its group, on its page),
 * the PHI gate, the optional last check and then the live tab once more pass, and again when a PHI state changed meanwhile. For an action in a page all of them run again after the page is loaded, and the action runs only in the document that was loaded then. The last check must be short, because the PHI answer is older. inject is called right after the final await, so no
 * state can change between the check and the call to executeScript inside it.
 */
export async function guardedInject<T>(deps: GuardDeps, check: InjectCheck, inject: (target: InjectTarget) => Promise<T>): Promise<Injected<T>> {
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
	const refusal = async (tries = 3): Promise<Exclude<Injected<T>, { ok: true }> | undefined> => {
		if (check.signal?.aborted) return canceled;
		check.phi.gate.use(check.phi.address);
		if (check.holds && !(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
		if (!(await check.phi.gate.open())) return { ok: false, error: PHI_CHANGED_DURING };
		if (check.holds && !(await check.holds())) return { ok: false, error: check.heldError ?? TAB_CHANGED };
		if (!(await stillTheTab())) return { ok: false, error: TAB_CHANGED };
		if (check.signal?.aborted) return canceled;
		if (check.phi.gate.changed()) return tries > 1 ? refusal(tries - 1) : { ok: false, error: PHI_CHANGED_DURING };
		return check.phi.gate.revoked() ? { ok: false, error: REVOKED_DURING } : undefined;
	};
	const refused = await refusal();
	if (refused) return refused;
	if (!check.page) return { ok: true, value: await inject({ tabId: check.tabId }) };
	const late = AbortSignal.timeout(READY_DEADLINE_MS);
	const end = AbortSignal.any([late, check.phi.gate.ended, ...(check.signal ? [check.signal] : [])]);
	for (let settled = !loading; ; settled = !loading) {
		const ready = await whenLoaded(check.page, end);
		if (late.aborted) return { ok: false, error: STILL_LOADING };
		const after = await refusal();
		if (after) return after;
		if ("target" in ready) return { ok: true, value: await inject(ready.target) };
		if (check.page.target.documentIds || (settled && !loading)) throw ready.gone;
	}
}
