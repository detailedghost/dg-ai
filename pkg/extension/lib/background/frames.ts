import { PHI_TARGET_LOST, refNotFound } from "./phi-hidden";

export const FRAME_REF = /^f(\d+)e(\d+)$/;

export const MAX_FRAMES = 16;

export type FrameInfo = { frameId: number; parentFrameId: number; url?: string; documentId?: string };

/** A frame as validated at one moment; injections bind to this document, not to the frame id alone. */
export type FrameBinding = { frameId: number; documentId?: string; url: string };

type FrameCommitted = (details: { tabId: number; frameId: number; url?: string }) => void;

export type FramesApi = {
	webNavigation?: {
		getAllFrames(details: { tabId: number }): Promise<FrameInfo[] | null | undefined>;
		onCommitted?: { addListener(listener: FrameCommitted): void; removeListener(listener: FrameCommitted): void };
	};
};

export type FramePlacement = { parentFrameId: number; index: number };

export type FrameRegistry = {
	/** Keeps the frame numbering of one snapshot, and which frames the snapshot could not tell apart from a sibling. */
	remember(
		tabId: number,
		frameIds: readonly number[],
		ambiguous?: ReadonlySet<number>,
		placement?: ReadonlyMap<number, FramePlacement>,
	): void;
	/** Which iframe element of which parent frame holds this frame, as the last snapshot paired them. */
	placementOf(tabId: number, frameId: number): FramePlacement | undefined;
	frameIdOf(tabId: number, frame: number): number | undefined;
	isAmbiguous(tabId: number, frameId: number): boolean;
	/** Marks a refresh of one tab as running; the old numbering and flags stay until remember publishes the new ones. */
	beginRefresh(tabId: number): void;
	endRefresh(tabId: number): void;
	isRefreshing(tabId: number): boolean;
};

export function createFrameRegistry(): FrameRegistry {
	const byTab = new Map<
		number,
		{ frameIds: readonly number[]; ambiguous: ReadonlySet<number>; placement: ReadonlyMap<number, FramePlacement> }
	>();
	const refreshing = new Map<number, number>();
	return {
		beginRefresh: (tabId) => void refreshing.set(tabId, (refreshing.get(tabId) ?? 0) + 1),
		endRefresh(tabId) {
			const left = (refreshing.get(tabId) ?? 1) - 1;
			if (left > 0) refreshing.set(tabId, left);
			else refreshing.delete(tabId);
		},
		isRefreshing: (tabId) => refreshing.has(tabId),
		remember: (tabId, frameIds, ambiguous = new Set(), placement = new Map()) =>
			void byTab.set(tabId, { frameIds, ambiguous, placement }),
		placementOf: (tabId, frameId) => byTab.get(tabId)?.placement.get(frameId),
		frameIdOf: (tabId, frame) => byTab.get(tabId)?.frameIds[frame],
		isAmbiguous: (tabId, frameId) => byTab.get(tabId)?.ambiguous.has(frameId) ?? false,
	};
}

/** Frames of one tab in depth-first order with the top frame first; frame N of an `f<N>e<M>` ref is the Nth entry. */
export function orderFrames(frames: readonly FrameInfo[]): FrameInfo[] {
	const children = new Map<number, FrameInfo[]>();
	for (const frame of frames) children.set(frame.parentFrameId, [...(children.get(frame.parentFrameId) ?? []), frame]);
	const top = frames.find((frame) => frame.parentFrameId === -1);
	if (!top) return [];
	const ordered: FrameInfo[] = [];
	const visit = (frame: FrameInfo): void => {
		if (ordered.length >= MAX_FRAMES) return;
		ordered.push(frame);
		for (const child of [...(children.get(frame.frameId) ?? [])].sort((a, b) => a.frameId - b.frameId)) visit(child);
	};
	visit(top);
	return ordered;
}

export async function listFrames(api: FramesApi, tabId: number): Promise<FrameInfo[]> {
	const all = await api.webNavigation?.getAllFrames({ tabId }).catch(() => undefined);
	return all ? orderFrames(all) : [];
}

/** Every frame of a tab, with no cap; undefined when the browser cannot list them or the list has no top frame. */
export async function listEveryFrame(api: FramesApi, tabId: number): Promise<FrameInfo[] | undefined> {
	const all = await api.webNavigation?.getAllFrames({ tabId }).catch(() => undefined);
	return all?.some((frame) => frame.parentFrameId === -1) ? all : undefined;
}

