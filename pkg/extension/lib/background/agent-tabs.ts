import { describeError } from "@dg/common";
import {
	ADOPT_TAB_CHANGED_ERROR,
	type AgentTabAdoptReply,
	type AgentTabsReply,
	BLOCKED_TAB_ERROR,
	MSG,
	PRIVATE_TAB_ERROR,
} from "@dg/pages/chat-messages";
import { browser } from "wxt/browser";
import { GROUP_COLORS, type GroupColor } from "@/lib/config";
import { createPairingStore } from "./pairing-store";
import { createSessionControl, ENDED_MESSAGE, readLocalByPrefix, stopExpired } from "./session-control";
import { isOwnPageSender } from "./popup-sender";
import { allowedPage, mailbox, siteOrigin } from "./tab-guards";

export type BrowserTab = {
	id?: number;
	windowId?: number;
	groupId?: number;
	url?: string;
	pendingUrl?: string;
	title?: string;
	active?: boolean;
	incognito?: boolean;
	discarded?: boolean;
	autoDiscardable?: boolean;
	lastAccessed?: number;
	/** The tab's viewport in CSS pixels, as the browser reports it. */
	width?: number;
	height?: number;
};

export type AgentTabsBrowserApi = {
	windows: {
		getLastFocused(options: { windowTypes: ["normal"] }): Promise<{
			id?: number;
			type?: string;
			incognito?: boolean;
		}>;
		get(windowId: number): Promise<{ incognito?: boolean; state?: string; focused?: boolean }>;
		create(props: {
			url: string;
			focused: boolean;
		}): Promise<{ tabs?: BrowserTab[] }>;
	};
	tabs: {
		create(props: {
			url: string;
			windowId: number;
			active: boolean;
		}): Promise<BrowserTab>;
		update(
			tabId: number,
			props: { url?: string; active?: boolean; autoDiscardable?: boolean },
		): Promise<BrowserTab>;
		remove(tabId: number): Promise<void>;
		group(options: {
			tabIds: number[];
			groupId?: number;
			createProperties?: { windowId: number };
		}): Promise<number>;
		ungroup(tabIds: number[]): Promise<void>;
		get(tabId: number): Promise<BrowserTab>;
		query(query: {
			groupId?: number;
			active?: boolean;
			windowId?: number;
		}): Promise<BrowserTab[]>;
	};
	tabGroups: {
		update(
			groupId: number,
			props: { title: string; color: GroupColor },
		): Promise<unknown>;
		get(groupId: number): Promise<{
			windowId: number;
			color?: GroupColor;
			title?: string;
		}>;
		query(query: { title: string }): Promise<Array<{ id: number }>>;
	};
};

export type AgentTabsStorage = {
	session: {
		get(keys: string | string[] | null): Promise<Record<string, unknown>>;
		set(items: Record<string, unknown>): Promise<void>;
		remove(keys: string | string[]): Promise<void>;
	};
	local?: {
		get(keys: string | string[] | null): Promise<Record<string, unknown>>;
		set(items: Record<string, unknown>): Promise<void>;
		remove(keys: string): Promise<void>;
		getKeys?(): Promise<string[]>;
	};
};

export type AgentTabsLock = {
	request<T>(name: string, callback: () => Promise<T>): Promise<T>;
};

export type AgentRecord = {
	sessionId: string;
	agentIdentity: string;
	groupId: number;
	title: string;
	color: GroupColor;
	selectedTabId?: number;
	lastActiveAt?: number;
	openedTabIds?: number[];
};

type SavedRecord = AgentRecord & { windowId?: number; groupTitle?: string };

type GroupBinding = { groupKey: string; groupLabel: string; closed?: true; secondary?: true };

type ParkedGroup = {
	groupKey: string;
	groupId: number;
	title: string;
	color: GroupColor;
	parkedAt?: number;
};

const PARKED_PREFIX = "agentGroupParked:";

/** Most parked groups kept; the oldest drops out first. */
export const MAX_PARKED_GROUPS = 50;

/** A parked group unused this long is closed by the daily prune. */
export const PARKED_GROUP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type ParkedGroupView = { groupKey: string; title: string; tabs: number; parkedAt: number };

export type AgentTab = {
	tabId: number;
	title: string;
	url: string;
	selected: boolean;
	active: boolean;
};

const RECORD_PREFIX = "agentTabs:";
const PERSIST_PREFIX = "agentTabsGroup:";
const GROUP_MOVE_GRACE_MS = 1000;
const tabGroupKey = (tabId: number) => `agentTabsOf:${tabId}`;

type TabOwner = { groupId: number; sessionIds: string[] };
const LOCK_NAME = "agentTabs";
const TITLE_IDENTITY_CHARS = 33;
const TITLE_SESSION_CHARS = 4;

export const MAX_AGENT_TABS = 200;

/** A tab change was canceled while it waited for the agent tab lock. */
export class AgentTabOpenCanceledError extends Error {
	constructor() {
		super("The request was canceled before it ran.");
	}
}

type Shared = { ended: Map<string, number>; closing: Set<number>; lastLeft: Map<number, { tabId: number; own: boolean; sessionIds: string[] }> };
const sharedByStorage = new WeakMap<object, Shared>();
const sharedOf = (storage: object | undefined): Shared => {
	const held = (storage && sharedByStorage.get(storage)) ?? { ended: new Map(), closing: new Set(), lastLeft: new Map() };
	if (storage) sharedByStorage.set(storage, held);
	return held;
};

export class AgentSessionEndedError extends Error {
	constructor() {
		super(ENDED_MESSAGE["last-tab"]);
	}
}

export class AgentGroupFullError extends Error {
	constructor() {
		super(`The agent tab group is full (${MAX_AGENT_TABS} tabs).`);
	}
}

