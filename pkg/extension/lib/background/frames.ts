export const FRAME_REF = /^f(\d+)e(\d+)$/;

export const MAX_FRAMES = 16;

export type FrameInfo = { frameId: number; parentFrameId: number; url?: string };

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

export const inFrame = (tabId: number, frameId: number | undefined) =>
	frameId === undefined ? { tabId } : { tabId, frameIds: [frameId] };

export const namedBy = (error: string, local: string, original: string): string =>
	local === original ? error : error.replaceAll(local, original);