/** Collects each address that a frame inside the tab loads, so a frame that comes and goes between two lists is seen; undefined when the browser cannot report it. */
export function watchFrames(api: FramesApi, tabId: number): { loaded(): (string | undefined)[]; stop(): void } | undefined {
	const committed = api.webNavigation?.onCommitted;
	if (!committed) return undefined;
	const urls = new Set<string | undefined>();
	const listener: FrameCommitted = (details) => {
		if (details.tabId === tabId && details.frameId !== 0 && !(details.url !== undefined && BLANK.has(details.url))) urls.add(details.url);
	};
	committed.addListener(listener);
	return { loaded: () => [...urls], stop: () => committed.removeListener(listener) };
}

export type FrameTarget = { ok: true; frameId: number | undefined; target: string } | { ok: false; error: string };

/** Splits an `f<N>e<M>` ref into the frame it lives in and the `e<M>` ref that frame knows. */
export function frameTarget(registry: FrameRegistry | undefined, tabId: number, target: string, { write = false, hidden = false }: { write?: boolean; hidden?: boolean } = {}): FrameTarget {
	const match = FRAME_REF.exec(target);
	if (!match) return { ok: true, frameId: undefined, target };
	const frameId = Number(match[1]) < 1 ? undefined : registry?.frameIdOf(tabId, Number(match[1]));
	if (frameId === undefined) return { ok: false, error: refNotFound(target, hidden) };
	if (hidden && write && (registry?.isRefreshing(tabId) || registry?.isAmbiguous(tabId, frameId))) return { ok: false, error: PHI_TARGET_LOST };
	if (write && registry?.isRefreshing(tabId))
		return { ok: false, error: `${target} is in a tab whose frames are being listed again, so pw --ext will not act in it now. Retry after the snapshot.` };
	if (write && registry?.isAmbiguous(tabId, frameId))
		return {
			ok: false,
			error: `${target} is in a frame that cannot be told apart from a sibling with the same address and size, so pw --ext will not act in it. Snapshot again once the frames differ, or read it with count.`,
		};
	return { ok: true, frameId, target: `e${match[2]}` };
}

export const inFrame = (tabId: number, frame: FrameBinding | undefined) =>
	frame === undefined
		? { tabId }
		: frame.documentId === undefined
			? { tabId, frameIds: [frame.frameId] }
			: { tabId, documentIds: [frame.documentId] };

export const bindFrame = (frame: FrameInfo): FrameBinding => ({
	frameId: frame.frameId,
	url: BLANK.has(frame.url ?? "") ? "" : (frame.url ?? ""),
	...(frame.documentId === undefined ? {} : { documentId: frame.documentId }),
});

export const namedBy = (error: string, local: string, original: string): string =>
	local === original ? error : error.replaceAll(local, original);

export type FrameProbe = { w: number; h: number; iframes: { src: string; w: number; h: number }[] };

/** Self-contained; scripting.executeScript runs it in each frame to report that frame's size and its iframe elements in DOM order. Answers nothing when the document is no longer the validated one. */
export function pwExtFrameProbe(expectUrl: string | null): FrameProbe | null {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return null;
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	return {
		w: window.innerWidth,
		h: window.innerHeight,
		iframes: deep(document)
			.filter((el) => el.matches("iframe,frame"))
			.map((el) => ({
				src: (el as HTMLIFrameElement).src ?? "",
				w: (el as HTMLElement).clientWidth,
				h: (el as HTMLElement).clientHeight,
			})),
	};
}

export function isFrameProbe(value: unknown): value is FrameProbe {
	if (typeof value !== "object" || value === null) return false;
	const { w, h, iframes } = value as Partial<FrameProbe>;
	return (
		typeof w === "number" &&
		typeof h === "number" &&
		Array.isArray(iframes) &&
		iframes.every((i) => typeof i?.src === "string" && typeof i.w === "number" && typeof i.h === "number")
	);
}

const SIZE_SLACK = 16;
const BLANK = new Set(["", "about:blank", "about:srcdoc"]);

const fullKey = (url: string | undefined, parentUrl?: string): string => {
	const raw = url ?? "";
	if (BLANK.has(raw) || raw === parentUrl) return "";
	try {
		const parsed = new URL(raw);
		parsed.hash = "";
		return parsed.href;
	} catch {
		return raw;
	}
};

const urlKey = (url: string | undefined, parentUrl?: string): string => {
	const raw = url ?? "";
	if (BLANK.has(raw) || raw === parentUrl) return "";
	try {
		const { origin, pathname } = new URL(raw);
		return `${origin}${pathname}`;
	} catch {
		return raw;
	}
};

/**
 * Pairs the iframe elements of one parent frame with its child frames by identity, in this order: the complete src
 * against the frame URL (fragment ignored) with the rendered size against the child's viewport, then the complete
 * URL, then the URL without its query, then size alone. Children that stay tied after every key are paired in DOM
 * order against frame id order, and returned as tied, because that pairing is a guess.
 * Returns iframe element index to child frame id, the child frame ids that were guessed, and the child frame ids whose
 * pairing could be swapped with another child of compatible size, which a redirect would make look identical.
 */
