export const FRAME_REF = /^f(\d+)e(\d+)$/;

export const MAX_FRAMES = 16;

export type FrameInfo = { frameId: number; parentFrameId: number; url?: string; documentId?: string };

/** A frame as validated at one moment; injections bind to this document, not to the frame id alone. */
export type FrameBinding = { frameId: number; documentId?: string; url: string };

export type FramesApi = {
	webNavigation?: { getAllFrames(details: { tabId: number }): Promise<FrameInfo[] | null | undefined> };
};

export type FrameRegistry = {
	remember(tabId: number, frameIds: readonly number[]): void;
	frameIdOf(tabId: number, frame: number): number | undefined;
};

export function createFrameRegistry(): FrameRegistry {
	const byTab = new Map<number, readonly number[]>();
	return {
		remember: (tabId, frameIds) => void byTab.set(tabId, frameIds),
		frameIdOf: (tabId, frame) => byTab.get(tabId)?.[frame],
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

export type FrameTarget = { ok: true; frameId: number | undefined; target: string } | { ok: false; error: string };

/** Splits an `f<N>e<M>` ref into the frame it lives in and the `e<M>` ref that frame knows. */
export function frameTarget(registry: FrameRegistry | undefined, tabId: number, target: string): FrameTarget {
	const match = FRAME_REF.exec(target);
	if (!match) return { ok: true, frameId: undefined, target };
	const frameId = Number(match[1]) < 1 ? undefined : registry?.frameIdOf(tabId, Number(match[1]));
	if (frameId === undefined) return { ok: false, error: `Ref ${target} not found. Run dg pw --ext snapshot again.` };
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
	url: frame.url ?? "",
	...(frame.documentId === undefined ? {} : { documentId: frame.documentId }),
});

export const namedBy = (error: string, local: string, original: string): string =>
	local === original ? error : error.replaceAll(local, original);

export type FrameProbe = { w: number; h: number; iframes: { src: string; w: number; h: number }[] };

/** Self-contained; scripting.executeScript runs it in each frame to report that frame's size and its iframe elements in DOM order. */
export function pwExtFrameProbe(): FrameProbe {
	return {
		w: window.innerWidth,
		h: window.innerHeight,
		iframes: Array.from(document.querySelectorAll("iframe,frame")).map((el) => ({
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

const urlKey = (url: string | undefined): string => {
	const raw = url ?? "";
	if (BLANK.has(raw)) return "";
	try {
		const { origin, pathname } = new URL(raw);
		return `${origin}${pathname}`;
	} catch {
		return raw;
	}
};

/**
 * Pairs the iframe elements of one parent frame with its child frames by identity: resolved src against frame URL
 * (query and hash ignored) and rendered size against the child's viewport. Only children that stay tied after
 * both keys are paired in DOM order against frame id order.
 * Returns iframe element index to child frame id.
 */
export function matchIframes(
	children: readonly FrameInfo[],
	probes: ReadonlyMap<number, FrameProbe | undefined>,
	iframes: FrameProbe["iframes"],
): Map<number, number> {
	const ordered = [...children].sort((a, b) => a.frameId - b.frameId);
	const paired = new Map<number, number>();
	const taken = new Set<number>();
	const sizeOk = (c: FrameInfo, i: number) => {
		const probe = probes.get(c.frameId);
		const el = iframes[i];
		return !probe || !el || (Math.abs(el.w - probe.w) <= SIZE_SLACK && Math.abs(el.h - probe.h) <= SIZE_SLACK);
	};
	const urlOk = (c: FrameInfo, i: number) => urlKey(iframes[i]?.src) === urlKey(c.url);
	const levels = [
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
	for (const level of levels.slice(0, 3))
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
	for (const level of levels)
		for (const c of ordered) {
			const first = free(c, level)[0];
			if (first !== undefined) bind(c, first);
		}
	return paired;
}

/** A string is the reason the frame may not be used; a binding is the validated document to inject into. */
export type FrameGate = (input: { sessionId: string; tabId: number; frameId: number; phiSites?: readonly string[] }) => Promise<string | FrameBinding>;

/** The URL whose site governs a frame; a blank or srcdoc frame takes its parent's. */
export function effectiveFrameUrl(frame: FrameInfo, byId: ReadonlyMap<number, FrameInfo>, topUrl: string | undefined): string {
	let at: FrameInfo | undefined = frame;
	for (let hops = 0; at && hops < MAX_FRAMES; hops++) {
		if (!BLANK.has(at.url ?? "")) return at.url as string;
		at = byId.get(at.parentFrameId);
	}
	return topUrl ?? "";
}
