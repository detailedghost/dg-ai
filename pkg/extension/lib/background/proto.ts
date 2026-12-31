import {
	markedUrlForTimeout,
	PROTO_DEFAULT_TIMEOUT_MS,
	PROTO_MARKED_URL_MAX_LENGTH,
	PROTO_MAX_TIMEOUT_MS,
	PROTO_PREVIEW_MAX_CHARS,
	validateProtoNotReadyError,
	validateStyleGuide,
	validateVerdict,
	type ProtoBrowserData,
	type ProtoNotReadyError,
} from "@dg/common";
import { type Browser, browser } from "wxt/browser";
import { callBrowserApi } from "@/lib/browser-call";
import { eventAddress, SeenOrigins, shownAs, type PhiGate } from "./phi-allowance";
import {
	PROTO_CAPTURE_PREVIEW,
	PROTO_HAS_PENDING,
	PROTO_NOT_READY,
	PROTO_PROGRESS,
	PROTO_SAVE_STYLE_GUIDE,
	PROTO_SAVE_VERDICT,
} from "@/lib/features/prototype";

/** What the extension opened a tab to do; the marked URL already carries the plan for a plant. */
export type ProtoBrowserRequest = {
	phase: "scrape" | "plant";
	slug: string;
	markedUrl: string;
	/** Daemon relay deadline. The extension finishes slightly after it. */
	timeoutMs?: number;
};

/** Settled outcome of one proto browser request: resolved data, a typed not-ready error, or any other failure. */
export type ProtoResultFrame =
	| { ok: true; data: ProtoBrowserData }
	| { ok: false; notReady: ProtoNotReadyError }
	| { ok: false; error: string };

type MaybeCallbackMethod<TArgs extends unknown[], TResult> = (
	...args: [...TArgs, ((value: TResult) => void)?]
) => PromiseLike<TResult> | void;

/** Browser API surface required to open a tab, track its preview, and read its content-script reports. */
export type ProtoGate = Pick<PhiGate, "captureRefusal" | "tabRefusal" | "onChange">;

type TabActivated = (info: { tabId: number; windowId: number }) => void;

export type ProtoBrowserApi = {
	tabs: {
		get?: MaybeCallbackMethod<[number], Browser.tabs.Tab>;
		create: MaybeCallbackMethod<
			[Browser.tabs.CreateProperties],
			Browser.tabs.Tab
		>;
		captureVisibleTab: MaybeCallbackMethod<
			[number, Browser.extensionTypes.ImageDetails],
			string
		>;
		query: MaybeCallbackMethod<[Browser.tabs.QueryInfo], Browser.tabs.Tab[]>;
		remove: MaybeCallbackMethod<[number | number[]], void>;
		onActivated?: { addListener(callback: TabActivated): void; removeListener(callback: TabActivated): void };
		onRemoved: {
			addListener(callback: (tabId: number) => void): void;
		};
	};
	webNavigation?: {
		onCommitted: { addListener(callback: (details: { tabId: number; frameId?: number; url?: string }) => void): void };
	};
	runtime: {
		lastError?: { message?: string };
		onMessage: {
			addListener(
				callback: (
					message: unknown,
					sender: Browser.runtime.MessageSender,
					sendResponse: (response: unknown) => void,
				) => boolean | undefined | void,
			): void;
		};
	};
};

type TabPending = {
	/** The address that the request asked for, without its marker. */
	asked: string;
	closed?: boolean;
	onProgress: (status: string) => void;
	previewDataUrl?: string;
	/** The origins that the tab showed since the request began. */
	seen: Set<string>;
	/** The checks of page loads that still run; a result waits for them. */
	checks: Set<Promise<void>>;
	resolve: (result: ProtoResultFrame) => void;
};

/**
 * Hold the preview a little past the daemon deadline so a picker the user is
 * still looking at is not cleared first. After this, the entry and its preview
 * are dropped even if the tab stays open.
 */
const PROTO_DEADLINE_MARGIN_MS = 5_000;

export const PROTO_DEADLINE_ERROR =
	"The prototype request reached the extension deadline before a result.";