const recordKey = (sessionId: string) => `${RECORD_PREFIX}${sessionId}`;
const persistKey = (sessionId: string) => `${PERSIST_PREFIX}${sessionId}`;
const BINDING_PREFIX = "agentGroupBinding:";
const bindingKey = (sessionId: string) => `${BINDING_PREFIX}${sessionId}`;
const parkedKey = (groupKey: string) => `${PARKED_PREFIX}${groupKey}`;

/** At most 40 characters, so the session suffix always survives. */
export function groupTitle({
	agentIdentity,
	sessionId,
}: {
	agentIdentity: string;
	sessionId: string;
}): string {
	return `${agentIdentity.slice(0, TITLE_IDENTITY_CHARS)} · ${sessionId.slice(0, TITLE_SESSION_CHARS)}`;
}

async function readRecords(storage: AgentTabsStorage): Promise<AgentRecord[]> {
	const stored = await storage.session.get(null);
	return Object.entries(stored)
		.filter(([key]) => key.startsWith(RECORD_PREFIX))
		.map(([, record]) => record as AgentRecord);
}

/** Agent records read under the agent tab lock, so an adopt in flight saves its record first. */
export function lockedAgentRecords({
	storage,
	lock = navigator.locks,
}: {
	storage: AgentTabsStorage;
	lock?: AgentTabsLock;
}): Promise<AgentRecord[]> {
	return lock.request(LOCK_NAME, () => readRecords(storage));
}

/** The session whose agent tab group has this id, if any. */
export async function agentSessionOfGroup({
	storage,
	groupId,
}: {
	storage: AgentTabsStorage;
	groupId: number;
}): Promise<string | undefined> {
	return (await readRecords(storage)).find((record) => record.groupId === groupId)?.sessionId;
}

/** Session ids that hold an agent tab group. */
export async function agentSessionIds({
	storage,
}: {
	storage: AgentTabsStorage;
}): Promise<Set<string>> {
	return new Set((await readRecords(storage)).map((record) => record.sessionId));
}

/** Chrome tab group ids that belong to an agent session. */
export async function agentGroupIds({
	storage,
}: {
	storage: AgentTabsStorage;
}): Promise<Set<number>> {
	return new Set((await readRecords(storage)).map((record) => record.groupId));
}

function withoutSelection(record: AgentRecord): AgentRecord {
	const next = { ...record };
	delete next.selectedTabId;
	return next;
}

function leastUsedColor(records: readonly AgentRecord[]): GroupColor {
	const uses = (color: GroupColor) =>
		records.filter((record) => record.color === color).length;
	return GROUP_COLORS.reduce((best, color) =>
		uses(color) < uses(best) ? color : best,
	);
}

