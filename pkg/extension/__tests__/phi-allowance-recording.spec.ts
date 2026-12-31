import { beforeEach, describe, expect, it, mock } from "bun:test";
import { IDBKeyRange as FakeIDBKeyRange, IDBFactory } from "fake-indexeddb";
import { CONFIG_READABLE_KEY, CONFIG_SITES_PREFIX, createPhiAllowances, createPhiGate } from "@/lib/background/phi-allowance";
import { createRecordingRouter, maybeStartRecording } from "@/lib/background/recording";
import { MSG } from "@/lib/demo-messages";
import type { TourScript } from "@/lib/demo-types";
import { handleRecordingSaved, openTake, watchRecordingForPhi } from "@/lib/features/demo-recorder";
import { openableRecording } from "@/lib/features/recording-slot";
import { hasRecording, saveRecording } from "@/utils/recording-db";
import { MSG as CHAT_MSG } from "@dg/pages/chat-messages";

const TAB = 42;
const PHI = "https://chart.phi.test";
const PLAIN = "https://plain.test";
const script: TourScript = { startUrl: PLAIN, mode: "video", steps: [{ body: "Look" }] };

function area() {
	const held = new Map<string, unknown>();
	return {
		get: async (keys: string | string[] | null) =>
			keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)])),
		set: async (items: Record<string, unknown>) => {
			for (const [key, value] of Object.entries(items)) held.set(key, value);
		},
		remove: async (keys: string | string[]) => {
			for (const key of Array.isArray(keys) ? keys : [keys]) held.delete(key);
		},
	};
}

let tabUrl: string;
let tabFrames: { frameId: number; parentFrameId: number; url: string }[] | undefined;
let storageData: Record<string, unknown>;
let tabMessages: unknown[][];
let runtimeMessages: { type?: string; target?: string; reason?: string }[];
let updated: ((tabId: number, change: { url?: string; status?: string }) => void)[];
let committed: ((details: { tabId: number; frameId: number }) => void)[];
const getMediaStreamId = mock(async () => "stream");

type List = { readable: boolean; sites: string[] } | null;

function harness(list: List = { readable: true, sites: [] }) {
	const session = area();
	if (list) void session.set({ [CONFIG_READABLE_KEY]: list.readable, [`${CONFIG_SITES_PREFIX}earlier`]: list.sites });
	const allowances = createPhiAllowances({ storage: { session } });
	const frames = { webNavigation: { getAllFrames: async () => tabFrames ?? [{ frameId: 0, parentFrameId: -1, url: tabUrl }] } };
	const gate = createPhiGate({ siteAllow: { siteMarked: async (key) => key === "https://phi.test" }, allowances, storage: { session }, frames });
	return { allowances, gate };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
	(globalThis as any).indexedDB = new IDBFactory();
	(globalThis as any).IDBKeyRange = FakeIDBKeyRange;
	tabUrl = `${PLAIN}/start`;
	tabFrames = undefined;
	storageData = { [`demo_tour:${TAB}`]: { script, phase: "tutorial" } };
	tabMessages = [];
	runtimeMessages = [];
	updated = [];
	committed = [];
	getMediaStreamId.mockClear();
	(globalThis as any).chrome = {
		tabs: {
			get: mock(async (id: number) => ({ id, url: tabUrl })),
			sendMessage: mock((...args: unknown[]) => void tabMessages.push(args)),
			create: mock(async () => ({ id: 77 })),
			onUpdated: { addListener: (fn: (typeof updated)[number]) => updated.push(fn) },
		},
		webNavigation: { onCommitted: { addListener: (fn: (typeof committed)[number]) => committed.push(fn) } },
		tabCapture: { getMediaStreamId },
		offscreen: { closeDocument: mock(async () => undefined), createDocument: mock(async () => undefined) },
		commands: { getAll: mock(async () => []) },
		storage: {
			session: {
				get: async (key: string) => ({ [key]: { takeId: (storageData.demo_active_recording as { takeId?: string } | undefined)?.takeId, origins: [] } }),
				set: async () => undefined,
			},
			local: {
				get: mock(async (key: string) => ({ [key]: storageData[key] })),
				set: mock(async (items: Record<string, unknown>) => void Object.assign(storageData, items)),
				remove: mock(async (keys: string | string[]) => {
					for (const key of Array.isArray(keys) ? keys : [keys]) delete storageData[key];
				}),
			},
		},
		runtime: {
			id: "ext",
			getContexts: mock(async () => []),
			getURL: (path: string) => `chrome-extension://ext/${path}`,
			sendMessage: mock(async (msg: (typeof runtimeMessages)[number]) => void runtimeMessages.push(msg)),
		},
	};
});

