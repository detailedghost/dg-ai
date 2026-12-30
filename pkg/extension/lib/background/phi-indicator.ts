import { PHI_ALLOWANCE_LABELS, type PhiAllowanceLevel } from "@/lib/phi-allowance-messages";
import { originOf, type PhiAllowances } from "./phi-allowance";

/** Runs in the page: shows or removes a small fixed note that says an allowance is on. A page of another origin gets no note. */
export function phiAllowanceBadge(text: string | null, origin: string): void {
	const ID = "__dgPhiAllowance";
	document.getElementById(ID)?.remove();
	if (!text || location.origin !== origin) return;
	const host = document.createElement("div");
	host.id = ID;
	const shadow = host.attachShadow({ mode: "closed" });
	const note = document.createElement("div");
	note.textContent = text;
	note.setAttribute("style", "all:initial;position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:3px 8px;font:12px/1.3 system-ui,sans-serif;color:#111;background:#fde68a;border:1px solid #111;pointer-events:none");
	shadow.append(note);
	document.documentElement.append(host);
}

export const phiBadgeText = (level: PhiAllowanceLevel) => `PHI is okay here: ${PHI_ALLOWANCE_LABELS[level].toLowerCase()}`;

/** The origin as the page itself names it, with a final dot of the host kept. */
const rawOrigin = (url: string | undefined): string => (url && URL.canParse(url) ? new URL(url).origin : "");

type IndicatorApi = {
	tabs: {
		query(info: object): Promise<{ id?: number; url?: string }[]>;
		onUpdated: { addListener(listener: (tabId: number, change: { status?: string }, tab: { url?: string }) => void): void };
		onRemoved: { addListener(listener: (tabId: number) => void): void };
	};
	scripting: {
		executeScript(details: { target: { tabId: number }; func: typeof phiAllowanceBadge; args: [string | null, string] }): Promise<unknown>;
	};
};

/** Keeps the on-page note in step with the allowances, in every tab of an allowed origin. */
export function registerPhiIndicator({ api, allowances }: { api: IndicatorApi; allowances: Pick<PhiAllowances, "storedOrigins" | "levelOf" | "onChange"> }): void {
	const shown = new Set<number>();
	const restored = Promise.all([allowances.storedOrigins(), api.tabs.query({})])
		.then(([origins, tabs]) => {
			for (const { id, url } of tabs) if (id !== undefined && origins.includes(originOf(url) ?? "")) shown.add(id);
		})
		.catch(() => undefined);
	const paints = new Map<number, symbol>();
	const paint = async (tabId: number, url: string | undefined): Promise<void> => {
		const turn = Symbol();
		paints.set(tabId, turn);
		await restored;
		const level = await allowances.levelOf(url);
		if (paints.get(tabId) !== turn) return;
		if (!level && !shown.has(tabId)) return;
		if (level) shown.add(tabId);
		else shown.delete(tabId);
		await api.scripting.executeScript({ target: { tabId }, func: phiAllowanceBadge, args: [level ? phiBadgeText(level) : null, rawOrigin(url)] }).catch(() => undefined);
	};
	allowances.onChange(() => {
		void api.tabs
			.query({})
			.then((tabs) => Promise.all(tabs.flatMap((tab) => (tab.id === undefined ? [] : [paint(tab.id, tab.url)]))))
			.catch(() => undefined);
	});
	api.tabs.onUpdated.addListener((tabId, change, tab) => {
		if (change.status === "complete") void paint(tabId, tab.url);
	});
	api.tabs.onRemoved.addListener((tabId) => {
		shown.delete(tabId);
		paints.delete(tabId);
	});
}
