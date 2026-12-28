import { isPhiSite, phiPageAddress, withoutFinalDots } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import { frameAddressUnknown, type FramesApi, listEveryFrame } from "./frames";
import { createRejectingQueue } from "./grant-store";
import { isOwnPageSender } from "./popup-sender";
import { siteOf } from "./site-key";

import type { CapturePass } from "./site-allow-prompt";
import type { PhiAllowanceChoice, PhiAllowanceLevel, PhiAllowanceView } from "@/lib/phi-allowance-messages";
import { PHI_ALLOWANCE_MSG } from "@/lib/phi-allowance-messages";

export { PHI_ALLOWANCE_MSG, type PhiAllowanceChoice, type PhiAllowanceLevel, type PhiAllowanceView };

const ALLOWANCE_PREFIX = "phiAllowance:";
export const CONFIG_LIST_KEY = "phiConfigList";
const LATE_LIST_PREFIX = "phiConfigListLate:";

const FRAMES_UNKNOWN = "The frames of this page cannot be listed, so it cannot be checked for a PHI frame. Nothing was captured.";

const DAEMON_FIRST = "The list comes with a dg session. Start the dg daemon and a dg session, for example with dg chat start, wait until the popup shows the session as connected, then try again.";

const LIST_WAS_UNKNOWN = "The PHI sites could not be checked for a part of the capture, because config.toml or the stored list could not be read. Nothing was kept. Try again.";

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

/** A moment to compare the end of an allowance with. */
export const allowanceMoment = (): number => ends;

/** The origins that one capture showed, and the moment that it began. A plain set counts as older than every end. */
export class SeenOrigins extends Set<string> {
	readonly since = allowanceMoment();
}

type SessionArea = AgentTabsStorage["session"];

type AccessiblePort = { session: { setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void> } };

/** Keeps storage.session, which holds the allowances and the PHI list, out of reach of content scripts. */
export async function pinSessionStorage(storage: AccessiblePort): Promise<void> {
	await storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
}