describe("a stored video that waits for the last PHI check", () => {
	const store = () => saveRecording({ tabId: TAB, takeId: "take-1", slug: "s", planMarkdown: "", blob: new Blob(["v"]), createdAt: Date.now() });
	const report = (gate: ReturnType<typeof harness>["gate"]) => handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "take-1" });

	it("can be opened only after the check let it go", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, takeId: "take-1" };
		await store();
		expect(await openableRecording(TAB, openTake)).toBeUndefined();

		await report(gate);

		expect((await openableRecording(TAB, openTake))?.takeId).toBe("take-1");
	});

	it("cannot be opened when the check refuses it and it cannot be deleted", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, takeId: "take-1" };
		await store();
		tabUrl = `${PHI}/chart`;
		const real = indexedDB;
		Object.assign(globalThis, { indexedDB: { open: () => { throw new Error("the disk is full"); } } });
		await report(gate);
		Object.assign(globalThis, { indexedDB: real });

		expect(await hasRecording(TAB)).toBe(true);
		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(chrome.tabs.create).not.toHaveBeenCalled();
	});
});

describe("recording a PHI site", () => {
	it("refuses the record keypress, acquires no stream, and tells the tab", async () => {
		const { gate } = harness();
		tabUrl = `${PHI}/chart`;
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).not.toHaveBeenCalled();
		expect(getMediaStreamId).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("popup");
	});

	it("refuses the popup Record demo button with the reason", async () => {
		const { gate } = harness();
		tabUrl = `${PHI}/chart`;
		const start = mock(async () => undefined);
		const router = createRecordingRouter({ gate, startVideoRecording: start } as never);
		let reply: unknown;

		router({ type: CHAT_MSG.recordDemo, tabId: TAB } as never, { id: "ext", url: "chrome-extension://ext/popup.html" } as never, (value) => (reply = value));
		await flush();

		expect(start).not.toHaveBeenCalled();
		expect(reply).toMatchObject({ outcome: "refused" });
	});

	for (const level of ["capture", "all"] as const)
		it(`starts while the ${level} allowance is on`, async () => {
			const { gate, allowances } = harness();
			tabUrl = `${PHI}/chart`;
			await allowances.set(PHI, level);
			const start = mock(async () => undefined);

			await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

			expect(start).toHaveBeenCalledTimes(1);
		});

	it("refuses to start when a PHI frame of another origin is in the page, though the page has an allowance", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PLAIN, "all");
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
		];
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("A frame of this page is on");
	});

	it("starts when the PHI frame has an allowance of its own origin", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PHI, "capture");
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
		];
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).toHaveBeenCalledTimes(1);
	});

	it("refuses to start when the frames cannot be listed", async () => {
		const { gate } = harness();
		tabFrames = [];
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("frames of this page cannot be listed");
	});

	it("refuses to record before the daemon has sent the list, and when it could not read config.toml", async () => {
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, harness(null).gate);
		expect(JSON.stringify(tabMessages)).toContain("has not sent its PHI site list");
		tabMessages = [];
		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, harness({ readable: false, sites: [] }).gate);

		expect(JSON.stringify(tabMessages)).toContain("could not read config.toml");
		expect(start).not.toHaveBeenCalled();
		expect(getMediaStreamId).not.toHaveBeenCalled();
	});

	it("refuses a site from the daemon's config list, and records it while the popup allowance is on", async () => {
		const { gate, allowances } = harness({ readable: true, sites: [PLAIN] });
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);
		expect(start).not.toHaveBeenCalled();
		await allowances.set(PLAIN, "capture");
		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).toHaveBeenCalledTimes(1);
	});

	it("starts on a site that is not PHI", async () => {
		const { gate } = harness();
		const start = mock(async () => undefined);

		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, gate);

		expect(start).toHaveBeenCalledTimes(1);
	});
});

