import { isPhiSite, isSiteKey, phiPageAddress, withoutFinalDots } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import { frameAddressUnknown, type FramesApi, listEveryFrame } from "./frames";
import { createRejectingQueue } from "./grant-store";
import { isOwnPageSender } from "./popup-sender";
import { siteOf } from "./site-key";

import type { CapturePass, StoredPhiList } from "./site-allow-prompt";
import type { PhiAllowanceChoice, PhiAllowanceLevel, PhiAllowanceView } from "@/lib/phi-allowance-messages";
import { PHI_ALLOWANCE_MSG, PHI_LIST_NEEDED } from "@/lib/phi-allowance-messages";

export { PHI_ALLOWANCE_MSG, type PhiAllowanceChoice, type PhiAllowanceLevel, type PhiAllowanceView };

export const ALLOWANCES_KEY = "phiAllowances";
export const CONFIG_READABLE_KEY = "phiConfigReadable";
export const CONFIG_SITES_PREFIX = "phiConfigSites:";

const FRAMES_UNKNOWN = "The frames of this page cannot be listed, so it cannot be checked for a PHI frame. Nothing was captured.";

export const LIST_WAS_UNKNOWN = "The PHI sites could not be checked for a part of the capture, because config.toml or the stored list could not be read. Nothing was kept. Try again.";

type ConfigList = { readable: boolean; sites: string[] };

const phiRefusal = (origin: string): string =>
	`${origin} is a PHI site. Recording, screenshots and prototypes are refused there. ${PHI_ASK_PERSON}`;

export const PHI_ASK_PERSON =
	"Ask the person to choose an allowance for this site in the DeeGee popup. Nothing else can give one.";

export function originOf(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		const parsed = new URL(phiPageAddress(url));
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		parsed.hostname = withoutFinalDots(parsed.hostname);
		return parsed.origin;
	} catch {
		return undefined;
	}
}

const LOCAL_FILE = "file:";

/** The name of a page in the record of what a capture showed: its origin, or one name for every local file. */
export const shownAs = (url: string | undefined): string | undefined => originOf(url) ?? (/^file:/i.test(url ?? "") ? LOCAL_FILE : undefined);

const NO_SITE = "This page is blank or has no site of its own, and a PHI page can have filled it. Nothing was captured.";

/** True for a page whose content another site can have written, with no address that names that site. */
export function hasNoSite(url: string | undefined): boolean {
	return url !== undefined && originOf(url) === undefined && /^(?:$|(?:about|blob|data|filesystem|javascript|view-source):)/i.test(url);
}

/** The address of a navigation event to judge: a frame with no site of its own counts by the pages around it. */
export function eventAddress(url: string | undefined, frameId: number | undefined): string | undefined {
	return frameId !== undefined && frameId !== 0 && hasNoSite(url) ? undefined : url;
}

let ends = 0;

/** A moment to compare the end of an allowance with. It also moves with each new PHI mark and list. */
export const allowanceMoment = (): number => ends;

/** The origins that one capture showed, with one name for every local file, and the moment that it began. A plain set counts as older than every end. */
export class SeenOrigins extends Set<string> {
	readonly since = allowanceMoment();
}

type SessionArea = AgentTabsStorage["session"];
type Allowances = Record<string, PhiAllowanceLevel>;

type AccessiblePort = { session: { setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void> } };

/** Keeps storage.session, which holds the allowances and the PHI list, out of reach of content scripts. */
export async function pinSessionStorage(storage: AccessiblePort): Promise<void> {
	await storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
}

/** A mark in storage.local, with no site name, that says that what storage.session holds under this name does not count. It covers a storage.session that takes no change. */
function createDoubt(storage: Pick<AgentTabsStorage, "local">, name: string) {
	const key = `phiStoredDoubt:${name}`;
	let known: boolean | undefined;
	const held = async (): Promise<boolean> => (known ??= storage.local !== undefined && (await storage.local.get(key))[key] !== undefined);
	return {
		held,
		async set(): Promise<void> {
			known = true;
			await storage.local?.set({ [key]: true });
		},
		async clear(): Promise<void> {
			if (!(await held())) return;
			await storage.local?.remove(key);
			known = false;
		},
	};
}