/** Extension-side deadline for one relay request: the daemon timeout plus a short margin. */
export function protoExtensionDeadlineMs(
	phase: ProtoBrowserRequest["phase"],
	timeoutMs?: number,
): number {
	const base =
		typeof timeoutMs === "number" &&
		Number.isFinite(timeoutMs) &&
		timeoutMs > 0 &&
		timeoutMs <= PROTO_MAX_TIMEOUT_MS
			? timeoutMs
			: PROTO_DEFAULT_TIMEOUT_MS[phase];
	return base + PROTO_DEADLINE_MARGIN_MS;
}

const pendingByTab = new Map<number, TabPending>();

function isMessageOfType(
	message: unknown,
	type: string,
): message is Record<string, unknown> {
	return (
		typeof message === "object" &&
		message !== null &&
		(message as Record<string, unknown>).type === type
	);
}

function browserCall<T>(
	api: ProtoBrowserApi,
	method: MaybeCallbackMethod<unknown[], T>,
	args: unknown[],
): Promise<T> {
	return callBrowserApi(
		(callback) => method(...args, callback),
		() => method(...args) as PromiseLike<T>,
		() => api.runtime.lastError?.message,
	);
}

const PREVIEW_DATA_URL = /^data:image\/(?:png|jpeg);base64,/i;
const PREVIEW_JPEG_QUALITY = 70;

function previewByteLength(value: string): number {
	return new TextEncoder().encode(value).length;
}

function dataUrlToBlob(dataUrl: string): Blob {
	const comma = dataUrl.indexOf(",");
	const meta = comma >= 0 ? dataUrl.slice(0, comma) : "";
	const payload = comma >= 0 ? dataUrl.slice(comma + 1) : "";
	const mime = /^data:([^;,]+)/i.exec(meta)?.[1] ?? "image/jpeg";
	const binary = atob(payload);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return new Blob([bytes], { type: mime });
}

async function blobToDataUrl(blob: Blob): Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let binary = "";
	const chunk = 0x8000;
	for (let index = 0; index < bytes.length; index += chunk) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
	}
	const mime = blob.type || "image/jpeg";
	return `data:${mime};base64,${btoa(binary)}`;
}

/** Shrink a captured preview with OffscreenCanvas until it fits the relay budget. */
async function downscalePreview(dataUrl: string): Promise<string | undefined> {
	if (
		typeof OffscreenCanvas !== "function" ||
		typeof createImageBitmap !== "function"
	) {
		return undefined;
	}
	const bitmap = await createImageBitmap(dataUrlToBlob(dataUrl));
	try {
		let quality = PREVIEW_JPEG_QUALITY / 100;
		let width = bitmap.width;
		let height = bitmap.height;
		for (let attempt = 0; attempt < 6; attempt += 1) {
			const maxWidth = attempt === 0 ? Math.min(width, 1280) : Math.max(320, Math.round(width * 0.7));
			const scale = width > 0 ? maxWidth / width : 1;
			const canvas = new OffscreenCanvas(
				Math.max(1, Math.round(width * scale)),
				Math.max(1, Math.round(height * scale)),
			);
			const context = canvas.getContext("2d");
			if (!context) return undefined;
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			const blob = await canvas.convertToBlob({
				type: "image/jpeg",
				quality,
			});
			const next = await blobToDataUrl(blob);
			if (
				PREVIEW_DATA_URL.test(next) &&
				previewByteLength(next) <= PROTO_PREVIEW_MAX_CHARS
			) {
				return next;
			}
			width = canvas.width;
			height = canvas.height;
			quality = Math.max(0.4, quality - 0.1);
		}
		return undefined;
	} finally {
		bitmap.close();
	}
}

export async function fitPreviewDataUrl(
	dataUrl: string,
): Promise<{ dataUrl?: string; reason?: string }> {
	if (!PREVIEW_DATA_URL.test(dataUrl)) {
		return { reason: "preview was not a PNG or JPEG data URL" };
	}
	const fitted =
		previewByteLength(dataUrl) <= PROTO_PREVIEW_MAX_CHARS
			? dataUrl
			: await downscalePreview(dataUrl);
	if (
		!fitted ||
		!PREVIEW_DATA_URL.test(fitted) ||
		previewByteLength(fitted) > PROTO_PREVIEW_MAX_CHARS
	) {
		return {
			reason: "preview exceeded the relay size limit and was omitted",
		};
	}
	return { dataUrl: fitted };
}

