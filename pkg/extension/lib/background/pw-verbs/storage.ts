import {
	type StorageAction,
	type StorageArea,
	type StorageRequest,
	type StorageResult,
	storageActionOf,
	storageAreaOf,
	validate,
} from "@dg/common/pw-ext-verbs/storage";
import type { AgentTabs } from "../agent-tabs";
import type { PwExtBrowserApi } from "../pw-ext";
import type { SessionControl } from "../session-control";
import { guardedInject } from "../inject-guard";
import { openGuard } from "../phi-hidden";
import type { NameGate } from "./input";
import { siteOf } from "../site-key";
import { guardedTab } from "../tab-guards";

type PageOutcome = { ok: true; removed: number } | { ok: false; error: string };

const MOVED = "The page moved to another origin; nothing was changed.";
const BAD_REPLY = "The page gave an unreadable reply; storage may not have changed.";

/** Runs inside the page, so it must stay self-contained. */
export function writeStorage(
	area: StorageArea,
	action: StorageAction,
	key: string | null | undefined,
	value: string | null | undefined,
	origin: string,
): PageOutcome {
	if (location.origin !== origin) return { ok: false, error: MOVED };
	try {
		const store = area === "local" ? localStorage : sessionStorage;
		const before = store.length;
		if (action === "set") store.setItem(key as string, value as string);
		else if (action === "delete") store.removeItem(key as string);
		else store.clear();
		return { ok: true, removed: action === "set" ? 0 : before - store.length };
	} catch (error) {
		const name = error instanceof Error ? error.name : "Error";
		return { ok: false, error: `The page refused the write (${name}).` };
	}
}

function outcomeOf(raw: unknown): PageOutcome {
	if (typeof raw !== "object" || raw === null) return { ok: false, error: BAD_REPLY };
	const { ok, removed, error } = raw as Record<string, unknown>;
	if (ok === true && typeof removed === "number") return { ok: true, removed };
	if (ok === false && typeof error === "string") return { ok: false, error };
	return { ok: false, error: BAD_REPLY };
}

function describe(request: StorageRequest, outcome: { removed: number }, origin: string, hide: boolean): string {
	const store = `${storageAreaOf(request.verb)}Storage`;
	const action = storageActionOf(request.verb);
	if (action === "set") return `Set ${store} "${request.key}" on ${origin}`;
	if (hide) return action === "delete" ? `Removed ${store} "${request.key}" on ${origin}, if it was there` : `Cleared ${store} on ${origin}`;
	if (action === "delete")
		return `${outcome.removed ? "Deleted" : "Found no"} ${store} "${request.key}" on ${origin}`;
	return `Cleared ${outcome.removed} ${outcome.removed === 1 ? "key" : "keys"} from ${store} on ${origin}`;
}

export function createStorageVerbHandler({
	browserApi,
	agentTabs,
	control,
	hidesNames,
}: {
	hidesNames?: NameGate;
	browserApi: Pick<PwExtBrowserApi, "tabs" | "scripting">;
	agentTabs: Pick<AgentTabs, "owns" | "selected">;
	control: Pick<SessionControl, "allowed">;
}) {
	const refuse = (error: string): StorageResult => ({ ok: false, error });

	return async function handle(input: unknown, { sessionId, signal, phiSites, pageUrl, hidden }: { sessionId: string; signal?: AbortSignal; phiSites?: readonly string[]; pageUrl?: string; hidden?: boolean }): Promise<StorageResult> {
		let request: StorageRequest;
		try {
			request = validate(input);
		} catch (error) {
			return refuse(error instanceof Error ? error.message : String(error));
		}
		const found = await guardedTab({ agentTabs, tabs: browserApi.tabs, sessionId, requested: request.tabId }, pageUrl === undefined ? {} : { pageUrl });
		if (!found.ok) return refuse(found.error);
		const { tabId, tab } = found;
		const site = siteOf(tab.url);
		if (!(await control.allowed(sessionId, site.key)))
			return refuse(`pw --ext: ${site.name} is not on this session's allowed sites; storage was not changed.`);
		const { origin } = new URL(tab.url);
		const hides = async () => (hidesNames ? hidesNames({ sessionId, url: tab.url, ...(phiSites ? { phiSites } : {}) }) : false);
		const hide = hidden ?? (await hides().catch(() => true));
		const injected = await guardedInject(
			{ tabs: browserApi.tabs, agentTabs },
			{
				tabId,
				sessionId,
				url: tab.url,
				...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
				...(signal ? { signal } : {}),
				...openGuard({
					hidden: hide,
					hides,
					allowed: () => control.allowed(sessionId, site.key),
					notAllowed: `pw --ext: ${site.name} is not on this session's allowed sites; storage was not changed.`,
				}),
			},
			() =>
				browserApi.scripting.executeScript({
					target: { tabId },
					world: "ISOLATED",
					func: writeStorage as never,
					args: [storageAreaOf(request.verb), storageActionOf(request.verb), request.key ?? null, request.value ?? null, origin],
				}),
		);
		if (!injected.ok) return refuse(injected.error);
		const [frame] = injected.value;
		const outcome = outcomeOf(frame?.result);
		return outcome.ok
			? { ok: true, data: { text: `### Result\n${describe(request, outcome, origin, hide)}` } }
			: refuse(outcome.error);
	};
}