export function createAgentTabs({
	browserApi: api,
	storage,
	lock = navigator.locks,
	busy = () => false,
	graceMs = 0,
	onGroupGone,
	refuse,
	now = () => Date.now(),
}: {
	browserApi: AgentTabsBrowserApi;
	storage: AgentTabsStorage;
	lock?: AgentTabsLock;
	busy?(agent: { sessionId: string }): boolean;
	graceMs?: number;
	onGroupGone?(sessionId: string): void;
	refuse?(sessionId: string): Promise<string | undefined>;
	now?: () => number;
}) {
	const recreated = new Map<number, () => void>();
	const locked = <T>(task: () => Promise<T>) => lock.request(LOCK_NAME, task);
	const { ended, closing: closingNow, lastLeft } = sharedOf(storage);
	const departures: number[] = [];
	const requireLive = (sessionId: string) => {
		const at = ended.get(sessionId);
		if (at === undefined) return;
		if (stopExpired(at)) ended.delete(sessionId);
		else throw new AgentSessionEndedError();
	};

	async function read(sessionId: string): Promise<AgentRecord | undefined> {
		const key = recordKey(sessionId);
		return (await storage.session.get(key))[key] as AgentRecord | undefined;
	}

	async function persist(record: AgentRecord): Promise<void> {
		const group = await api.tabGroups.get(record.groupId).catch(() => undefined);
		const saved: SavedRecord = {
			...withoutSelection(record),
			...(group ? { windowId: group.windowId, groupTitle: group.title } : {}),
		};
		await storage.local?.set({ [persistKey(record.sessionId)]: saved });
	}

	async function write(record: AgentRecord): Promise<void> {
		await storage.session.set({ [recordKey(record.sessionId)]: record });
		await persist(record);
		const ids = (await api.tabs.query({ groupId: record.groupId })).flatMap((tab) => (tab.id === undefined ? [] : [tab.id]));
		const owners = await storage.session.get(ids.map(tabGroupKey));
		const sessionIds = (await readRecords(storage)).filter((held) => held.groupId === record.groupId).map((held) => held.sessionId);
		const next: Record<string, TabOwner> = {};
		for (const tabId of ids) {
			const owner = owners[tabGroupKey(tabId)] as TabOwner | undefined;
			if (owner && owner.groupId !== record.groupId) lastLeft.set(owner.groupId, { tabId, own: false, sessionIds: owner.sessionIds });
			next[tabGroupKey(tabId)] = { groupId: record.groupId, sessionIds };
		}
		await storage.session.set(next);
	}

	async function persisted(): Promise<SavedRecord[]> {
		return (await readLocalByPrefix(storage.local, PERSIST_PREFIX)).map(([, record]) => record as SavedRecord);
	}

	async function drop(sessionId: string): Promise<void> {
		await storage.session.remove(recordKey(sessionId));
		await storage.local?.remove(persistKey(sessionId));
	}

	async function readBinding(sessionId: string): Promise<GroupBinding | undefined> {
		const key = bindingKey(sessionId);
		return (await storage.session.get(key))[key] as GroupBinding | undefined;
	}

	async function joinsLiveKey(sessionId: string, groupKey: string): Promise<boolean> {
		const stored = await storage.session.get(null);
		return Object.entries(stored).some(
			([key, value]) =>
				key.startsWith(BINDING_PREFIX) &&
				key !== bindingKey(sessionId) &&
				(value as GroupBinding).groupKey === groupKey &&
				(value as GroupBinding).secondary !== true &&
				(value as GroupBinding).closed !== true,
		);
	}

	function isPrimary(binding: GroupBinding): boolean {
		return binding.secondary !== true;
	}

	async function promoteSecondary(endedSessionId: string, groupKey: string): Promise<void> {
		if (await joinsLiveKey(endedSessionId, groupKey)) return;
		const stored = await storage.session.get(null);
		const candidates = Object.entries(stored).filter(
			([key, value]) =>
				key.startsWith(BINDING_PREFIX) &&
				key !== bindingKey(endedSessionId) &&
				(value as GroupBinding).groupKey === groupKey &&
				(value as GroupBinding).secondary === true &&
				(value as GroupBinding).closed !== true,
		);
		const owned = await Promise.all(
			candidates.map(async ([key]) => (await read(key.slice(BINDING_PREFIX.length))) !== undefined),
		);
		const next = candidates[Math.max(0, owned.indexOf(true))];
		if (!next) return;
		const { secondary: _secondary, ...promoted } = next[1] as GroupBinding;
		await storage.session.set({ [next[0]]: promoted });
	}

	async function readParked(groupKey: string): Promise<ParkedGroup | undefined> {
		const key = parkedKey(groupKey);
		return ((await storage.local?.get(key)) ?? {})[key] as ParkedGroup | undefined;
	}

	async function labelTitle(label: string, sessionId: string): Promise<string> {
		const titles = new Set(
			(await readRecords(storage))
				.filter((other) => other.sessionId !== sessionId)
				.map((other) => other.title),
		);
		if (!titles.has(label)) return label;
		let n = 2;
		while (titles.has(`${label} · ${n}`)) n++;
		return `${label} · ${n}`;
	}

	async function parkedGroups(): Promise<ParkedGroup[]> {
		return (await readLocalByPrefix(storage.local, PARKED_PREFIX)).map(([, parked]) => parked as ParkedGroup);
	}

	async function park(
		record: AgentRecord | undefined,
		binding: GroupBinding | undefined,
	): Promise<void> {
		if (!record || !binding || !isPrimary(binding)) return;
		if ((await liveGroupWindow(record)) === undefined) return;
		const parked: ParkedGroup = {
			groupKey: binding.groupKey,
			groupId: record.groupId,
			title: record.title,
			color: record.color,
			parkedAt: now(),
		};
		await storage.local?.set({ [parkedKey(binding.groupKey)]: parked });
		const oldest = (await parkedGroups())
			.filter((other) => other.groupKey !== binding.groupKey)
			.sort((a, b) => (b.parkedAt ?? 0) - (a.parkedAt ?? 0))
			.slice(MAX_PARKED_GROUPS - 1);
		for (const stale of oldest) await storage.local?.remove(parkedKey(stale.groupKey));
	}

	async function removeGroupTabs(
		groupId: number,
		opened?: readonly number[],
	): Promise<{ closed: number; released: number }> {
		let closed = 0;
		const give: number[] = [];
		for (const tab of await api.tabs.query({ groupId })) {
			if (tab.id === undefined) continue;
			if (opened && !opened.includes(tab.id)) give.push(tab.id);
			else {
				closingNow.add(tab.id);
				if (!(await api.tabs.remove(tab.id).then(() => true, () => false))) {
					closingNow.delete(tab.id);
					continue;
				}
				closed++;
			}
		}
		const released = give.length && (await api.tabs.ungroup(give).then(() => true, () => false)) ? give.length : 0;
		return { closed, released };
	}

	async function closeSessionGroup(
		sessionId: string,
	): Promise<{ closed: number; released: number; groupKey?: string }> {
		const [record, binding] = await Promise.all([read(sessionId), readBinding(sessionId)]);
		if (binding) await storage.session.set({ [bindingKey(sessionId)]: { ...binding, closed: true } });
		const { closed, released } = record
			? await removeGroupTabs(record.groupId, record.openedTabIds ?? [])
			: { closed: 0, released: 0 };
		if (record) await drop(sessionId);
		if (!binding || !isPrimary(binding)) return { closed, released };
		await promoteSecondary(sessionId, binding.groupKey);
		return { closed, released, groupKey: binding.groupKey };
	}

	async function stamp(record: AgentRecord): Promise<void> {
		await storage.session.set({ [recordKey(record.sessionId)]: { ...record, lastActiveAt: now() } });
	}

	async function freeParkedGroupId(
		parked: ParkedGroup,
		taken?: Promise<Set<number>>,
	): Promise<number | "taken" | undefined> {
		const group = await api.tabGroups.get(parked.groupId).catch(() => undefined);
		if (group?.title !== parked.title) return undefined;
		return (await (taken ?? agentGroupIds({ storage }))).has(parked.groupId) ? "taken" : parked.groupId;
	}

	async function closeParkedGroup(parked: ParkedGroup): Promise<{ closed: number; removed: boolean }> {
		const groupId = await freeParkedGroupId(parked);
		const closed = typeof groupId === "number" ? (await removeGroupTabs(groupId)).closed : 0;
		await storage.local?.remove(parkedKey(parked.groupKey));
		return { closed, removed: groupId !== "taken" };
	}

	async function inNormalWindow(groupId: number): Promise<boolean> {
		const group = await api.tabGroups.get(groupId).catch(() => undefined);
		if (!group) return false;
		const window = await api.windows.get(group.windowId).catch(() => undefined);
		return window !== undefined && !window.incognito;
	}

	async function parkedGroupId(parked: ParkedGroup): Promise<number | undefined> {
		const group = await api.tabGroups.get(parked.groupId).catch(() => undefined);
		if (group) return group.title === parked.title ? parked.groupId : undefined;
		const others = await parkedGroups();
		if (others.some((other) => other.groupKey !== parked.groupKey && other.title === parked.title)) return undefined;
		const taken = await agentGroupIds({ storage });
		const matches = await api.tabGroups.query({ title: parked.title }).catch(() => []);
		const free: number[] = [];
		for (const match of matches)
			if (!taken.has(match.id) && (await inNormalWindow(match.id))) free.push(match.id);
		return free.length === 1 ? free[0] : undefined;
	}

	async function savedGroup(
		sessionId: string,
	): Promise<{ record: AgentRecord; tabIds: number[] } | undefined> {
		const taken = await agentGroupIds({ storage });
		const key = persistKey(sessionId);
		const saved = ((await storage.local?.get(key)) ?? {})[key] as
			| SavedRecord
			| undefined;
		if (!saved) return undefined;
		const group = await api.tabGroups.get(saved.groupId).catch(() => undefined);
		const tabs = group ? await api.tabs.query({ groupId: saved.groupId }) : [];
		const tabIds = tabs.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]));
		if (
			taken.has(saved.groupId) ||
			(await liveGroupWindow(saved)) === undefined ||
			group?.windowId !== saved.windowId ||
			group?.title !== saved.groupTitle
		) {
			await storage.local?.remove(key);
			return undefined;
		}
		const { windowId: _window, groupTitle: _title, ...kept } = saved;
		return { record: { ...kept, lastActiveAt: now() }, tabIds };
	}

	async function recover(sessionId: string) {
		const saved = await savedGroup(sessionId);
		if (saved) await write(saved.record);
		return saved;
	}

	async function rows(record: AgentRecord): Promise<AgentTab[]> {
		const tabs = await api.tabs.query({ groupId: record.groupId });
		return tabs.flatMap((tab) =>
			tab.id === undefined || tab.incognito
				? []
				: [
						{
							tabId: tab.id,
							title: tab.title ?? "",
							url: tab.url || tab.pendingUrl || "",
							selected: tab.id === record.selectedTabId,
							active: tab.active ?? false,
						},
					],
		);
	}

	async function inGroup(record: AgentRecord, tabId: number): Promise<boolean> {
		const tab = await api.tabs.get(tabId).catch(() => undefined);
		return tab?.groupId === record.groupId;
	}

	async function requireInGroup(
		record: AgentRecord,
		tabId: number,
	): Promise<void> {
		if (!(await inGroup(record, tabId)))
			throw new Error(`Tab ${tabId} is not in this agent's tab group.`);
	}

	async function liveGroupWindow(
		record: AgentRecord | undefined,
	): Promise<number | undefined> {
		if (!record) return undefined;
		const group = await api.tabGroups.get(record.groupId).catch(() => undefined);
		if (!group) return undefined;
		const window = await api.windows.get(group.windowId).catch(() => undefined);
		return window && !window.incognito ? group.windowId : undefined;
	}

	async function normalWindow(): Promise<number | undefined> {
		const window = await api.windows
			.getLastFocused({ windowTypes: ["normal"] })
			.catch(() => undefined);
		return window?.type === "normal" && !window.incognito
			? window.id
			: undefined;
	}

	async function createTab(url: string, windowId: number | undefined) {
		if (windowId !== undefined)
			return api.tabs.create({ url, windowId, active: false });
		const [first] = (await api.windows.create({ url, focused: false })).tabs ?? [];
		if (!first) throw new Error("The browser opened no tab.");
		return first;
	}

	async function joinGroup({
		record,
		groupWindow,
		sessionId,
		agentIdentity,
		tabId,
		windowId,
	}: {
		record: AgentRecord | undefined;
		groupWindow: number | undefined;
		sessionId: string;
		agentIdentity: string;
		tabId: number;
		windowId: number | undefined;
	}): Promise<AgentRecord> {
		if (record && groupWindow !== undefined) {
			await api.tabs.group({ groupId: record.groupId, tabIds: [tabId] });
			return record;
		}
		const groupId = await api.tabs.group({
			tabIds: [tabId],
			...(windowId === undefined ? {} : { createProperties: { windowId } }),
		});
		const binding = await readBinding(sessionId);
		const title = binding
			? await labelTitle(binding.groupLabel, sessionId)
			: groupTitle({ agentIdentity, sessionId });
		const color =
			record?.color ??
			leastUsedColor(
				(await readRecords(storage)).filter(
					(other) => other.sessionId !== sessionId,
				),
			);
		await api.tabGroups.update(groupId, { title, color });
		return { sessionId, agentIdentity, groupId, title, color };
	}

	async function requireShownTab({ tabId, origin }: { tabId: number; origin: string | undefined }): Promise<void> {
		if (origin === undefined) return;
		const tab = await api.tabs.get(tabId).catch(() => undefined);
		const urls = [tab?.url, tab?.pendingUrl || tab?.url];
		if (!tab?.active || urls.some((url) => !allowedPage(url) || siteOrigin(url) !== origin))
			throw new Error(ADOPT_TAB_CHANGED_ERROR);
	}

	return {
		open({
			sessionId,
			agentIdentity,
			url,
			canceled,
		}: {
			sessionId: string;
			agentIdentity: string;
			url: string;
			/** Checked inside the lock; a true answer opens nothing, or closes the tab that was just made. */
			canceled?: () => boolean;
		}): Promise<{ tabId: number; recoveredTabIds: number[] }> {
			return locked(async () => {
				requireLive(sessionId);
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				const existing = await read(sessionId);
				const recovered = existing ? undefined : await recover(sessionId);
				const record = existing ?? recovered?.record;
				const groupWindow = await liveGroupWindow(record);
				if (
					record &&
					groupWindow !== undefined &&
					(await api.tabs.query({ groupId: record.groupId })).length >=
						MAX_AGENT_TABS
				)
					throw new AgentGroupFullError();
				const windowId = groupWindow ?? (await normalWindow());
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				const tab = await createTab(url, windowId);
				const tabId = tab.id;
				if (tabId === undefined) throw new Error("The browser opened no tab.");
				try {
					if (canceled?.()) throw new AgentTabOpenCanceledError();
					await api.tabs.update(tabId, { autoDiscardable: false });
					if (canceled?.()) throw new AgentTabOpenCanceledError();
					const joined = await joinGroup({
						record,
						groupWindow,
						sessionId,
						agentIdentity,
						tabId,
						windowId: tab.windowId,
					});
					if (canceled?.()) throw new AgentTabOpenCanceledError();
					await write({
						...joined,
						lastActiveAt: now(),
						openedTabIds: [...new Set([...(joined.openedTabIds ?? []), tabId])],
					});
					return { tabId, recoveredTabIds: recovered?.tabIds ?? [] };
				} catch (error) {
					closingNow.add(tabId);
					await api.tabs.remove(tabId).catch(() => closingNow.delete(tabId));
					throw error;
				}
			});
		},

		adopt({
			sessionId,
			agentIdentity,
			tabId,
			origin,
		}: {
			sessionId: string;
			agentIdentity: string;
			tabId: number;
			/** The site the person saw; the tab must still be active and on it. */
			origin?: string;
		}): Promise<{ recoveredTabIds: number[] }> {
			return locked(async () => {
				requireLive(sessionId);
				const refusal = await refuse?.(sessionId);
				if (refusal) throw new Error(refusal);
				const tab = await api.tabs.get(tabId).catch(() => undefined);
				if (!tab) throw new Error("tab not found");
				if (tab.incognito) throw new Error(PRIVATE_TAB_ERROR);
				if (!allowedPage(tab.url) || mailbox(tab.url))
					throw new Error(BLOCKED_TAB_ERROR);
				const records = await readRecords(storage);
				const found = records.find((other) => other.sessionId === sessionId);
				const recovered = found ? undefined : await savedGroup(sessionId);
				const record = found ?? recovered?.record;
				const recoveredTabIds = recovered?.tabIds ?? [];
				if (record && tab.groupId === record.groupId) {
					await requireShownTab({ tabId, origin });
					await write({ ...record, selectedTabId: tabId, lastActiveAt: now() });
					return { recoveredTabIds };
				}
				const owner = records.find(
					(other) => other.groupId === tab.groupId && other.sessionId !== sessionId,
				);
				if (owner && busy({ sessionId: owner.sessionId }))
					throw new Error(`${owner.agentIdentity} is using this tab`);
				const groupWindow = await liveGroupWindow(record);
				if (
					record &&
					groupWindow !== undefined &&
					(await api.tabs.query({ groupId: record.groupId })).length >=
						MAX_AGENT_TABS
				)
					throw new AgentGroupFullError();
				await requireShownTab({ tabId, origin });
				const joined = await joinGroup({
					record,
					groupWindow,
					sessionId,
					agentIdentity,
					tabId,
					windowId: tab.windowId,
				});
				await write({
					...joined,
					selectedTabId: tabId,
					lastActiveAt: now(),
				});
				if (owner?.selectedTabId === tabId) {
					const last = (await rows(owner)).at(-1);
					await write(
						last
							? { ...owner, selectedTabId: last.tabId }
							: withoutSelection(owner),
					);
				}
				return { recoveredTabIds };
			});
		},

		async groups(): Promise<AgentTabsReply["groups"]> {
			return Promise.all(
				(await readRecords(storage)).map(async (record) => {
					const group = await api.tabGroups
						.get(record.groupId)
						.catch(() => undefined);
					return {
						sessionId: record.sessionId,
						color: group?.color ?? record.color,
						tabs: group ? await rows(record) : [],
					};
				}),
			);
		},

		async list({ sessionId }: { sessionId: string }): Promise<AgentTab[]> {
			const record = await read(sessionId);
			return record ? rows(record) : [];
		},

		selected({ sessionId }: { sessionId: string }): Promise<AgentTab | undefined> {
			return locked(async () => {
				const record = await read(sessionId);
				if (record?.selectedTabId === undefined) return undefined;
				const tab = await api.tabs
					.get(record.selectedTabId)
					.catch(() => undefined);
				if (tab?.groupId !== record.groupId) {
					await write(withoutSelection(record));
					return undefined;
				}
				return {
					tabId: record.selectedTabId,
					title: tab.title ?? "",
					url: tab.url ?? "",
					selected: true,
					active: tab.active ?? false,
				};
			});
		},

		select({
			sessionId,
			tabId,
			canceled,
		}: {
			sessionId: string;
			tabId: number;
			/** Checked inside the lock; a true answer changes nothing. */
			canceled?: () => boolean;
		}): Promise<void> {
			return locked(async () => {
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				const record = await read(sessionId);
				if (!record) throw new Error("This session has no agent tab group.");
				await requireInGroup(record, tabId);
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				await write({ ...record, selectedTabId: tabId });
			});
		},

		close({
			sessionId,
			tabId,
			canceled,
		}: {
			sessionId: string;
			tabId?: number;
			/** Checked inside the lock; a true answer closes nothing. */
			canceled?: () => boolean;
		}): Promise<{ selectedTabId?: number }> {
			return locked(async () => {
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				const record = await read(sessionId);
				const closing = tabId ?? record?.selectedTabId;
				if (!record || closing === undefined)
					throw new Error("This agent has no tab to close.");
				await requireInGroup(record, closing);
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				closingNow.add(closing);
				await api.tabs.remove(closing).catch((error: unknown) => {
					closingNow.delete(closing);
					throw error;
				});
				if (closing !== record.selectedTabId) return {};
				const last = (await rows(record)).at(-1);
				if (!last) {
					await write(withoutSelection(record));
					return {};
				}
				await write({ ...record, selectedTabId: last.tabId });
				return { selectedTabId: last.tabId };
			});
		},

		async owns({
			sessionId,
			tabId,
		}: {
			sessionId: string;
			tabId: number;
		}): Promise<boolean> {
			const record = await read(sessionId);
			return record ? inGroup(record, tabId) : false;
		},

		/** keep false hands the group back to the person, as a Stop does, instead of parking it. */
		forget({ sessionId, keep = true }: { sessionId: string; keep?: boolean }): Promise<void> {
			return locked(async () => {
				const [[record, binding]] = await Promise.all([
					Promise.all([read(sessionId), readBinding(sessionId)]),
					drop(sessionId),
				]);
				await storage.session.remove(bindingKey(sessionId));
				if (record) {
					lastLeft.delete(record.groupId);
					const tabs = await api.tabs.query({ groupId: record.groupId });
					await storage.session.remove(tabs.flatMap((tab) => (tab.id === undefined ? [] : [tabGroupKey(tab.id)])));
				}
				if (keep) await park(record, binding);
				if (binding && !binding.closed && isPrimary(binding)) await promoteSecondary(sessionId, binding.groupKey);
			});
		},

		/** Binds a session to its group key and adopts the key's parked group; returns the adopted tab ids. */
		bind({
			sessionId,
			agentIdentity,
			groupKey,
			groupLabel,
		}: {
			sessionId: string;
			agentIdentity: string;
			groupKey: string;
			groupLabel: string;
		}): Promise<number[]> {
			return locked(async () => {
				requireLive(sessionId);
				const previous = await readBinding(sessionId);
				const secondary =
					previous?.groupKey === groupKey ? previous.secondary === true : await joinsLiveKey(sessionId, groupKey);
				await storage.session.set({
					[bindingKey(sessionId)]: { groupKey, groupLabel, ...(secondary ? { secondary: true as const } : {}) },
				});
				const existing = await read(sessionId);
				if (existing) {
					if (previous && previous.groupLabel !== groupLabel && existing.title === previous.groupLabel) {
						const title = await labelTitle(groupLabel, sessionId);
						const renamed = await api.tabGroups.update(existing.groupId, { title, color: existing.color }).then(() => true, () => false);
						if (renamed) await write({ ...existing, title });
					}
					return [];
				}
				const parked = await readParked(groupKey);
				if (!parked) return [];
				if (secondary && (await joinsLiveKey(sessionId, groupKey))) return [];
				const groupId = await parkedGroupId(parked);
				if (groupId === undefined) {
					await storage.local?.remove(parkedKey(groupKey));
					return [];
				}
				const title = await labelTitle(groupLabel, sessionId);
				const record: AgentRecord = {
					sessionId,
					agentIdentity,
					groupId,
					title,
					color: parked.color,
				};
				await api.tabGroups.update(groupId, { title, color: parked.color });
				await write(record);
				await storage.local?.remove(parkedKey(groupKey));
				if (secondary) await storage.session.set({ [bindingKey(sessionId)]: { groupKey, groupLabel } });
				return (await rows(record)).map((tab) => tab.tabId);
			});
		},

		/** Closes the tabs the agent opened, ungroups every other tab, and marks the key closed, so no sites are kept for it. */
		closeGroup({
			sessionId,
		}: {
			sessionId: string;
		}): Promise<{ closed: number; released: number; groupKey?: string }> {
			return locked(() => closeSessionGroup(sessionId));
		},

		/** Closes every group idle for idleMs or more, skipping busy sessions; returns the keys whose sites may go, each with the session that held it. */
		closeIdle({ idleMs }: { idleMs: number }): Promise<{ groupKey: string; sessionId: string }[]> {
			return locked(async () => {
				const keys: { groupKey: string; sessionId: string }[] = [];
				for (const record of await readRecords(storage)) {
					if (busy({ sessionId: record.sessionId })) continue;
					if (record.lastActiveAt === undefined || !Number.isFinite(record.lastActiveAt)) {
						await stamp(record);
						continue;
					}
					if (now() - record.lastActiveAt < idleMs) continue;
					const { groupKey } = await closeSessionGroup(record.sessionId);
					if (groupKey !== undefined) keys.push({ groupKey, sessionId: record.sessionId });
				}
				return keys;
			});
		},

		/** Marks the session active now; an agent verb calls this. */
		touch({ sessionId }: { sessionId: string }): Promise<void> {
			return locked(async () => {
				const record = await read(sessionId);
				if (record) await stamp(record);
			});
		},

		/** Marks the session that owns the group active now; a person's tab activity calls this. */
		touchGroup({ groupId }: { groupId: number }): Promise<void> {
			return locked(async () => {
				for (const record of await readRecords(storage)) if (record.groupId === groupId) await stamp(record);
			});
		},

		/** Closes parked groups unused for longer than PARKED_GROUP_TTL_MS; returns the keys whose sites may go. */
		pruneParked(): Promise<string[]> {
			return locked(async () => {
				const pruned: string[] = [];
				for (const parked of await parkedGroups()) {
					if (parked.parkedAt === undefined || !Number.isFinite(parked.parkedAt)) {
						await storage.local?.set({ [parkedKey(parked.groupKey)]: { ...parked, parkedAt: now() } });
						continue;
					}
					if (now() - parked.parkedAt <= PARKED_GROUP_TTL_MS) continue;
					const outcome = await closeParkedGroup(parked).catch(() => undefined);
					if (outcome?.removed) pruned.push(parked.groupKey);
				}
				return pruned;
			});
		},

		async listParked(): Promise<ParkedGroupView[]> {
			let taken: Promise<Set<number>> | undefined;
			return Promise.all(
				(await parkedGroups()).map(async (parked) => {
					if (!taken) {
						taken = agentGroupIds({ storage });
						taken.catch(() => undefined);
					}
					const groupId = await freeParkedGroupId(parked, taken);
					return {
						groupKey: parked.groupKey,
						title: parked.title,
						tabs: typeof groupId === "number" ? (await api.tabs.query({ groupId })).length : 0,
						parkedAt: Number.isFinite(parked.parkedAt) ? (parked.parkedAt as number) : now(),
					};
				}),
			);
		},

		/** Closes one parked group; removed is false when a live session holds it, so its sites stay. */
		closeParked({
			groupKey,
			canceled,
		}: {
			groupKey: string;
			canceled?: () => boolean;
		}): Promise<{ closed: number; removed: boolean }> {
			return locked(async () => {
				if (canceled?.()) throw new AgentTabOpenCanceledError();
				const parked = await readParked(groupKey);
				return parked ? closeParkedGroup(parked) : { closed: 0, removed: false };
			});
		},

		/** The group key whose kept sites this session may write: none for a second group of the key. */
		async primaryGroupKeyOf(sessionId: string): Promise<string | undefined> {
			const [record, binding] = await Promise.all([read(sessionId), readBinding(sessionId)]);
			if (!binding || binding.closed) return undefined;
			return isPrimary(binding) ? binding.groupKey : undefined;
		},

		tabRemoved({ tabId }: { tabId: number }): Promise<void> {
			return locked(async () => {
				for (const record of await readRecords(storage))
					if (record.selectedTabId === tabId) await write(withoutSelection(record));
			});
		},

		restore({ paired }: { paired?: ReadonlySet<string> } = {}): Promise<number[]> {
			return locked(async () => {
				const tabIds: number[] = [];
				const known = new Set((await readRecords(storage)).map((r) => r.sessionId));
				for (const record of await persisted()) {
					if (known.has(record.sessionId)) continue;
					if (paired && !paired.has(record.sessionId)) {
						await storage.local?.remove(persistKey(record.sessionId));
						continue;
					}
					const recovered = await recover(record.sessionId);
					if (recovered) tabIds.push(...recovered.tabIds);
				}
				return tabIds;
			});
		},

		groupChanged({ groupId }: { groupId: number }): Promise<void> {
			return locked(async () => {
				for (const record of await readRecords(storage))
					if (record.groupId === groupId) await persist(record);
			});
		},

		clearAll(): Promise<void> {
			return locked(async () => {
				for (const record of await readRecords(storage))
					await drop(record.sessionId);
				for (const record of await persisted())
					await storage.local?.remove(persistKey(record.sessionId));
			});
		},

		tabMoved({ tabId, groupId }: { tabId: number; groupId: number }): Promise<void> {
			departures.push(tabId);
			if (departures.length > 8) departures.shift();
			return locked(async () => {
				const own = groupId < 0 && closingNow.delete(tabId);
				const key = tabGroupKey(tabId);
				const before = (await storage.session.get(key))[key] as TabOwner | undefined;
				if (before?.groupId === groupId) return;
				const records = await readRecords(storage);
				if (before) {
					lastLeft.set(before.groupId, {
						tabId,
						own,
						sessionIds: before.sessionIds.filter((sessionId) => records.some((record) => record.sessionId === sessionId)),
					});
				}
				const sessionIds = records.filter((record) => record.groupId === groupId).map((record) => record.sessionId);
				if (groupId >= 0 && sessionIds.length > 0) {
					lastLeft.delete(groupId);
					await storage.session.set({ [key]: { groupId, sessionIds } satisfies TabOwner });
				} else await storage.session.remove(key);
			});
		},

		tabReplaced({ addedTabId, removedTabId }: { addedTabId: number; removedTabId: number }): Promise<void> {
			return locked(async () => {
				const held = (await storage.session.get(tabGroupKey(removedTabId)))[tabGroupKey(removedTabId)];
				if (!held) return;
				await storage.session.remove(tabGroupKey(removedTabId));
				await storage.session.set({ [tabGroupKey(addedTabId)]: held });
			});
		},

		async groupRemoved({ groupId }: { groupId: number }): Promise<void> {
			const observed = api.tabs.query({ groupId });
			const departed = new Map(departures.map((id) => [id, api.tabs.get(id).then(() => true, () => false)]));
			const sessionsEnded = async (): Promise<string[]> => {
				const last = lastLeft.get(groupId);
				const members = await observed;
				if (!last) return [];
				const exists = await (departed.get(last.tabId) ?? api.tabs.get(last.tabId).then(() => true, () => false));
				if (exists || members.length > 0) return [];
				return last.own ? [] : last.sessionIds;
			};
			const settle = (back: boolean) =>
				locked(async () => {
					for (const record of await readRecords(storage))
						if (record.groupId === groupId)
							await (back ? persist(record) : drop(record.sessionId));
				});
			let gone: string[] = [];
			const decide = () =>
				locked(async () => {
					gone = await sessionsEnded();
					for (const sessionId of gone) {
						ended.set(sessionId, Date.now());
						onGroupGone?.(sessionId);
					}
					return (await readRecords(storage)).some((record) => record.groupId === groupId);
				});
			if (graceMs <= 0) {
				await decide();
				await settle(false);
				lastLeft.delete(groupId);
				return;
			}
			const returned = new Promise<boolean>((resolve) => {
				const timer = setTimeout(() => resolve(false), graceMs);
				recreated.set(groupId, () => {
					clearTimeout(timer);
					resolve(true);
				});
			});
			const held = await decide();
			const back = held && gone.length === 0 ? await returned : false;
			recreated.delete(groupId);
			if (held) await settle(back);
			if (!back) lastLeft.delete(groupId);
		},

		groupCreated({ groupId }: { groupId: number }): void {
			recreated.get(groupId)?.();
		},
	};
}