/** Allowances live in storage.session only: memory, not disk, cleared by a browser restart or an extension reload. */
export function createPhiAllowances({ storage }: { storage: { session: SessionArea; local?: AgentTabsStorage["local"] } }) {
	const doubt = createDoubt(storage, "allowances");
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const listener of listeners) {
			try {
				listener();
			} catch {}
		}
	};
	const enqueue = createRejectingQueue();
	let latest = 0;
	const begin = () => ++latest;
	const endedAt = new Map<string, number>();
	const noteEnd = (origin: string, levels: readonly PhiAllowanceLevel[] = ["capture", "all"]) => {
		ends++;
		for (const level of levels) endedAt.set(`${level}:${origin}`, ends);
	};
	const given = new Map<string, { at: number; turn: number }>();
	let allEndedAt = 0;
	let endsUnknownAt = 0;
	/** An end in this worker beats the storage, which may not have removed the allowance yet. */
	const isLive = (origin: string, level: PhiAllowanceLevel): boolean =>
		(given.get(origin)?.at ?? 0) >= Math.max(allEndedAt, endedAt.get(`${level}:${origin}`) ?? 0);

	async function readAll(): Promise<{ live: Allowances; origins: string[] }> {
		const held = Object.entries(((await storage.session.get(ALLOWANCES_KEY))[ALLOWANCES_KEY] ?? {}) as Record<string, unknown>);
		const doubted = await doubt.held();
		const live = held.filter((entry): entry is [string, PhiAllowanceLevel] => !doubted && (entry[1] === "capture" || entry[1] === "all") && isLive(entry[0], entry[1]));
		return { live: Object.fromEntries(live), origins: held.map(([origin]) => origin) };
	}

	/** Deletes the one record of all allowances. An empty record does the same when the storage cannot remove it. */
	async function wipe(): Promise<void> {
		try {
			await storage.session.remove(ALLOWANCES_KEY).catch(() => storage.session.set({ [ALLOWANCES_KEY]: {} }));
		} catch (error) {
			await doubt.set();
			throw error;
		}
		await doubt.clear();
	}

	/** Stores what is still live, with this change. False when the storage failed, and then every allowance ends. */
	async function store(change: Allowances = {}): Promise<boolean> {
		try {
			const next = { ...(await readAll()).live, ...change };
			if (Object.keys(next).length === 0) await wipe();
			else {
				await storage.session.set({ [ALLOWANCES_KEY]: next });
				await doubt.clear();
			}
			return true;
		} catch {
			allEndedAt = endsUnknownAt = ++ends;
			changed();
			await wipe();
			return false;
		}
	}

	async function stateOf(url: string | undefined): Promise<PhiAllowanceChoice | "unknown"> {
		const origin = originOf(url);
		if (!origin) return "off";
		try {
			const { live, origins } = await readAll();
			if (origins.some((held) => !live[held])) void enqueue(async () => void (await store())).catch(() => undefined);
			return live[origin] ?? "off";
		} catch {
			return "unknown";
		}
	}

	async function clearSite(url: string): Promise<void> {
		begin();
		const origin = originOf(url);
		if (!origin) return;
		noteEnd(origin);
		changed();
		await enqueue(async () => void (await store()));
	}

	return {
		/** The allowance for the exact origin of this address, or undefined. A failed read means none. */
		async levelOf(url: string | undefined): Promise<PhiAllowanceLevel | undefined> {
			const state = await stateOf(url);
			return state === "capture" || state === "all" ? state : undefined;
		},

		stateOf,

		/** True when an allowance of this level ended for the address after the moment, also when the person gave a new one since. */
		endedSince(url: string, level: PhiAllowanceLevel, since: number): boolean {
			return Math.max(endsUnknownAt, endedAt.get(`${level}:${originOf(url)}`) ?? 0) > since;
		},

		/** Every allowance. A failed read throws, because no allowance and an unknown one are not the same to a text that a person reads. */
		async all(): Promise<Allowances> {
			return (await readAll()).live;
		},

		/** The origins that the storage names now, also those whose allowance ends while this reads. */
		async storedOrigins(): Promise<string[]> {
			return (await readAll()).origins;
		},

		/** Takes the number of a choice. A later choice or any clear makes it stale. */
		begin,

		/** Only the popup registrar may call this. False when the choice was not kept. */
		async set(url: string, choice: PhiAllowanceChoice, turn = begin()): Promise<boolean> {
			const origin = originOf(url);
			if (!origin) return false;
			if (choice === "off") {
				await clearSite(url);
				return true;
			}
			let kept = false;
			await enqueue(async () => {
				if ((given.get(origin)?.turn ?? 0) > turn) return;
				if (choice === "capture") noteEnd(origin, ["all"]);
				if (turn !== latest) {
					await store();
					return;
				}
				if (!(await store({ [origin]: choice }))) return;
				kept = turn === latest;
				if (kept) {
					given.set(origin, { at: ends, turn });
					return;
				}
				noteEnd(origin);
				changed();
				await store();
			}).finally(changed);
			return kept;
		},

		clearSite,

		/** Ends Everything for the site, unless a later choice for the site was kept. */
		async endEverything(url: string, turn: number): Promise<void> {
			const origin = originOf(url);
			if (!origin) return;
			await enqueue(async () => {
				if ((given.get(origin)?.turn ?? 0) > turn) return;
				noteEnd(origin, ["all"]);
				changed();
				await store();
			});
		},

		async clearAll(): Promise<void> {
			begin();
			allEndedAt = ++ends;
			changed();
			await enqueue(async () => {
				await readAll().then(
					({ origins }) => origins.forEach((origin) => noteEnd(origin)),
					() => (endsUnknownAt = ++ends),
				);
				await wipe();
			});
		},

		onChange(listener: () => void): void {
			listeners.add(listener);
		},
	};
}