async function captureVisibleTab(
	api: ProtoBrowserApi,
	windowId: number,
): Promise<string> {
	const dataUrl = await browserCall(
		api,
		api.tabs.captureVisibleTab as MaybeCallbackMethod<unknown[], string>,
		[windowId, { format: "jpeg", quality: PREVIEW_JPEG_QUALITY }],
	);
	if (!dataUrl) throw new Error("capture returned no image");
	return dataUrl;
}

async function activeTabsOf(
	api: ProtoBrowserApi,
	windowId: number,
): Promise<Browser.tabs.Tab[]> {
	return browserCall(
		api,
		api.tabs.query as MaybeCallbackMethod<unknown[], Browser.tabs.Tab[]>,
		[{ active: true, windowId }],
	);
}

function dropForPhi(pending: TabPending, refusal: string): void {
	pending.previewDataUrl = undefined;
	pending.resolve({ ok: false, error: refusal });
}

function markedUrlRejection(markedUrl: string): string | undefined {
	if (markedUrl.length > PROTO_MARKED_URL_MAX_LENGTH) {
		return "the prototype URL exceeds the marker URL limit";
	}
	try {
		const url = new URL(markedUrl);
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			return "the prototype URL must be an http(s) URL";
		}
	} catch {
		return "the prototype URL must be an http(s) URL";
	}
	return undefined;
}

/** Capture the planted tab's visible preview and remember it for the eventual verdict result. */
async function capturePreview(
	api: ProtoBrowserApi,
	gate: ProtoGate,
	pending: TabPending,
	sender: Browser.runtime.MessageSender,
): Promise<{ saved: boolean; reason?: string }> {
	const tabId = sender.tab?.id;
	const windowId = sender.tab?.windowId;
	if (tabId === undefined || windowId === undefined) {
		return { saved: false, reason: "prototype tab identity is unavailable" };
	}
	let switched = false;
	const onActivated: TabActivated = (info) => {
		if (info.windowId === windowId && info.tabId !== tabId) switched = true;
	};
	const inFront = async () => {
		const tab = (await activeTabsOf(api, windowId)).find((active) => active.id === tabId);
		return switched ? undefined : tab;
	};
	api.tabs.onActivated?.addListener(onActivated);
	try {
		const shown = await inFront();
		if (!shown) {
			return { saved: false, reason: "prototype tab is no longer active" };
		}
		const before = await gate.tabRefusal(shown, pending.seen);
		if (before) return { saved: false, reason: before };
		const front = await inFront();
		if (!front) return { saved: false, reason: "prototype tab is no longer active" };
		if (pending.closed) return { saved: false, reason: "prototype request already finished" };
		if (front.url !== shown.url) return { saved: false, reason: "the prototype tab shows another page" };
		const captured = await captureVisibleTab(api, windowId);
		// A tab switch during capture would export the newly active page. Keep
		// the image only when the prototype tab is still the one that was captured.
		const after = await inFront();
		if (!after) {
			return { saved: false, reason: "prototype tab is no longer active" };
		}
		const afterRefusal = await gate.tabRefusal(after, pending.seen);
		if (afterRefusal) return { saved: false, reason: afterRefusal };
		const fitted = await fitPreviewDataUrl(captured);
		if (!fitted.dataUrl) {
			return {
				saved: false,
				reason: fitted.reason ?? "preview exceeded the relay size limit and was omitted",
			};
		}
		if (pending.closed) {
			return { saved: false, reason: "prototype request already finished" };
		}
		pending.previewDataUrl = fitted.dataUrl;
		return { saved: true };
	} catch (error) {
		return {
			saved: false,
			reason: error instanceof Error ? error.message : String(error),
		};
	} finally {
		api.tabs.onActivated?.removeListener(onActivated);
	}
}

/**
 * Open the marked URL in a new tab and resolve once the content script in that
 * exact tab reports a terminal outcome (style guide, verdict, or not-ready).
 * Correlation is by tabId, never by slug, so concurrent requests cannot cross.
 */
