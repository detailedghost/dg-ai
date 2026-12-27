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
	epoch?: string,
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
	const marked = epoch === undefined ? args : [...args, epoch];
	return Promise.all([
		api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			injectImmediately: true,
			func: pwExtDialogs as never,
			args: marked,
		}),
		api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			injectImmediately: true,
			func: pwExtNetwork as never,
			args: marked,
		}),
	]);
}

function unseal(api: DialogShimApi, tab: BrowserTab, tabId: number, epoch: string | undefined): Promise<unknown> {
	const send = (func: unknown, action: unknown) =>
		api.scripting
			.executeScript({
				target: { tabId },
				world: "MAIN",
				injectImmediately: true,
				func: func as never,
				args: [action, ...(epoch === undefined ? [] : [tab.url, tab.groupId, epoch])],
			})
			.catch(() => undefined);
	return Promise.all([send(pwExtNetwork, { kind: "unseal" }), ...(epoch === undefined ? [] : [send(pwExtDialogs, { kind: "read", markSeen: false })])]);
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

/** What the network hook of a tab may keep: sign-in headers when the tab's session approved the values of this site, and nothing from another epoch. */
export type CaptureRule = { seal: boolean; epoch?: string };
type CaptureRuleOf = (tab: BrowserTab) => Promise<CaptureRule>;

const ruleFor = (capture: CaptureRuleOf, tab: BrowserTab): Promise<CaptureRule> => capture(tab).catch(() => ({ seal: false }));

/** Makes each open agent tab whose site is no longer approved forget its sign-in headers and the dialog answer that the agent set at once; a page that it does not reach forgets them at its next use, by the epoch. */
export async function unsealTabs({ browserApi: api, storage, capture }: { browserApi: DialogShimApi; storage: AgentTabsStorage; capture: CaptureRuleOf }): Promise<void> {
	await Promise.all(
		(await shimmedTabs(storage)).map(async (tabId) => {
			const tab = await api.tabs.get(tabId).catch(() => undefined);
			if (!tab || !allowedPage(tab.url) || mailbox(tab.url)) return;
			const { seal, epoch } = await ruleFor(capture, tab);
			if (!seal) await atMost(RELEASE_DEADLINE_MS, unseal(api, tab, tabId, epoch));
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
	capture,
	step,
}: {
	browserApi: DialogShimApi;
	storage: AgentTabsStorage;
	tabId: number;
	regrouped: boolean;
	lock?: AgentTabsLock;
	capture: CaptureRuleOf;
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
		const { seal: sealed, epoch } = await ruleFor(capture, tab);
		const live = (await api.tabGroups.get(record.groupId).catch(() => undefined))?.color;
		await inject(api, tabId, [{ kind: "install", ...(sealed ? { seal: true } : {}) }, tab.url, tab.groupId], {
			name: ghostName(record),
			color: live ?? record.color,
			step: ghostStep(step?.(record.sessionId)),
		}, epoch);
		if (sealed) {
			const now = await ruleFor(capture, tab);
			if (!now.seal) await unseal(api, tab, tabId, now.epoch);
		}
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
	capture,
}: {
	browserApi: DialogShimApi;
	storage: AgentTabsStorage;
	lock?: AgentTabsLock;
	agentTabs: Pick<AgentTabs, "list" | "forget">;
	sessionId: string;
	keep?: boolean;
	deadlineMs?: number;
	capture: CaptureRuleOf;
}): Promise<void> {
	const rows = await agentTabs.list({ sessionId }).catch(() => []);
	await agentTabs.forget({ sessionId, keep });
	const tabIds = new Set([...rows.map((row) => row.tabId), ...(await shimmedTabs(storage))]);
	await Promise.all(
		[...tabIds].map((tabId) =>
			atMost(
				deadlineMs,
				syncDialogShim({ browserApi: api, storage, tabId, regrouped: true, capture, ...(lock ? { lock } : {}) }).catch(() => undefined),
			),
		),
	);
}