export type PhiAllowances = ReturnType<typeof createPhiAllowances>;
type AllowanceReader = Pick<PhiAllowances, "levelOf" | "stateOf" | "endedSince" | "onChange">;

type SiteMarks = {
	siteMarked(siteKey: string, pass?: CapturePass): Promise<boolean>;
	onMark?(listener: () => void): void;
};

/** What the capture paths (prototype, recorders) ask before they read, copy or record a page. */
export function createPhiGate({
	siteAllow,
	allowances,
	storage,
	frames = {},
}: {
	siteAllow: SiteMarks;
	allowances: AllowanceReader;
	storage: { session: SessionArea; local?: AgentTabsStorage["local"] };
	frames?: FramesApi;
}) {
	const doubt = createDoubt(storage, "list");
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const listener of listeners) {
			try {
				listener();
			} catch {}
		}
	};
	const tightened = () => {
		ends++;
		changed();
	};
	allowances.onChange(changed);
	siteAllow.onMark?.(tightened);

	/** Every list that this worker got. It counts from the moment it arrives, whatever the storage holds. */
	let arrived: ConfigList | undefined;
	let listUnknownAt = 0;
	const noteListUnknown = () => {
		listUnknownAt = ++ends;
	};
	const union = (...lists: readonly (readonly string[])[]): string[] => [...new Set(lists.flat())];

	async function storedList(): Promise<StoredPhiList> {
		const all = await storage.session.get(null);
		const keys = Object.keys(all).filter((key) => key.startsWith(CONFIG_SITES_PREFIX));
		const lists = keys.map((key) => (Array.isArray(all[key]) ? (all[key] as unknown[]) : [undefined]));
		const sites = lists.flat().filter((site): site is string => typeof site === "string" && isSiteKey(site));
		const readable = all[CONFIG_READABLE_KEY];
		const whole = keys.length > 0 && sites.length === lists.flat().length;
		return { readable: typeof readable === "boolean" && !(await doubt.held()) ? readable && whole : undefined, sites: union(sites), keys };
	}

	async function configList(pass: CapturePass = {}): Promise<Omit<StoredPhiList, "keys">> {
		pass.list ??= storedList();
		const { readable, sites } = await pass.list;
		return arrived ? { readable: arrived.readable, sites: union(sites, arrived.sites) } : { readable, sites };
	}

	/** One key for each worker, so a write never touches the only record of an earlier list. */
	const sitesKey = `${CONFIG_SITES_PREFIX}${crypto.randomUUID()}`;

	const enqueue = createRejectingQueue();

	const gate = {
		/** Adds the daemon list to the stored ones, which never shrink until the browser restarts. A write that is cut off leaves every stored site and no readable key, so a new worker refuses. */
		noteConfigList(list: { sites: readonly string[]; readable: boolean }): Promise<void> {
			const given: ConfigList = { readable: list.readable, sites: union(arrived?.sites ?? [], list.readable ? list.sites : []) };
			const news = JSON.stringify(given) !== JSON.stringify(arrived);
			arrived = given;
			if (!given.readable) noteListUnknown();
			if (news) tightened();
			return enqueue(async () => {
				const held = await storedList().catch(() => undefined);
				const { readable, sites } = arrived ?? given;
				const next: ConfigList = { readable, sites: union(held?.sites ?? [], sites) };
				arrived = next;
				if (held?.keys.length === 1 && held.readable === readable && held.sites.length === next.sites.length) return;
				const dropped = await storage.session.remove(CONFIG_READABLE_KEY).then(
					() => true,
					() => false,
				);
				try {
					await storage.session.set({ [sitesKey]: next.sites, [CONFIG_READABLE_KEY]: readable });
				} catch (error) {
					noteListUnknown();
					changed();
					if (!dropped) await doubt.set();
					throw error;
				}
				await doubt.clear();
				const older = held?.keys.filter((key) => key !== sitesKey) ?? [];
				if (older.length > 0) await storage.session.remove(older);
			});
		},

		/** True when the list could not be read at some time after this moment, also when it can be read again now. */
		listLostSince: (since: number): boolean => listUnknownAt > since,

		async configSites(pass?: CapturePass): Promise<string[]> {
			return (await configList(pass)).sites;
		},

		/** Why this page must not be read, copied or recorded now, or undefined when it may. A check that cannot be made refuses. */
		async captureRefusal(url: string | undefined, pass?: CapturePass): Promise<string | undefined> {
			const origin = originOf(url);
			if (!origin && hasNoSite(url)) return NO_SITE;
			if (!origin && !/^file:/i.test(url ?? "")) return undefined;
			const name = origin ?? "A local file";
			try {
				if (origin) {
					const allowed = (await allowances.levelOf(url)) !== undefined;
					if (await siteAllow.siteMarked(siteOf(origin).key, pass)) return allowed ? undefined : phiRefusal(origin);
					if (allowed) return undefined;
				}
				const list = await configList(pass);
				if (origin && isPhiSite(origin, list.sites)) return phiRefusal(origin);
				if (list.readable === undefined) return `${name} cannot be checked: the dg daemon has not sent its PHI site list to this extension, so nothing was captured. ${PHI_LIST_NEEDED}`;
				if (!list.readable) return `${name} cannot be checked: the dg daemon could not read config.toml, so it cannot tell which sites are PHI and nothing was captured. Fix config.toml, then try again.`;
				return undefined;
			} catch {
				return `The PHI state of ${name} could not be checked, so nothing was captured.`;
			}
		},

		/** Like captureRefusal for the tab, and for every frame of it: an allowance for the page does not cover a PHI frame of another origin. Frames that cannot be listed refuse. seen holds the origins that the capture showed; this adds the origins of now and asks again for each earlier one. */
		async tabRefusal(tab: { id?: number; url?: string } | undefined, seen: Set<string> = new SeenOrigins()): Promise<string | undefined> {
			const pass: CapturePass = {};
			const top = await gate.captureRefusal(tab?.url, pass);
			if (top) return top;
			if (tab?.id === undefined) return FRAMES_UNKNOWN;
			const listed = await listEveryFrame(frames, tab.id).catch(() => undefined);
			if (!listed) return FRAMES_UNKNOWN;
			const byId = new Map(listed.map((frame) => [frame.frameId, frame]));
			if (listed.some((frame) => frameAddressUnknown(frame, byId))) return FRAMES_UNKNOWN;
			const checked = new Set<string>();
			const note = (origin: string | undefined) => {
				if (origin === undefined || checked.has(origin)) return false;
				checked.add(origin);
				seen.add(origin);
				return true;
			};
			note(shownAs(tab.url));
			for (const frame of listed) {
				const origin = shownAs(frame.url);
				if (origin === undefined && frame.parentFrameId === -1 && hasNoSite(frame.url)) return NO_SITE;
				if (!note(origin)) continue;
				const refusal = await gate.captureRefusal(frame.url, pass);
				if (refusal && frame.parentFrameId === -1) return refusal;
				if (refusal) {
					const site = originOf(frame.url) ?? "another site";
					return `A frame of this page is on ${site}, and a capture would show it. ${refusal} An allowance for the page does not cover that frame; the person sets the allowance for ${site} in the popup on a tab of that site. Nothing was captured.`;
				}
			}
			const since = seen instanceof SeenOrigins ? seen.since : 0;
			for (const origin of seen) {
				if (allowances.endedSince(origin, "capture", since)) return `The PHI allowance for ${origin} ended during the capture, so nothing was kept.`;
				if (listUnknownAt > since && (await allowances.levelOf(origin)) === undefined) return LIST_WAS_UNKNOWN;
				const refusal = checked.has(origin) ? undefined : await gate.captureRefusal(origin, pass);
				if (refusal) return `The capture showed ${origin === LOCAL_FILE ? "a local file" : origin} before. ${refusal}`;
			}
			return undefined;
		},

		async viewOf(url: string | undefined): Promise<PhiAllowanceView> {
			const origin = originOf(url);
			if (!origin) return { origin: undefined, phi: false, level: undefined };
			const state = await allowances.stateOf(url);
			const level = state === "capture" || state === "all" ? state : undefined;
			let phi = state !== "off";
			let unknown: PhiAllowanceView["unknown"] = state === "unknown" ? true : undefined;
			try {
				const list = await configList();
				if (list.readable === false) phi = unknown = true;
				else phi = (await siteAllow.siteMarked(siteOf(origin).key)) || phi || isPhiSite(origin, list.sites);
				if (phi && list.readable === undefined) unknown ??= "no-list";
			} catch {
				phi = unknown = true;
			}
			return { origin, phi, level, ...(unknown ? { unknown } : {}) };
		},

		onChange(listener: () => void): void {
			listeners.add(listener);
		},
	};
	return gate;
}