export type AgentTabs = ReturnType<typeof createAgentTabs>;

function adoptRequest(message: unknown) {
	const { sessionId, agentIdentity, tabId, origin } = message as Record<string, unknown>;
	return typeof sessionId === "string" &&
		typeof agentIdentity === "string" &&
		typeof tabId === "number" &&
		(origin === undefined || typeof origin === "string")
		? { sessionId, agentIdentity, tabId, origin }
		: undefined;
}

/** Keep agent records in step with the browser and answer the popup's tab requests. */
export function registerAgentTabs({
	busy,
	onAdopted,
	onGroupGone,
}: {
	busy?(agent: { sessionId: string }): boolean;
	onAdopted?(tabId: number): void;
	onGroupGone?(sessionId: string): void;
} = {}): void {
	const storage = browser.storage as unknown as AgentTabsStorage;
	const control = createSessionControl({ storage });
	const agentTabs = createAgentTabs({
		browserApi: browser as unknown as AgentTabsBrowserApi,
		storage,
		busy,
		onGroupGone,
		refuse: async (sessionId) =>
			(await control.stopped(sessionId)) ? ENDED_MESSAGE[await control.endedBy(sessionId)] : undefined,
		graceMs: GROUP_MOVE_GRACE_MS,
	});
	const pairings = createPairingStore({ storage: browser.storage });

	async function answer(
		message: { type: unknown },
		sender: { id?: string; tab?: unknown; url?: string },
	): Promise<AgentTabsReply | AgentTabAdoptReply> {
		try {
			const settingsPage = isOwnPageSender(sender, browser.runtime.id, browser.runtime.getURL("/options.html"));
			const listing = message.type === MSG.agentTabsRequest;
			if (sender.id !== browser.runtime.id || (sender.tab !== undefined && !(listing && settingsPage)))
				return { ok: false, error: "not allowed" };
			if (listing) {
				if ((message as { groupsOnly?: unknown }).groupsOnly === true) return { groups: await agentTabs.groups() };
				const paired = await pairings.list();
				const ended = (await Promise.all(paired.map(async ({ sessionId }) => ((await control.stopped(sessionId)) ? [sessionId] : [])))).flat();
				return { groups: await agentTabs.groups(), parked: await agentTabs.listParked(), ended };
			}
			const request = adoptRequest(message);
			if (!request) return { ok: false, error: "invalid request" };
			const held = (await pairings.list()).find(
				({ sessionId }) => sessionId === request.sessionId,
			);
			if (!held) return { ok: false, error: "this agent is not paired" };
			const { recoveredTabIds } = await agentTabs.adopt({
				...request,
				agentIdentity: held.agentIdentity,
			});
			for (const tabId of new Set([request.tabId, ...recoveredTabIds]))
				onAdopted?.(tabId);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: describeError(error) };
		}
	}

	browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
		const type = (message as { type?: unknown } | null | undefined)?.type;
		if (type !== MSG.agentTabsRequest && type !== MSG.agentTabAdopt)
			return undefined;
		void answer(message as { type: unknown }, sender).then(sendResponse);
		return true;
	});

	const logCleanupFailure = (error: unknown) =>
		console.warn("[dg-ai-extension] agent tab cleanup failed", error);

	browser.tabs.onRemoved.addListener(
		(tabId) => void agentTabs.tabRemoved({ tabId }).catch(logCleanupFailure),
	);

	const userActive = (groupId: number | undefined) => {
		if (groupId !== undefined && groupId >= 0)
			void agentTabs.touchGroup({ groupId }).catch(logCleanupFailure);
	};
	browser.tabs.onActivated.addListener(
		({ tabId }) => void browser.tabs.get(tabId).then((tab) => userActive(tab.groupId), logCleanupFailure),
	);
	browser.tabs.onCreated.addListener((tab) => {
		if (tab.id !== undefined && tab.groupId !== undefined && tab.groupId >= 0)
			void agentTabs.tabMoved({ tabId: tab.id, groupId: tab.groupId }).catch(logCleanupFailure);
	});
	browser.tabs.onReplaced.addListener(
		(addedTabId, removedTabId) => void agentTabs.tabReplaced({ addedTabId, removedTabId }).catch(logCleanupFailure),
	);
	browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
		if (changeInfo.groupId !== undefined) void agentTabs.tabMoved({ tabId, groupId: changeInfo.groupId }).catch(logCleanupFailure);
		if (changeInfo.url !== undefined || changeInfo.status !== undefined) userActive(tab.groupId);
	});

	browser.runtime.onStartup.addListener(
		() => void agentTabs.clearAll().catch(logCleanupFailure),
	);

	void pairings
		.list()
		.then((held) =>
			agentTabs.restore({ paired: new Set(held.map((h) => h.sessionId)) }),
		)
		.then((tabIds) => tabIds.forEach((tabId) => onAdopted?.(tabId)))
		.catch(logCleanupFailure);

	const groupChanged = (group: { id: number }) =>
		void agentTabs.groupChanged({ groupId: group.id }).catch(logCleanupFailure);
	browser.tabGroups.onUpdated.addListener(groupChanged);
	browser.tabGroups.onMoved.addListener(groupChanged);

	browser.tabGroups.onCreated.addListener((group) =>
		agentTabs.groupCreated({ groupId: group.id }),
	);

	browser.tabGroups.onRemoved.addListener(
		(group) =>
			void agentTabs
				.groupRemoved({ groupId: group.id })
				.catch(logCleanupFailure),
	);
}
