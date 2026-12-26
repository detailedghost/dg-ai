import { isPhiSite, phiPageAddress } from "@dg/common";
import type { AgentTabsStorage } from "./agent-tabs";
import { isOwnPageSender } from "./popup-sender";
import { siteOf } from "./site-key";

import type { PhiAllowanceChoice, PhiAllowanceLevel, PhiAllowanceView } from "@/lib/phi-allowance-messages";
import { PHI_ALLOWANCE_MSG } from "@/lib/phi-allowance-messages";

export { PHI_ALLOWANCE_MSG, type PhiAllowanceChoice, type PhiAllowanceLevel, type PhiAllowanceView };

const ALLOWANCE_PREFIX = "phiAllowance:";
const CONFIG_SITES_KEY = "phiConfigSites";

export const PHI_ASK_PERSON =
	"Ask the person to choose an allowance for this site in the DeeGee popup. Nothing else can give one.";

export function originOf(url: string | undefined, opener?: string): string | undefined {
	if (!url) return undefined;
	try {
		const parsed = new URL(phiPageAddress(url, opener));
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : undefined;
	} catch {
		return undefined;
	}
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
	const keyOf = (origin: string) => `${ALLOWANCE_PREFIX}${origin}`;

	return {
		/** The allowance for the exact origin of this address, or undefined. A failed read means none. */
		async levelOf(url: string | undefined, opener?: string): Promise<PhiAllowanceLevel | undefined> {
			const origin = originOf(url, opener);
			if (!origin) return undefined;
			try {
				const held = (await storage.session.get(keyOf(origin)))[keyOf(origin)];
				return held === "capture" || held === "all" ? held : undefined;
			} catch {
				return undefined;
			}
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

		/** Only the popup registrar may call this. */
		async set(url: string, choice: PhiAllowanceChoice): Promise<boolean> {
			const origin = originOf(url);
			if (!origin) return false;
			if (choice === "off") await storage.session.remove(keyOf(origin));
			else await storage.session.set({ [keyOf(origin)]: choice });
			changed();
			return true;
		},

		async clearSite(url: string): Promise<void> {
			const origin = originOf(url);
			if (!origin) return;
			await storage.session.remove(keyOf(origin));
			changed();
		},

		async clearAll(): Promise<void> {
			const held = Object.keys(await storage.session.get(null)).filter((key) => key.startsWith(ALLOWANCE_PREFIX));
			if (held.length > 0) await storage.session.remove(held);
			changed();
		},

		onChange(listener: () => void): void {
			listeners.add(listener);
		},
	};
}

export type PhiAllowances = ReturnType<typeof createPhiAllowances>;
type AllowanceReader = Pick<PhiAllowances, "levelOf" | "onChange">;

type SiteMarks = {
	siteMarked(siteKey: string): Promise<boolean>;
	onMark?(listener: () => void): void;
};

/** What the capture paths (prototype, recorders) ask before they read, copy or record a page. */
export function createPhiGate({
	siteAllow,
	allowances,
	storage,
}: {
	siteAllow: SiteMarks;
	allowances: AllowanceReader;
	storage: { session: SessionArea };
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

	async function configSites(): Promise<string[]> {
		const held = (await storage.session.get(CONFIG_SITES_KEY))[CONFIG_SITES_KEY];
		return Array.isArray(held) ? held.filter((site): site is string => typeof site === "string") : [];
	}

	async function isPhi(url: string, given: readonly string[] = []): Promise<boolean> {
		const sites = [...(await configSites()), ...given];
		if (sites.length > 0 && isPhiSite(url, sites)) return true;
		return siteAllow.siteMarked(siteOf(url).key);
	}

	return {
		/** Replaces the list of config-listed PHI sites that the daemon last sent. */
		async noteConfigSites(sites: readonly string[]): Promise<void> {
			const before = JSON.stringify(await configSites());
			if (before === JSON.stringify(sites)) return;
			await storage.session.set({ [CONFIG_SITES_KEY]: [...sites] });
			changed();
		},

		/** Why this page must not be read, copied or recorded now, or undefined when it may. A check that cannot be made refuses. */
		async captureRefusal(url: string | undefined, opener?: string, given: readonly string[] = []): Promise<string | undefined> {
			const origin = originOf(url, opener);
			if (!origin) return undefined;
			try {
				if (!(await isPhi(origin, given))) return undefined;
				if (await allowances.levelOf(url, opener)) return undefined;
			} catch {
				return `The PHI state of ${origin} could not be checked, so nothing was captured.`;
			}
			return `${origin} is a PHI site. Recording, screenshots and prototypes are refused there. ${PHI_ASK_PERSON}`;
		},

		async viewOf(url: string | undefined): Promise<PhiAllowanceView> {
			const origin = originOf(url);
			if (!origin) return { origin: undefined, phi: false, level: undefined };
			const level = await allowances.levelOf(url);
			let phi = level !== undefined;
			try {
				phi = phi || (await isPhi(origin));
			} catch {}
			return { origin, phi, level };
		},

		onChange(listener: () => void): void {
			listeners.add(listener);
		},
	};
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
		const { type, tabId, choice } = (message ?? {}) as Record<string, unknown>;
		if (type !== PHI_ALLOWANCE_MSG.get && type !== PHI_ALLOWANCE_MSG.set) return undefined;
		const from = sender as { tab?: unknown; frameId?: unknown };
		if (!isOwnPageSender(sender, runtime.id, popup) || from.tab !== undefined || (from.frameId ?? 0) !== 0 || typeof tabId !== "number") {
			sendResponse(undefined);
			return undefined;
		}
		void (async () => {
			const url = await tabUrl(tabId);
			if (type === PHI_ALLOWANCE_MSG.set) {
				if (!CHOICES.has(choice) || url === undefined || !(await allowances.set(url, choice as PhiAllowanceChoice)))
					return { ok: false };
			}
			return { ok: true, view: await gate.viewOf(url) };
		})().then(sendResponse, () => sendResponse({ ok: false }));
		return true;
	});
}
