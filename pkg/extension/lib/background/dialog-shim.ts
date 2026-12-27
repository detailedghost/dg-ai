import { createSerialQueue } from "@dg/common";
import { ghostName, ghostStep, pwExtGhost } from "@/lib/features/pw-ext-ghost";
import { type PwExtDialogAction, pwExtDialogs } from "@/lib/features/pw-ext-dialog-main";
import { pwExtNetwork } from "@/lib/features/pw-ext-network-main";
import {
	type AgentTabs,
	type AgentTabsLock,
	type AgentTabsStorage,
	type BrowserTab,
	lockedAgentRecords,
} from "./agent-tabs";
import { allowedPage, mailbox } from "./tab-guards";

/** The browser surface the dialog shim needs. */
export type DialogShimApi = {
	tabs: { get(tabId: number): Promise<BrowserTab> };
	tabGroups: { get(groupId: number): Promise<{ color?: string }> };
	scripting: {
		executeScript(details: {
			target: { tabId: number };
			world?: "MAIN";
			injectImmediately?: boolean;
			func: (...args: never[]) => unknown;
			args: unknown[];
		}): Promise<unknown>;
	};
};

const RELEASE_DEADLINE_MS = 2000;
const SHIMMED_KEY = "pwExtDialogShims";
const enqueue = createSerialQueue();

async function shimmedTabs(storage: AgentTabsStorage): Promise<number[]> {
	const stored = (await storage.session.get(SHIMMED_KEY))[SHIMMED_KEY];
	return Array.isArray(stored) ? stored.filter((id): id is number => typeof id === "number") : [];
}

/** Records in storage.session that a tab got the shim, so a later load removes it even after a worker restart. */
function noteDialogShim(storage: AgentTabsStorage, tabId: number): Promise<void> {
	return enqueue(async () => {
		const held = await shimmedTabs(storage);
		if (!held.includes(tabId)) await storage.session.set({ [SHIMMED_KEY]: [...held, tabId] });
	});
}

/** Forgets a closed tab. */
export function forgetDialogShim(storage: AgentTabsStorage, tabId: number): Promise<void> {
	return enqueue(async () => {
		const held = await shimmedTabs(storage);
		if (held.includes(tabId)) await storage.session.set({ [SHIMMED_KEY]: held.filter((id) => id !== tabId) });
	});
}

function inject(
	api: DialogShimApi,
	tabId: number,
	args: [PwExtDialogAction & { seal?: boolean }, string?, number?],
	agent?: { name: string; color: string; step: string },
) {
	void api.scripting
		.executeScript({
			target: { tabId },
			func: pwExtGhost as never,
			args:
				args[0].kind === "install" && agent
					? [true, agent.name, agent.color, ...(agent.step ? [agent.step] : [])]
					: [false],
		})
		.catch(() => undefined);
	return Promise.all([
		api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			injectImmediately: true,
			func: pwExtDialogs as never,
			args,
		}),
		api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			injectImmediately: true,
			func: pwExtNetwork as never,
			args,
		}),
	]);
}

function unseal(api: DialogShimApi, tabId: number): Promise<unknown> {
	return api.scripting
		.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true, func: pwExtNetwork as never, args: [{ kind: "unseal" }] })
		.catch(() => undefined);
}

function atMost(ms: number, work: Promise<unknown>): Promise<unknown> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		work,
		new Promise((resolve) => {
			timer = setTimeout(resolve, ms);
		}),
	]).finally(() => clearTimeout(timer));
}

/** Makes each open agent tab whose site is no longer approved forget its sign-in headers; a page that does not answer runs it later. */
export async function unsealTabs({ browserApi: api, storage, seal }: { browserApi: DialogShimApi; storage: AgentTabsStorage; seal: (tab: BrowserTab) => Promise<boolean> }): Promise<void> {
	await Promise.all(
		(await shimmedTabs(storage)).map(async (tabId) => {
			const tab = await api.tabs.get(tabId).catch(() => undefined);
			if (tab && allowedPage(tab.url) && !mailbox(tab.url) && !(await seal(tab).catch(() => false))) await atMost(RELEASE_DEADLINE_MS, unseal(api, tabId));
		}),
	);
}

/** Installs or removes the dialog shim, network hook and agent ghost on an agent tab. */
export async function syncDialogShim({
	browserApi: api,
	storage,
	tabId,
	regrouped,
	lock,
	seal,
	step,
}: {
	browserApi: DialogShimApi;
	storage: AgentTabsStorage;
	tabId: number;
	regrouped: boolean;
	lock?: AgentTabsLock;
	/** True when the tab's session approved this site, so the network hook may keep sign-in headers. */
	seal?: (tab: BrowserTab) => Promise<boolean>;
	/** The step shown for the session's request in flight. */
	step?: (sessionId: string) => string | undefined;
}): Promise<void> {
	const owned = async () => {
		const records = await lockedAgentRecords({ storage, ...(lock ? { lock } : {}) });
		const tab = await api.tabs.get(tabId);
		const record = tab.groupId !== undefined && tab.groupId >= 0 ? records.find((r) => r.groupId === tab.groupId) : undefined;
		return { tab, record };
	};
	const { tab, record } = await owned();
	if (tab.incognito || !allowedPage(tab.url) || mailbox(tab.url)) return;
	if (record) {
		await noteDialogShim(storage, tabId);
		const sealed = seal ? await seal(tab).catch(() => false) : false;
		const live = (await api.tabGroups.get(record.groupId).catch(() => undefined))?.color;
		await inject(api, tabId, [{ kind: "install", ...(sealed ? { seal: true } : {}) }, tab.url, tab.groupId], {
			name: ghostName(record),
			color: live ?? record.color,
			step: ghostStep(step?.(record.sessionId)),
		});
		if (sealed && seal && !(await seal(tab).catch(() => false))) await unseal(api, tabId);
		if ((await owned()).record) return;
	} else if (!regrouped && !(await shimmedTabs(storage)).includes(tabId)) return;
	await inject(api, tabId, [{ kind: "remove" }]);
}

/** Forgets a session's agent tabs and then syncs every tab it listed or that this worker shimmed, so each one that is no longer an agent tab gets its native dialogs back; each sync waits at most a short time. */
export async function forgetAgentTabsAndShims({
	browserApi: api,
	storage,
	lock,
	agentTabs,
	sessionId,
	keep = true,
	deadlineMs = RELEASE_DEADLINE_MS,
}: {
	browserApi: DialogShimApi;
	storage: AgentTabsStorage;
	lock?: AgentTabsLock;
	agentTabs: Pick<AgentTabs, "list" | "forget">;
	sessionId: string;
	keep?: boolean;
	deadlineMs?: number;
}): Promise<void> {
	const rows = await agentTabs.list({ sessionId }).catch(() => []);
	await agentTabs.forget({ sessionId, keep });
	const tabIds = new Set([...rows.map((row) => row.tabId), ...(await shimmedTabs(storage))]);
	await Promise.all(
		[...tabIds].map((tabId) =>
			atMost(
				deadlineMs,
				syncDialogShim({ browserApi: api, storage, tabId, regrouped: true, ...(lock ? { lock } : {}) }).catch(() => undefined),
			),
		),
	);
}