describe("a recording that is running", () => {
	const aborted = () => runtimeMessages.filter((msg) => msg.type === MSG.abortRecording);

	beforeEach(() => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false };
	});

	it("is dropped at once when its tab moves to a PHI site", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		tabUrl = `${PHI}/chart`;

		for (const listener of updated) listener(TAB, { url: tabUrl });
		await flush();

		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.target).toBe("offscreen");
		expect(aborted()[0]?.reason).toContain("PHI");
	});

	it("is not touched while its tab stays on a site that is not PHI", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of updated) listener(TAB, { url: `${PLAIN}/next` });
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("is dropped when the site becomes PHI during the take", async () => {
		const session = area();
		const allowances = createPhiAllowances({ storage: { session } });
		let marked = false;
		const marks: (() => void)[] = [];
		const gate = createPhiGate({ siteAllow: { siteMarked: async () => marked, onMark: (l) => marks.push(l) }, allowances, storage: { session } });
		watchRecordingForPhi(gate);
		tabUrl = `${PHI}/chart`;

		marked = true;
		for (const listener of marks) listener();
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("is dropped when the allowance ends during the take", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		watchRecordingForPhi(gate);
		await flush();
		expect(aborted()).toHaveLength(0);

		await allowances.set(PHI, "off");
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("is dropped when the allowance narrows to nothing, but not while any allowance stays", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "all");
		watchRecordingForPhi(gate);
		await allowances.set(PHI, "capture");
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("is dropped when a PHI frame of another origin appears in its tab during the take", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
		];

		for (const listener of committed) listener({ tabId: TAB, frameId: 3 });
		await flush();

		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.reason).toContain(`A frame of this page is on ${PHI}`);
	});

	it("is not touched by a frame of another site that is not PHI, or by a frame of another tab", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: "https://ads.example/embed" },
		];

		for (const listener of committed) listener({ tabId: TAB, frameId: 3 });
		for (const listener of committed) listener({ tabId: TAB + 1, frameId: 3 });
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("is dropped when the frames of its tab cannot be listed", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		tabFrames = [];

		for (const listener of committed) listener({ tabId: TAB, frameId: 3 });
		await flush();

		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.reason).toContain("frames of this page cannot be listed");
	});

	describe("that showed an allowed PHI page or frame before", () => {
		const take = () => {
			const takeId = crypto.randomUUID();
			storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId };
			return takeId;
		};
		const visit = async (gate: ReturnType<typeof harness>["gate"]) => {
			watchRecordingForPhi(gate);
			tabUrl = `${PHI}/chart`;
			for (const listener of updated) listener(TAB, { url: tabUrl });
			await flush();
			tabUrl = `${PLAIN}/next`;
			for (const listener of updated) listener(TAB, { url: tabUrl });
			await flush();
		};

		const visitPlain = async (gate: ReturnType<typeof harness>["gate"]) => {
			watchRecordingForPhi(gate);
			for (const listener of updated) listener(TAB, { url: tabUrl });
			await flush();
			expect(aborted()).toHaveLength(0);
		};

		it("is dropped when that allowance ends, though the tab left the page", async () => {
			const { gate, allowances } = harness();
			take();
			await allowances.set(PHI, "capture");
			await visit(gate);
			expect(aborted()).toHaveLength(0);

			await allowances.set(PHI, "off");
			await flush();

			expect(aborted()).toHaveLength(1);
			expect(aborted()[0]?.reason).toContain(PHI);
		});

		it("is dropped when that allowance ends and comes back before the check", async () => {
			const { gate, allowances } = harness();
			take();
			await allowances.set(PHI, "capture");
			await visit(gate);

			await Promise.all([allowances.set(PHI, "off"), allowances.set(PHI, "all")]);
			await flush();

			expect(aborted()[0]?.reason).toContain("ended");
		});

		it("is dropped when config.toml was unreadable for a moment before the check", async () => {
			const { gate } = harness();
			take();
			await visitPlain(gate);

			await Promise.all([gate.noteConfigList({ sites: [], readable: false }), gate.noteConfigList({ sites: [], readable: true })]);
			await flush();

			expect(aborted()[0]?.reason).toContain("config.toml");
		});

		it("is dropped when that allowance ends after the frame left the page", async () => {
			const { gate, allowances } = harness();
			take();
			await allowances.set(PHI, "capture");
			watchRecordingForPhi(gate);
			tabFrames = [{ frameId: 0, parentFrameId: -1, url: tabUrl }, { frameId: 3, parentFrameId: 0, url: `${PHI}/embed` }];
			for (const listener of committed) listener({ tabId: TAB, frameId: 3 });
			await flush();
			tabFrames = undefined;

			await allowances.set(PHI, "off");
			await flush();

			expect(aborted()).toHaveLength(1);
		});

		it("is dropped when the daemon lists a site that it showed before", async () => {
			const { gate } = harness();
			take();
			await visit(gate);
			runtimeMessages = [];
			const other = harness();
			take();
			watchRecordingForPhi(other.gate);
			tabUrl = "https://clinic.test/a";
			for (const listener of updated.slice(-1)) listener(TAB, { url: tabUrl });
			await flush();
			tabUrl = `${PLAIN}/next`;
			expect(aborted()).toHaveLength(0);

			await other.gate.noteConfigList({ sites: ["https://clinic.test"], readable: true });
			await flush();

			expect(aborted()).toHaveLength(1);
		});

		it("is not kept at the end, also when the service worker restarted since", async () => {
			const { gate } = harness();
			const takeId = take();
			(globalThis as any).chrome.storage.session = { get: async (key: string) => ({ [key]: { takeId, origins: [PHI] } }), set: async () => undefined };
			await saveRecording({ tabId: TAB, takeId, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

			await handleRecordingSaved(true, undefined, gate);

			expect(await hasRecording(TAB)).toBe(false);
		});
	});

	it("is not opened for review when a PHI frame is in the tab at the end", async () => {
		const { gate } = harness();
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
		];
		await saveRecording({ tabId: TAB, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

		await handleRecordingSaved(true, undefined, gate);

		expect(await hasRecording(TAB)).toBe(false);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	it("is not opened for review when its tab is on a PHI site at the end", async () => {
		const { gate } = harness();
		tabUrl = `${PHI}/chart`;
		await saveRecording({ tabId: TAB, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

		await handleRecordingSaved(true, undefined, gate);

		expect(await hasRecording(TAB)).toBe(false);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("PHI");
	});

	it("is opened for review when its tab is not on a PHI site", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "plain" };
		await saveRecording({ tabId: TAB, takeId: "plain", blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

		await handleRecordingSaved(true, undefined, gate);

		expect(await hasRecording(TAB)).toBe(true);
		expect((globalThis as any).chrome.tabs.create).toHaveBeenCalled();
	});
});