export function matchIframes(
	children: readonly FrameInfo[],
	probes: ReadonlyMap<number, FrameProbe | undefined>,
	iframes: FrameProbe["iframes"],
	parentUrl?: string,
): { paired: Map<number, number>; tied: Set<number>; redirectable: Set<number> } {
	const ordered = [...children].sort((a, b) => a.frameId - b.frameId);
	const paired = new Map<number, number>();
	const tied = new Set<number>();
	const taken = new Set<number>();
	const sizeOk = (c: FrameInfo, i: number) => {
		const probe = probes.get(c.frameId);
		const el = iframes[i];
		return !probe || !el || (Math.abs(el.w - probe.w) <= SIZE_SLACK && Math.abs(el.h - probe.h) <= SIZE_SLACK);
	};
	const fullOk = (c: FrameInfo, i: number) => fullKey(iframes[i]?.src, parentUrl) === fullKey(c.url, parentUrl);
	const urlOk = (c: FrameInfo, i: number) => urlKey(iframes[i]?.src, parentUrl) === urlKey(c.url, parentUrl);
	const levels = [
		(c: FrameInfo, i: number) => fullOk(c, i) && sizeOk(c, i),
		fullOk,
		(c: FrameInfo, i: number) => urlOk(c, i) && sizeOk(c, i),
		urlOk,
		sizeOk,
		() => true,
	];
	const free = (c: FrameInfo, level: (c: FrameInfo, i: number) => boolean) =>
		iframes.flatMap((_, i) => (!paired.has(i) && !taken.has(c.frameId) && level(c, i) ? [i] : []));
	const bind = (c: FrameInfo, i: number) => {
		paired.set(i, c.frameId);
		taken.add(c.frameId);
	};
	for (const level of levels.slice(0, 5))
		for (let progress = true; progress; ) {
			progress = false;
			for (const c of ordered) {
				const options = free(c, level);
				const only = options[0];
				if (options.length !== 1 || only === undefined) continue;
				if (ordered.filter((other) => free(other, level).includes(only)).length !== 1) continue;
				bind(c, only);
				progress = true;
			}
		}
	let guessing = false;
	for (const level of levels)
		for (const c of ordered) {
			const options = free(c, level);
			const first = options[0];
			if (first === undefined) continue;
			const contested = ordered.some((other) => other !== c && !taken.has(other.frameId) && free(other, level).includes(first));
			if (options.length > 1 || contested) guessing = true;
			if (guessing) tied.add(c.frameId);
			bind(c, first);
		}
	const redirectable = new Set<number>();
	const byFrame = new Map(children.map((c) => [c.frameId, c]));
	for (const [i, frameId] of paired)
		for (const [other, otherId] of paired) {
			const a = byFrame.get(frameId);
			const b = byFrame.get(otherId);
			if (i < other && a && b && sizeOk(a, other) && sizeOk(b, i)) {
				redirectable.add(frameId);
				redirectable.add(otherId);
			}
		}
	return { paired, tied, redirectable };
}

export const FRAME_GONE = "frame is gone";

/** A validated frame and the address whose site governs it, which a blank frame takes from its parent. */
export type GatedFrame = FrameBinding & { address: string };

/** A string is the reason the frame may not be used; a binding is the validated document to inject into. */
export type FrameGate = (input: { sessionId: string; tabId: number; frameId: number; phiSites?: readonly string[] }) => Promise<string | GatedFrame>;

/** True when the browser gave no address for the frame, or for the frame that a blank frame takes its address from. */
export function frameAddressUnknown(frame: FrameInfo, byId: ReadonlyMap<number, FrameInfo>): boolean {
	let at: FrameInfo | undefined = frame;
	for (let hops = 0; at && at.parentFrameId !== -1 && hops <= byId.size; hops++) {
		if (at.url === undefined) return true;
		if (!BLANK.has(at.url)) return false;
		at = byId.get(at.parentFrameId);
	}
	return at?.parentFrameId !== -1 || at.url === undefined;
}

/** The URL whose site governs a frame; a blank or srcdoc frame takes its parent's. */
export function effectiveFrameUrl(frame: FrameInfo, byId: ReadonlyMap<number, FrameInfo>, topUrl: string | undefined): string {
	let at: FrameInfo | undefined = frame;
	for (let hops = 0; at && hops <= byId.size; hops++) {
		if (!BLANK.has(at.url ?? "")) return at.url as string;
		at = byId.get(at.parentFrameId);
	}
	return topUrl ?? "";
}
