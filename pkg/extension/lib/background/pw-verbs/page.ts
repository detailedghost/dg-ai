import { PW_EXT_MAX_TEXT_CHARS } from "@dg/common";
import { type PageRequest, type PageResult, validate } from "@dg/common/pw-ext-verbs/page";
import type { AgentTabs } from "../agent-tabs";
import type { PwExtBrowserApi } from "../pw-ext";
import type { SessionControl } from "../session-control";
import { guardedInject, TAB_CHANGED } from "../inject-guard";
import { hiddenAround, PHI_BROWSER_FAILED } from "../phi-hidden";
import { siteOf } from "../site-key";
import { guardedTab, notInGroup, ownedTab, PW_EXT_PRIVATE_ERROR } from "../tab-guards";

type EvalOutcome = { ok: true; text: string } | { ok: false; error: string };

export type PageBrowserApi = Pick<PwExtBrowserApi, "scripting"> & {
	tabs: {
		get(tabId: number): Promise<{ windowId?: number; url?: string; incognito?: boolean; discarded?: boolean; groupId?: number }>;
		query(query: { windowId: number }): Promise<Array<{ groupId?: number }>>;
	};
	windows: {
		get(windowId: number): Promise<{ incognito?: boolean }>;
		update(windowId: number, props: { width: number; height: number; state: "normal" }): Promise<unknown>;
	};
};

const BAD_REPLY = "The page gave an unreadable reply; the script may have run.";

const PHI_UNKNOWN = "pw --ext: the PHI check could not be made; eval did not run.";

const refuse = (error: string): PageResult => ({ ok: false, error });

const SHARED_WINDOW = "pw --ext resize refused: this window also holds your own tabs, so resizing it would resize your window.";

/** Runs inside the page, so it must stay self-contained. Reports only the error name, never its message. */
export async function evaluate(expression: string, expectedUrl: string): Promise<EvalOutcome> {
	if (location.href !== expectedUrl) return { ok: false, error: "The page changed before the script ran; nothing ran." };
	try {
		const value = await (0, eval)(expression);
		return { ok: true, text: value === undefined ? "undefined" : (JSON.stringify(value) ?? String(value)) };
	} catch (error) {
		const name = error instanceof Error ? error.name : "Error";
		return { ok: false, error: `The page refused the script (${name}).` };
	}
}

function outcomeOf(raw: unknown): EvalOutcome {
	if (typeof raw !== "object" || raw === null) return { ok: false, error: BAD_REPLY };
	const { ok, text, error } = raw as Record<string, unknown>;
	if (ok === true && typeof text === "string") return { ok: true, text };
	if (ok === false && typeof error === "string") return { ok: false, error };
	return { ok: false, error: BAD_REPLY };
}

const clip = (text: string) => (text.length > PW_EXT_MAX_TEXT_CHARS ? `${text.slice(0, PW_EXT_MAX_TEXT_CHARS)}\n[clipped]` : text);