export type PhiGate = ReturnType<typeof createPhiGate>;

type PopupRuntime = {
	id?: string;
	getURL(path: string): string;
	onMessage: {
		addListener(
			listener: (message: unknown, sender: unknown, sendResponse: (reply: unknown) => void) => unknown,
		): void;
	};
};

const CHOICES = new Set<unknown>(["capture", "all", "off"]);

/** Takes an allowance only from the popup page of this extension, never from a tab, a frame, another extension page or the daemon. */
export function registerPhiAllowance({
	runtime,
	allowances,
	gate,
	tabUrl,
}: {
	runtime: PopupRuntime;
	allowances: PhiAllowances;
	gate: PhiGate;
	tabUrl(tabId: number): Promise<string | undefined>;
}): void {
	const popup = runtime.getURL("popup.html");
	runtime.onMessage.addListener((message, sender, sendResponse) => {
		const { type, tabId, choice, origin } = (message ?? {}) as Record<string, unknown>;
		if (type !== PHI_ALLOWANCE_MSG.get && type !== PHI_ALLOWANCE_MSG.set) return undefined;
		const from = sender as { tab?: unknown; frameId?: unknown };
		if (!isOwnPageSender(sender, runtime.id, popup) || from.tab !== undefined || (from.frameId ?? 0) !== 0 || typeof tabId !== "number") {
			sendResponse(undefined);
			return undefined;
		}
		const turn = type === PHI_ALLOWANCE_MSG.set ? allowances.begin() : undefined;
		const shown = typeof origin === "string" ? originOf(origin) : undefined;
		const off = type === PHI_ALLOWANCE_MSG.set && choice === "off";
		void (async () => {
			if (off && shown !== undefined) await allowances.clearSite(shown);
			if (choice === "capture" && shown !== undefined && turn !== undefined) await allowances.endEverything(shown, turn);
			const url = await tabUrl(tabId);
			if (type === PHI_ALLOWANCE_MSG.set) {
				if (!CHOICES.has(choice) || shown === undefined || (url === undefined && !off)) return { ok: false };
				const moved = async (now: string | undefined) => ({
					ok: off,
					reason: `The tab now shows ${originOf(now) ?? "another page"}, not ${shown}. ${off ? `The allowance for ${shown} is off.` : "Nothing was allowed."}`,
					view: await gate.viewOf(now),
				});
				if (url === undefined || originOf(url) !== shown) return moved(url);
				const view = await gate.viewOf(url);
				if (off) return { ok: true, view };
				if (view.unknown === "no-list") return { ok: false, reason: `The dg daemon has not sent its PHI site list to this extension, so nothing was allowed for ${shown}. ${PHI_LIST_NEEDED}`, view };
				if (view.unknown) return { ok: false, reason: `The PHI state of ${shown} could not be read, so nothing was allowed. Try again.`, view };
				if (!view.phi) return { ok: false, reason: `${shown} is not a PHI site, so it needs no allowance.`, view };
				const now = await tabUrl(tabId);
				if (originOf(now) !== shown) return moved(now);
				if (!(await allowances.set(url, choice as PhiAllowanceChoice, turn))) return { ok: false };
				return { ok: true, view: await gate.viewOf(url) };
			}
			return { ok: true, view: await gate.viewOf(url) };
		})().then(sendResponse, () => sendResponse({ ok: false }));
		return true;
	});
}
