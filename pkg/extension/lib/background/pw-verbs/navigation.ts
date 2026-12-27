import { type NavigationRequest, type NavigationResult, type NavigationVerb } from "@dg/common/pw-ext-verbs/navigation";
import type { AgentTabs } from "../agent-tabs";
import { guardedInject } from "../inject-guard";
import { hiddenAround, type PhiGate } from "../phi-gate";
import { PHI_BROWSER_FAILED } from "../phi-hidden";
import type { SessionControl } from "../session-control";
import { siteOf } from "../site-key";
import { guardedTab } from "../tab-guards";

export type NavigationBrowserApi = {
	tabs: {
		get(tabId: number): Promise<{ url?: string; incognito?: boolean; groupId?: number }>;
		goBack(tabId: number): Promise<void>;
		goForward(tabId: number): Promise<void>;
		reload(tabId: number): Promise<void>;
	};
};

const PAST_TENSE = {
	"go-back": "Went back",
	"go-forward": "Went forward",
	reload: "Reloaded",
} as const satisfies Record<NavigationVerb, string>;

const refused = (error: string): NavigationResult => ({ ok: false, error });

export function createNavigationHandler({
	browserApi: api,
	agentTabs,
	control,
}: {
	control: Pick<SessionControl, "allowed">;
	browserApi: NavigationBrowserApi;
	agentTabs: Pick<AgentTabs, "owns" | "selected">;
}) {
	return async function navigate(request: NavigationRequest, { sessionId, gate, signal, pageUrl }: { sessionId: string; gate: PhiGate; signal?: AbortSignal; pageUrl?: string }): Promise<NavigationResult> {
		const found = await guardedTab({ agentTabs, tabs: api.tabs, sessionId, requested: request.tabId }, { allowDiscarded: true, ...(pageUrl === undefined ? {} : { pageUrl }) });
		if (!found.ok) return refused(found.error);
		const { tabId, tab } = found;
		const site = siteOf(tab.url);
		await gate.enter(tab.url, "hide");
		const move = { "go-back": api.tabs.goBack, "go-forward": api.tabs.goForward, reload: api.tabs.reload }[request.verb];
		try {
			const moved = await guardedInject(
				{ tabs: api.tabs, agentTabs },
				{
					tabId,
					phi: { gate, address: tab.url },
					sessionId,
					url: tab.url,
					...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
					...(signal ? { signal } : {}),
					holds: () => control.allowed(sessionId, site.key),
					heldError: `pw --ext: ${site.name} is not on this session's allowed sites; nothing ran.`,
				},
				() => move.call(api.tabs, tabId),
			);
			if (!moved.ok) return refused(moved.error);
		} catch (error) {
			if (await hiddenAround(gate, tab.url, () => api.tabs.get(tabId), "hide")) return refused(PHI_BROWSER_FAILED);
			return refused(`pw --ext ${request.verb} failed on tab ${tabId}: ${error instanceof Error ? error.message : "the browser refused"}`);
		}
		return { ok: true, data: { text: `### Result\n${PAST_TENSE[request.verb]} tab ${tabId}` } };
	};
}