/** Allowances live in storage.session only: memory, not disk, cleared by a browser restart or an extension reload. */
export function createPhiAllowances({ storage }: { storage: { session: SessionArea } }) {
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
	const keyOf = (origin: string) => `${ALLOWANCE_PREFIX}${origin}`;
	async function stateOf(url: string | undefined): Promise<PhiAllowanceChoice | "unknown"> {
		const origin = originOf(url);
		if (!origin) return "off";
		try {
			const held = (await storage.session.get(keyOf(origin)))[keyOf(origin)];
			return held === "capture" || held === "all" ? held : "off";
		} catch {
			return "unknown";
		}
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
			return (endedAt.get(`${level}:${originOf(url)}`) ?? 0) > since;
		},

		async all(): Promise<Record<string, PhiAllowanceLevel>> {
			try {
				return Object.fromEntries(
					Object.entries(await storage.session.get(null)).flatMap(([key, value]) =>
						key.startsWith(ALLOWANCE_PREFIX) && (value === "capture" || value === "all")
							? [[key.slice(ALLOWANCE_PREFIX.length), value] as const]
							: [],
					),
				);
			} catch {
				return {};
			}
		},

		/** Takes the number of a choice. A later choice or any clear makes it stale. */
		begin,

		/** Only the popup registrar may call this. False when the choice was not kept. */
		async set(url: string, choice: PhiAllowanceChoice, turn = begin()): Promise<boolean> {
			const origin = originOf(url);
			if (!origin) return false;
			let kept = false;
			await enqueue(async () => {
				if (choice !== "all") noteEnd(origin, choice === "off" ? undefined : ["all"]);
				if (choice === "off") {
					await storage.session.remove(keyOf(origin));
					kept = true;
					return;
				}
				if (turn !== latest) return;
				await storage.session.set({ [keyOf(origin)]: choice });
				kept = turn === latest;
				if (kept) return;
				noteEnd(origin);
				await storage.session.remove(keyOf(origin));
			});
			changed();
			return kept;
		},

		async clearSite(url: string): Promise<void> {
			begin();
			const origin = originOf(url);
			if (!origin) return;
			noteEnd(origin);
			await enqueue(() => storage.session.remove(keyOf(origin)));
			changed();
		},

		async clearAll(): Promise<void> {
			begin();
			await enqueue(async () => {
				const held = Object.keys(await storage.session.get(null)).filter((key) => key.startsWith(ALLOWANCE_PREFIX));
				for (const key of held) noteEnd(key.slice(ALLOWANCE_PREFIX.length));
				if (held.length > 0) await storage.session.remove(held);
			});
			changed();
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
	storage: { session: SessionArea };
	frames?: FramesApi;
}) {
	const listeners = new Set<() => void>();
	const changed = () => {
		for (const listener of listeners) {
			try {
				listener();
			} catch {}
		}
	};
	allowances.onChange(changed);
	siteAllow.onMark?.(changed);

	/** Every list that this worker got. It counts from the moment it arrives, whatever the storage holds. */
	let arrived: ConfigList | undefined;
	let listUnknownAt = 0;
	const noteListUnknown = () => {
		listUnknownAt = ++ends;
	};
	const joined = (held: ConfigList | undefined, next: ConfigList): ConfigList => ({ readable: next.readable, sites: [...new Set([...(held?.sites ?? []), ...next.sites])] });

	async function configList(): Promise<ConfigList | undefined> {
		const { held } = await storedLists();
		return arrived ? joined(held, arrived) : held;
	}

	const listOf = (value: unknown): ConfigList | undefined => {
		if (value === undefined) return undefined;
		const { readable, sites } = (value ?? {}) as { readable?: unknown; sites?: unknown };
		const given: unknown[] = Array.isArray(sites) ? sites : [];
		const named = given.filter((site): site is string => typeof site === "string");
		return { readable: readable === true && Array.isArray(sites) && named.length === given.length, sites: named };
	};

	/** One key for each worker, so the list of an earlier worker stays until it is joined. */
	const lateKey = `${LATE_LIST_PREFIX}${crypto.randomUUID()}`;

	async function storedLists(): Promise<{ held: ConfigList | undefined; late: string[] }> {
		const stored = await storage.session.get(null);
		const late = Object.keys(stored).filter((key) => key.startsWith(LATE_LIST_PREFIX));
		const main = listOf(stored[CONFIG_LIST_KEY]);
		const beside = late.flatMap((key) => listOf(stored[key]) ?? []);
		if (!main && beside.length === 0) return { held: undefined, late };
		const lists = [...(main ? [main] : []), ...beside];
		return { held: { readable: main !== undefined && lists.every(({ readable }) => readable), sites: [...new Set(lists.flatMap(({ sites }) => sites))] }, late };
	}

	/** Stores a list beside an old one that cannot be read now. When that fails too, every capture is refused until the next list. */
	async function keepBeside(list: ConfigList): Promise<void> {
		try {
			await storage.session.set({ [lateKey]: list });
		} catch {
			if (arrived === list) arrived = { ...list, readable: false };
			noteListUnknown();
			changed();
			await storage.session.remove([CONFIG_LIST_KEY, lateKey]);
		}
	}

	const enqueue = createRejectingQueue();

	const gate = {
		/** Adds the daemon list to the stored one, which never shrinks until the browser restarts. The old one is removed first, so a failed write leaves no list and a new worker refuses. */
		noteConfigList(list: { sites: readonly string[]; readable: boolean }): Promise<void> {
			const given = joined(arrived, { readable: list.readable, sites: list.readable ? [...list.sites] : [] });
			const news = JSON.stringify(given) !== JSON.stringify(arrived);
			arrived = given;
			if (!given.readable) noteListUnknown();
			if (news) changed();
			return enqueue(async () => {
				const { held, late } = await storedLists().catch(async (error: unknown) => {
					await keepBeside(arrived ?? given);
					throw error;
				});
				const next = joined(held, arrived ?? given);
				arrived = next;
				if (late.length === 0 && JSON.stringify(held) === JSON.stringify(next)) return;
				await storage.session.remove([CONFIG_LIST_KEY, ...late]);
				await storage.session.set({ [CONFIG_LIST_KEY]: next });
			});
		},

		async configSites(): Promise<string[]> {
			return (await configList())?.sites ?? [];
		},

		/** Why this page must not be read, copied or recorded now, or undefined when it may. A check that cannot be made refuses. */
		async captureRefusal(url: string | undefined, pass?: CapturePass): Promise<string | undefined> {
			const origin = originOf(url);
			if (!origin) return hasNoSite(url) ? NO_SITE : undefined;
			try {
				const allowed = (await allowances.levelOf(url)) !== undefined;
				if (await siteAllow.siteMarked(siteOf(origin).key, pass)) return allowed ? undefined : phiRefusal(origin);
				if (allowed) return undefined;
				const list = await configList();
				if (!list) return `${origin} cannot be checked: the dg daemon has not sent its PHI site list to this extension, so nothing was captured. ${DAEMON_FIRST}`;
				if (isPhiSite(origin, list.sites)) return phiRefusal(origin);
				if (!list.readable) return `${origin} cannot be checked: the dg daemon could not read config.toml, so it cannot tell which sites are PHI and nothing was captured. Fix config.toml, then try again.`;
				return undefined;
			} catch {
				return `The PHI state of ${origin} could not be checked, so nothing was captured.`;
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
			note(originOf(tab.url));
			for (const frame of listed) {
				const origin = originOf(frame.url);
				if (origin === undefined && frame.parentFrameId === -1 && hasNoSite(frame.url)) return NO_SITE;
				if (!note(origin)) continue;
				const refusal = await gate.captureRefusal(frame.url, pass);
				if (refusal && frame.parentFrameId === -1) return refusal;
				if (refusal) {
					const site = origin ?? "another site";
					return `A frame of this page is on ${site}, and a capture would show it. ${refusal} An allowance for the page does not cover that frame; the person sets the allowance for ${site} in the popup on a tab of that site. Nothing was captured.`;
				}
			}
			const since = seen instanceof SeenOrigins ? seen.since : 0;
			for (const origin of seen) {
				if (allowances.endedSince(origin, "capture", since)) return `The PHI allowance for ${origin} ended during the capture, so nothing was kept.`;
				if (listUnknownAt > since && (await allowances.levelOf(origin)) === undefined) return LIST_WAS_UNKNOWN;
				const refusal = checked.has(origin) ? undefined : await gate.captureRefusal(origin, pass);
				if (refusal) return `The capture showed ${origin} before. ${refusal}`;
			}
			return undefined;
		},

		async viewOf(url: string | undefined): Promise<PhiAllowanceView> {
			const origin = originOf(url);
			if (!origin) return { origin: undefined, phi: false, level: undefined };
			const state = await allowances.stateOf(url);
			const level = state === "capture" || state === "all" ? state : undefined;
			let phi = state !== "off";
			try {
				const list = await configList();
				phi = phi || (await siteAllow.siteMarked(siteOf(origin).key)) || (list !== undefined && isPhiSite(origin, list.sites));
			} catch {
				phi = true;
			}
			return { origin, phi, level, ...(state === "unknown" ? { unknown: true as const } : {}) };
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
			const url = await tabUrl(tabId);
			if (type === PHI_ALLOWANCE_MSG.set) {
				if (!CHOICES.has(choice) || shown === undefined || (url === undefined && !off)) return { ok: false };
				const live = originOf(url);
				if (url !== undefined && live === shown) {
					if (!off && !(await allowances.set(url, choice as PhiAllowanceChoice, turn))) return { ok: false };
					return { ok: true, view: await gate.viewOf(url) };
				}
				const outcome = off ? `The allowance for ${shown} is off.` : "Nothing was allowed.";
				return { ok: off, reason: `The tab now shows ${live ?? "another page"}, not ${shown}. ${outcome}`, view: await gate.viewOf(url) };
			}
			return { ok: true, view: await gate.viewOf(url) };
		})().then(sendResponse, () => sendResponse({ ok: false }));
		return true;
	});
}