export function requestPrototypeBrowserWork(
	api: ProtoBrowserApi,
	request: ProtoBrowserRequest,
	onProgress: (status: string) => void,
	deadlineMs = protoExtensionDeadlineMs(request.phase, request.timeoutMs),
	gate?: ProtoGate,
): Promise<ProtoResultFrame> {
	return new Promise((resolve) => {
		let settled = false;
		let tabId: number | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (result: ProtoResultFrame): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			if (tabId !== undefined) {
				const pending = pendingByTab.get(tabId);
				if (pending) {
					pending.closed = true;
					pending.previewDataUrl = undefined;
				}
				pendingByTab.delete(tabId);
			}
			resolve(result);
		};
		timer = setTimeout(() => {
			finish({ ok: false, error: PROTO_DEADLINE_ERROR });
		}, deadlineMs);
		if (typeof timer === "object" && timer !== null && "unref" in timer) {
			timer.unref();
		}
		void (async () => {
			const rejected = markedUrlRejection(request.markedUrl);
			if (rejected) {
				finish({ ok: false, error: rejected });
				return;
			}
			const seen = new SeenOrigins();
			const refusal = await gate?.captureRefusal(request.markedUrl).catch(() => "The PHI state of the page could not be checked.");
			if (refusal) {
				finish({ ok: false, error: refusal });
				return;
			}
			if (settled) return;
			let tab: Browser.tabs.Tab;
			try {
				tab = await browserCall(
					api,
					api.tabs.create as MaybeCallbackMethod<unknown[], Browser.tabs.Tab>,
					[{ url: request.markedUrl, active: true }],
				);
			} catch (error) {
				finish({
					ok: false,
					error: `the extension could not open a tab for this URL: ${
						error instanceof Error ? error.message : String(error)
					}`,
				});
				return;
			}
			if (settled) {
				// The deadline won while tabs.create was still pending. The tab
				// is otherwise untracked, so close it instead of leaving it open.
				if (tab?.id !== undefined && api.tabs.remove) {
					try {
						await browserCall(
							api,
							api.tabs.remove as MaybeCallbackMethod<unknown[], void>,
							[tab.id],
						);
					} catch {
						// The request already finished. Closing the tab is best-effort.
					}
				}
				return;
			}
			if (tab?.id === undefined) {
				finish({
					ok: false,
					error: "the extension could not open a tab for this URL",
				});
				return;
			}
			tabId = tab.id;
			const first = shownAs(request.markedUrl);
			if (first) seen.add(first);
			pendingByTab.set(tabId, { asked: markedUrlForTimeout(request.markedUrl), onProgress, seen, checks: new Set(), resolve: finish });
		})();
	});
}

/** Factory mirroring `createInboxHandler`: one browser-work request per call, correlated by its own tab. */
export function createProtoHandler({
	browserApi,
	deadlineMs,
	gate,
}: {
	browserApi: ProtoBrowserApi;
	deadlineMs?: number;
	gate: ProtoGate;
}) {
	return ({
		request,
		progress,
	}: {
		request: ProtoBrowserRequest;
		progress: (status: string) => void;
	}): Promise<ProtoResultFrame> =>
		requestPrototypeBrowserWork(browserApi, request, progress, deadlineMs, gate);
}