export function createPageVerbHandler({
	browserApi,
	agentTabs,
	control,
	phiRefusal,
}: {
	browserApi: PageBrowserApi;
	agentTabs: Pick<AgentTabs, "owns" | "selected" | "select">;
	control: Pick<SessionControl, "allowed">;
	phiRefusal(input: { sessionId: string; url: string; phiSites: readonly string[] }): Promise<string | undefined>;
}) {
	async function run(
		request: Extract<PageRequest, { verb: "eval" }>,
		sessionId: string,
		phiSites: readonly string[],
		signal?: AbortSignal,
		pageUrl?: string,
	): Promise<PageResult> {
		const found = await guardedTab({ agentTabs, tabs: browserApi.tabs, sessionId, requested: request.tabId });
		if (!found.ok) return refuse(found.error);
		const { tabId, tab } = found;
		const site = siteOf(tab.url);
		if (!(await control.allowed(sessionId, site.key)))
			return refuse(`pw --ext: ${site.name} is not on this session's allowed sites; eval did not run.`);
		let refusal: string | undefined;
		const injected = await guardedInject(
			{ tabs: browserApi.tabs, agentTabs },
			{
				tabId,
				sessionId,
				url: tab.url,
				...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
				...(signal ? { signal } : {}),
				holds: async () => {
					refusal = await phiRefusal({ sessionId, url: tab.url, phiSites }).catch(() => PHI_UNKNOWN);
					if (refusal === undefined && pageUrl !== undefined && tab.url !== pageUrl) refusal = TAB_CHANGED;
					return refusal === undefined && (await control.allowed(sessionId, site.key));
				},
				heldError: () => refusal ?? `pw --ext: ${site.name} is not on this session's allowed sites; eval did not run.`,
			},
			() =>
				browserApi.scripting.executeScript({
					target: { tabId },
					world: "MAIN",
					func: evaluate as never,
					args: [request.expression, tab.url],
				}),
		);
		if (!injected.ok) return refuse(injected.error);
		const [frame] = injected.value;
		const outcome = outcomeOf(frame?.result);
		return outcome.ok ? { ok: true, data: { text: `### Result\n${clip(outcome.text)}` } } : refuse(outcome.error);
	}

	const errorHidden = (sessionId: string, tabId: number, before: string | undefined, phiSites: readonly string[]): Promise<boolean> =>
		hiddenAround(before, () => browserApi.tabs.get(tabId), async (url) => (await phiRefusal({ sessionId, url, phiSites })) !== undefined);

	async function select(tabId: number, sessionId: string, phiSites: readonly string[]): Promise<PageResult> {
		if (!(await agentTabs.owns({ sessionId, tabId }))) return refuse(notInGroup(tabId));
		const before = (await browserApi.tabs.get(tabId).catch(() => undefined))?.url;
		try {
			await agentTabs.select({ sessionId, tabId });
		} catch (error) {
			if (await errorHidden(sessionId, tabId, before, phiSites)) return refuse(PHI_BROWSER_FAILED);
			return refuse(`pw --ext tab-select failed on tab ${tabId}: ${error instanceof Error ? error.message : "the browser refused"}`);
		}
		return { ok: true, data: { text: `### Result\nSelected tab ${tabId}` } };
	}

	async function resize(request: Extract<PageRequest, { verb: "resize" }>, sessionId: string, phiSites: readonly string[]): Promise<PageResult> {
		const found = await ownedTab({ agentTabs, tabs: browserApi.tabs, sessionId, requested: request.tabId });
		if (!found.ok) return refuse(found.error);
		const { windowId, incognito } = found.tab;
		if (incognito || windowId === undefined) return refuse(PW_EXT_PRIVATE_ERROR);
		if ((await browserApi.windows.get(windowId).catch(() => undefined))?.incognito !== false) return refuse(PW_EXT_PRIVATE_ERROR);
		const windowTabs = await browserApi.tabs.query({ windowId }).catch(() => undefined);
		if (!windowTabs || windowTabs.some((tab) => tab.groupId !== found.tab.groupId)) return refuse(SHARED_WINDOW);
		try {
			await browserApi.windows.update(windowId, { width: request.width, height: request.height, state: "normal" });
		} catch (error) {
			if (await errorHidden(sessionId, found.tabId, found.tab.url, phiSites)) return refuse(PHI_BROWSER_FAILED);
			return refuse(`pw --ext resize failed: ${error instanceof Error ? error.message : "the browser refused"}`);
		}
		return { ok: true, data: { text: `### Result\nResized the agent tab window to ${request.width}x${request.height}` } };
	}

	return async function handle(
		input: unknown,
		{ sessionId, signal, phiSites = [], pageUrl }: { sessionId: string; signal?: AbortSignal; phiSites?: readonly string[]; pageUrl?: string },
	): Promise<PageResult> {
		let request: PageRequest;
		try {
			request = validate(input);
		} catch (error) {
			return refuse(error instanceof Error ? error.message : String(error));
		}
		if (request.verb === "eval") return run(request, sessionId, phiSites, signal, pageUrl);
		if (request.verb === "tab-select") return select(request.tabId, sessionId, phiSites);
		return resize(request, sessionId, phiSites);
	};
}