/** Wire the validated content-to-background prototype reports for every open tab's pending request. */
export function registerProto({
	browserApi,
	gate,
}: {
	browserApi?: ProtoBrowserApi;
	gate: ProtoGate & Pick<PhiGate, "viewOf">;
}): void {
	const api = browserApi ?? (browser as unknown as ProtoBrowserApi);
	api.tabs.onRemoved.addListener((tabId) => {
		const pending = pendingByTab.get(tabId);
		if (!pending) return;
		pending.resolve({
			ok: false,
			error: "The prototype tab was closed before a result.",
		});
	});
	/** Runs a check of the tab beside the request; a result waits for it. */
	const track = (tabId: number, pending: TabPending, url?: string): void => {
		const check: Promise<void> = (async () => {
			const refusal =
				(url === undefined ? undefined : await gate.captureRefusal(url)) ??
				(await gate.tabRefusal((await api.tabs.get?.(tabId)) as Browser.tabs.Tab | undefined, pending.seen));
			if (refusal) dropForPhi(pending, refusal);
		})()
			.catch(() => dropForPhi(pending, "The PHI state of the page could not be checked."))
			.finally(() => pending.checks.delete(check));
		pending.checks.add(check);
	};
	gate.onChange(() => {
		for (const [tabId, pending] of [...pendingByTab]) track(tabId, pending);
	});
	api.webNavigation?.onCommitted.addListener(({ tabId, frameId, url }) => {
		const pending = pendingByTab.get(tabId);
		if (!pending) return;
		const visited = shownAs(url);
		if (visited) pending.seen.add(visited);
		track(tabId, pending, eventAddress(url, frameId));
	});
	api.runtime.onMessage.addListener((message, sender, sendResponse) => {
		const tabId = sender.tab?.id;
		if (tabId === undefined) return undefined;
		const pending = pendingByTab.get(tabId);
		if (isMessageOfType(message, PROTO_HAS_PENDING)) {
			if (!pending) {
				sendResponse({ pending: false });
				return undefined;
			}
			void gate.tabRefusal(sender.tab, pending.seen).then(
				(refusal) => {
					if (refusal) dropForPhi(pending, refusal);
					sendResponse({ pending: !refusal && pendingByTab.has(tabId) });
				},
				() => {
					dropForPhi(pending, "The PHI state of the page could not be checked.");
					sendResponse({ pending: false });
				},
			);
			return true;
		}
		if (!pending) return undefined;

		if (isMessageOfType(message, PROTO_PROGRESS)) {
			if (typeof message.status === "string") pending.onProgress(message.status);
			return undefined;
		}
		const guarded = (run: (refusal: undefined, landed: string | undefined) => void, reject?: (refusal: string) => void): void => {
			void (async () => {
				await Promise.all(pending.checks);
				const refusal = await gate.tabRefusal(sender.tab, pending.seen);
				if (refusal) {
					dropForPhi(pending, refusal);
					reject?.(refusal);
					return;
				}
				const view = await gate.viewOf(sender.tab?.url);
				while (pending.checks.size > 0) await Promise.all(pending.checks);
				run(undefined, view.phi ? view.origin : undefined);
			})().catch(() => dropForPhi(pending, "The PHI state of the page could not be checked."));
		};

		if (isMessageOfType(message, PROTO_SAVE_STYLE_GUIDE)) {
			guarded((_, landed) => {
				try {
					const scraped = validateStyleGuide(message.styleGuide);
					const styleGuide = landed ? { ...scraped, meta: { ...scraped.meta, url: pending.asked } } : scraped;
					pending.resolve({ ok: true, data: { kind: "style-guide", styleGuide } });
				} catch (error) {
					pending.resolve({
						ok: false,
						error: `the extension collected an invalid style guide: ${
							error instanceof Error ? error.message : String(error)
						}`,
					});
				}
			});
			return undefined;
		}
		if (isMessageOfType(message, PROTO_SAVE_VERDICT)) {
			guarded(() => {
				try {
					const verdict = validateVerdict(message.verdict);
					pending.resolve({
						ok: true,
						data: {
							kind: "verdict",
							verdict,
							...(pending.previewDataUrl
								? { previewDataUrl: pending.previewDataUrl }
								: {}),
						},
					});
				} catch (error) {
					pending.resolve({
						ok: false,
						error: `the extension collected an invalid verdict: ${
							error instanceof Error ? error.message : String(error)
						}`,
					});
				}
			});
			return undefined;
		}
		if (isMessageOfType(message, PROTO_NOT_READY)) {
			guarded((_, landed) => {
				try {
					const notReady = validateProtoNotReadyError(message.error);
					pending.resolve({
						ok: false,
						notReady: landed ? { ...notReady, landedUrl: landed } : notReady,
					});
				} catch {
					pending.resolve({
						ok: false,
						error: "the extension reported an invalid not-ready error",
					});
				}
			});
			return undefined;
		}
		if (isMessageOfType(message, PROTO_CAPTURE_PREVIEW)) {
			void capturePreview(api, gate, pending, sender).then(sendResponse);
			return true;
		}
		return undefined;
	});
}
