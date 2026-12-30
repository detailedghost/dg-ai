import { beforeEach, describe, expect, it, mock } from "bun:test";
import { IDBKeyRange as FakeIDBKeyRange, IDBFactory, IDBObjectStore as FakeIDBObjectStore } from "fake-indexeddb";
import { CONFIG_READABLE_KEY, CONFIG_SITES_PREFIX, createPhiAllowances, createPhiGate } from "@/lib/background/phi-allowance";
import { createRecordingRouter, maybeStartRecording } from "@/lib/background/recording";
import { MSG } from "@/lib/demo-messages";
import type { TourScript } from "@/lib/demo-types";
import { confirmDownload, handleClearForCapture, handleRecordingReady, handleRecordingSaved, keepRefusal, openTake, startVideoRecording, watchRecordingForPhi } from "@/lib/features/demo-recorder";
import { letGoTake, openableRecording } from "@/lib/features/recording-slot";
import { getRecording, hasRecording, saveRecording } from "@/utils/recording-db";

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

type Committed = (details: { tabId: number; frameId: number; url?: string }) => void;
type Updated = (tabId: number, change: { url?: string; status?: string }) => void;

let tabUrl: string;
let tabFrames: { frameId: number; parentFrameId: number; url: string }[] | undefined;
let storageData: Record<string, unknown>;
let tabMessages: Record<string, unknown>[];
let runtimeMessages: { type?: string; target?: string; reason?: string; takeId?: string }[];
let updated: Updated[];
let committed: Committed[];

function harness() {
	const session = area();
	void session.set({ [CONFIG_READABLE_KEY]: true, [`${CONFIG_SITES_PREFIX}earlier`]: [] });
	const allowances = createPhiAllowances({ storage: { session } });
	const frames = { webNavigation: { getAllFrames: async () => tabFrames ?? [{ frameId: 0, parentFrameId: -1, url: tabUrl }] } };
	const gate = createPhiGate({ siteAllow: { siteMarked: async (key) => key === "https://phi.test" }, allowances, storage: { session }, frames });
	return { allowances, gate };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const aborted = () => runtimeMessages.filter((msg) => msg.type === MSG.abortRecording);
const readConfig = async () => ({ color: "random" as const, voice: "af_heart", narration: "both" as const, videoQuality: "1440p" as const, theme: "dark" as const, closeGroupOnStop: true });
const cues = () => tabMessages.filter((msg) => msg.type === MSG.videoStart);

beforeEach(() => {
	(globalThis as any).indexedDB = new IDBFactory();
	(globalThis as any).IDBKeyRange = FakeIDBKeyRange;
	tabUrl = `${PLAIN}/start`;
	tabFrames = undefined;
	storageData = { demo_active_recording: { tabId: TAB, hideBody: false } };
	tabMessages = [];
	runtimeMessages = [];
	updated = [];
	committed = [];
	(globalThis as any).chrome = {
		tabs: {
			get: mock(async (id: number) => ({ id, url: tabUrl })),
			sendMessage: mock((_id: number, message: Record<string, unknown>) => void tabMessages.push(message)),
			create: mock(async () => ({ id: 77 })),
			onUpdated: { addListener: (fn: Updated) => updated.push(fn) },
		},
		webNavigation: { onCommitted: { addListener: (fn: Committed) => committed.push(fn) } },
		tabCapture: { getMediaStreamId: mock(async () => "stream") },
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

describe("a take is judged by the address of the navigation event", () => {
	it("is dropped when the tab commits to a PHI page and moves on before the check reads the tab", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();

		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.reason).toContain("PHI");
	});

	it("is dropped when the url change of the tab names a PHI page that the tab has left by the time of the check", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of updated) listener(TAB, { url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("is dropped when it showed a local file for a moment and the list was then lost and found", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PLAIN, "capture");
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "file" };
		watchRecordingForPhi(gate);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: "file:///tmp/a.html" });
		await flush();
		expect(aborted()).toHaveLength(0);

		void gate.noteConfigList({ sites: [], readable: false });
		void gate.noteConfigList({ sites: [], readable: true });
		await flush();

		expect(aborted().length).toBeGreaterThan(0);
	});

	it("is dropped when a frame commits to a PHI page and is gone before the frames are listed", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 3, url: `${PHI}/embed` });
		await flush();

		expect(tabFrames).toBeUndefined();
		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.reason).toContain("PHI");
	});

	it.each([[0, 1], [3, 0]])("counts a blank page only in the top frame (frame %p)", async (frameId, drops) => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId, url: "about:blank" });
		await flush();

		expect(aborted()).toHaveLength(drops);
	});

	it("is dropped for a PHI page that carries an allowance of another site only", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PLAIN, "all");
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("is kept when the event names a PHI page that has an allowance", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PHI, "capture");
		tabUrl = `${PHI}/patient/42`;
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("is kept when the event names a page that is not PHI", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PLAIN}/next` });
		for (const listener of updated) listener(TAB, { url: `${PLAIN}/next` });
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("is kept when the event is for another tab, even for a PHI address", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB + 1, frameId: 0, url: `${PHI}/patient/42` });
		for (const listener of updated) listener(TAB + 1, { url: `${PHI}/patient/42` });
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("still checks the tab when the event carries no address", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		tabUrl = `${PHI}/patient/42`;

		for (const listener of updated) listener(TAB, { status: "loading" });
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("is dropped after the service worker restarts, with the take only in storage and a new watcher", async () => {
		const first = harness();
		watchRecordingForPhi(first.gate);
		updated.length = 0;
		committed.length = 0;
		const restarted = harness();
		watchRecordingForPhi(restarted.gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();

		expect(aborted()).toHaveLength(1);
	});
});

const storeActiveTake = async () => {
	const { takeId } = storageData.demo_active_recording as { takeId?: string };
	await saveRecording({ tabId: TAB, takeId, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });
};

const KEY = `demo_let_go:${TAB}`;

const askToOpen = () =>
	new Promise<unknown>((resolve) => void createRecordingRouter({ openTake } as never)({ type: MSG.openTake, target: "background", tabId: TAB }, { id: "ext" } as never, resolve));

describe("a take that stops while the check of a short visit still runs", () => {
	const slow = (gate: ReturnType<typeof harness>["gate"]) => {
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const captureRefusal: typeof gate.captureRefusal = async (url, ...rest) => {
			if (url?.startsWith(PHI)) await held;
			return gate.captureRefusal(url, ...rest);
		};
		return { gate: { ...gate, captureRefusal }, release: () => release() };
	};
	const visit = () => {
		for (const listener of committed) listener({ tabId: TAB, frameId: 3, url: `${PHI}/embed` });
	};

	beforeEach(() => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "short" };
	});

	it("is not opened for review", async () => {
		const h = slow(harness().gate);
		watchRecordingForPhi(h.gate);
		visit();

		await storeActiveTake();
		const done = handleRecordingSaved(true, undefined, h.gate);
		await flush();
		h.release();
		await done;

		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	it("is dropped when that check cannot read which take runs", async () => {
		const { gate } = harness();
		watchRecordingForPhi(gate);
		const local = (globalThis as any).chrome.storage.local;
		const get = local.get;
		local.get = mock(async () => Promise.reject(new Error("storage is gone")));
		visit();
		await flush();
		local.get = get;

		expect(aborted()).toHaveLength(1);
		expect(await keepRefusal(TAB, "short", gate)).toContain("could not be checked");
		await storeActiveTake();
		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "short" });
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	it.each([
		["right after the last check", (end: () => void) => {
			const local = (globalThis as any).chrome.storage.local;
			const get = local.get;
			return () => {
				local.get = async (key: string) => ((local.get = get), end(), get(key));
			};
		}],
		["while the stored video is looked up", (end: () => void) => {
			const db = (globalThis as any).indexedDB;
			const open = db.open.bind(db);
			return () => {
				db.open = (...args: unknown[]) => ((db.open = open), end(), open(...args));
			};
		}],
	])("is deleted when the allowance ends %s", async (when, arm) => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: when };
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		await storeActiveTake();
		watchRecordingForPhi(gate);
		const next = arm(() => void allowances.set(PHI, "off"));
		let armed = false;
		const tabRefusal: typeof gate.tabRefusal = async (...args) => {
			const refusal = await gate.tabRefusal(...args);
			if (!armed) next();
			armed = true;
			return refusal;
		};

		await handleRecordingSaved(true, undefined, { ...gate, tabRefusal }, { tabId: TAB, takeId: when });

		expect(await hasRecording(TAB)).toBe(false);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain(PHI);
		expect(storageData.demo_active_recording).toBeUndefined();
	});

	it("is deleted when the allowance ends while the decision to open it is written", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "written" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		const local = (globalThis as any).chrome.storage.local;
		const set = local.set;
		local.set = mock(async (items: Record<string, unknown>) => {
			if (Object.keys(items).some((key) => key.startsWith("demo_let_go:"))) {
				local.set = set;
				void allowances.set(PHI, "off");
			}
			return set(items);
		});

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "written" });
		await flush();

		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(await hasRecording(TAB)).toBe(false);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain(PHI);
	});

	it("is named as not settled, with its slot held, before the write that opens it", async () => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "steps" };
		await storeActiveTake();
		const local = (globalThis as any).chrome.storage.local;
		const set = local.set;
		const seen: unknown[] = [];
		local.set = async (items: Record<string, unknown>) => {
			await set(items);
			if (KEY in items) seen.push({ marker: items[KEY], slot: storageData.demo_active_recording, open: (await openableRecording(TAB, letGoTake))?.takeId });
		};

		await handleRecordingSaved(true, undefined, harness().gate, { tabId: TAB, takeId: "steps" });

		expect(seen).toEqual([
			{ marker: { unsettled: "steps" }, slot: { tabId: TAB, hideBody: false, takeId: "steps" }, open: undefined },
			{ marker: "steps", slot: null, open: "steps" },
		]);
	});

	it("opens for no reader when the allowance ends while the write that opens it is done", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "reader" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		const local = (globalThis as any).chrome.storage.local;
		const set = local.set;
		const readers: Promise<unknown>[] = [];
		local.set = async (items: Record<string, unknown>) => {
			await set(items);
			if (typeof items[KEY] !== "string") return;
			readers.push(openableRecording(TAB, openTake), confirmDownload(TAB), askToOpen());
			void allowances.set(PHI, "off");
		};

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "reader" });

		expect(await Promise.all(readers)).toEqual([undefined, { ok: false, error: "no recording found" }, {}]);
		expect(storageData[KEY]).toBeUndefined();
		expect(await hasRecording(TAB)).toBe(false);
		expect(JSON.stringify(tabMessages)).toContain(PHI);
	});

	it("is judged again when another check begins during the check after the write that opens it", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "twice" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		const local = (globalThis as any).chrome.storage.local;
		const set = local.set;
		let opened = false;
		local.set = async (items: Record<string, unknown>) => {
			await set(items);
			if (typeof items[KEY] !== "string") return;
			opened = true;
			for (const listener of updated) listener(TAB, { status: "complete" });
		};
		let ended = false;
		const tabRefusal: typeof gate.tabRefusal = async (...args) => {
			const refusal = await gate.tabRefusal(...args);
			if (opened && !ended) {
				ended = true;
				void allowances.set(PHI, "off");
			}
			return refusal;
		};

		await handleRecordingSaved(true, undefined, { ...gate, tabRefusal }, { tabId: TAB, takeId: "twice" });

		expect(ended).toBe(true);
		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(await hasRecording(TAB)).toBe(false);
	});

	const atRelease = (then: () => unknown) => {
		const local = (globalThis as any).chrome.storage.local;
		const set = local.set;
		local.set = async (items: Record<string, unknown>) => {
			await set(items);
			if (typeof items[KEY] !== "string") return;
			local.set = set;
			await then();
		};
	};

	it("is dropped for a short PHI visit that begins while the write that opens it is done", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "visit" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		atRelease(visit);

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "visit" });

		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(await hasRecording(TAB)).toBe(false);
		expect(chrome.tabs.create).not.toHaveBeenCalled();
	});

	it("lets no other tab start a take while the write that opens it is done", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "held" };
		storageData[`demo_tour:${TAB + 1}`] = { script, phase: "tutorial" };
		await storeActiveTake();
		const start = mock(async () => undefined);
		atRelease(() => maybeStartRecording({ id: TAB + 1 } as chrome.tabs.Tab, start, gate));

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "held" });

		expect(start).not.toHaveBeenCalled();
		expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
	});

	it("tells the review page which take it may open after the decision", async () => {
		const { gate } = harness();
		expect(await askToOpen()).toEqual({});
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "asked" };
		await storeActiveTake();

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "asked" });

		expect(await askToOpen()).toEqual({ takeId: "asked" });
	});

	it("stays closed when the allowance ends at the last moment and the video cannot be deleted", async () => {
		const { gate, allowances } = harness();
		tabUrl = `${PHI}/chart`;
		await allowances.set(PHI, "capture");
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "last" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		const store = FakeIDBObjectStore.prototype as any;
		const { get, delete: remove } = store;
		store.delete = () => {
			throw new Error("the disk is full");
		};
		store.get = function (...args: unknown[]) {
			store.get = get;
			const request = get.apply(this, args);
			request.addEventListener("success", () => void allowances.set(PHI, "off"));
			return request;
		};

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "last" });
		Object.assign(store, { get, delete: remove });

		expect(await hasRecording(TAB)).toBe(true);
		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(chrome.tabs.create).not.toHaveBeenCalled();
	});

	it("stays closed when it was refused and could not be deleted, also when the next take of the tab begins", async () => {
		const { gate } = harness();
		await storeActiveTake();
		tabUrl = `${PHI}/chart`;
		const store = FakeIDBObjectStore.prototype as any;
		const { delete: remove } = store;
		store.delete = () => {
			throw new Error("the disk is full");
		};
		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "short" });
		store.delete = remove;
		expect((await getRecording(TAB))?.takeId).toBe("short");
		expect(await openableRecording(TAB, openTake)).toBeUndefined();

		await startVideoRecording(TAB, script, readConfig);

		expect(await openableRecording(TAB, openTake)).toBeUndefined();
	});

	it("says so and stays closed when the storage does not take the decision", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "full" };
		await storeActiveTake();
		Object.assign(chrome.storage.local, { set: async () => Promise.reject(new Error("the storage is full")) });

		await handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "full" });

		expect(await openableRecording(TAB, openTake)).toBeUndefined();
		expect(chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("the storage is full");
		expect(storageData.demo_active_recording).toBeUndefined();
	});

	it.each([
		["is missing", undefined],
		["belongs to another take", { takeId: "older", origins: [] }],
		["is damaged", { takeId: "short", origins: [42] }],
		["holds a string that is no origin", { takeId: "short", origins: ["not an address"] }],
	])("is refused in a new worker when the record of the origins that it showed %s", async (_, held) => {
		const fresh: typeof import("@/lib/features/demo-recorder") = await import(`@/lib/features/demo-recorder?worker=${crypto.randomUUID()}`);
		const { gate } = harness();
		(globalThis as any).chrome.storage.session.get = async (key: string) => (held ? { [key]: held } : {});
		await storeActiveTake();

		await fresh.handleRecordingSaved(true, undefined, gate, { tabId: TAB, takeId: "short" });

		expect(await hasRecording(TAB)).toBe(false);
		expect(chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("could not be checked");
	});

	it("is opened while another tab loads page after page", async () => {
		const { gate } = harness();
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "busy" };
		await storeActiveTake();
		watchRecordingForPhi(gate);
		let judged = 0;
		const db = (globalThis as any).indexedDB;
		const open = db.open.bind(db);
		db.open = (...args: unknown[]) => {
			for (const listener of committed) listener({ tabId: TAB + 1, frameId: 0, url: `${PLAIN}/other` });
			return open(...args);
		};
		const tabRefusal: typeof gate.tabRefusal = async (...args) => (++judged > 5 ? "judged too often" : gate.tabRefusal(...args));

		await handleRecordingSaved(true, undefined, { ...gate, tabRefusal }, { tabId: TAB, takeId: "busy" });

		expect(judged).toBe(1);
		expect((globalThis as any).chrome.tabs.create).toHaveBeenCalledTimes(1);
	});

	it.each([
		["is gone", undefined],
		["belongs to another take", "another"],
	])("opens no review when its stored video %s", async (_, held) => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "lost" };
		if (held) await saveRecording({ tabId: TAB, takeId: held, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

		await handleRecordingSaved(true, undefined, harness().gate, { tabId: TAB, takeId: "lost" });

		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("no longer stored");
		expect(storageData.demo_active_recording).toBeUndefined();
		expect(await hasRecording(TAB)).toBe(held !== undefined);
	});

	it("may not be written to disk", async () => {
		const h = slow(harness().gate);
		watchRecordingForPhi(h.gate);
		visit();
		const router = createRecordingRouter({ gate: h.gate, keepRefusal } as never);
		let reply: unknown;

		expect(router({ type: MSG.keepRecording, target: "background", tabId: TAB, takeId: "short" }, { id: "ext" } as never, (value) => (reply = value))).toBe(true);
		await flush();
		expect(reply).toBeUndefined();
		h.release();
		await flush();

		expect(reply).toMatchObject({ ok: false, error: expect.stringContaining(PHI) });
	});
});

describe("two takes in one tab", () => {
	const router = (gate = harness().gate) => createRecordingRouter({ gate, keepRefusal, handleRecordingSaved } as never);

	it("lets a finished take not go to disk under the id of the next one", async () => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "second" };
		let reply: unknown;

		router()({ type: MSG.keepRecording, target: "background", tabId: TAB, takeId: "first" }, { id: "ext" } as never, (value) => (reply = value));
		await flush();

		expect(reply).toMatchObject({ ok: false });
	});

	it.each([true, false])("keeps the slot of the next take when the first reports saved: %s", async (saved) => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "second" };

		router()({ type: MSG.recordingSaved, target: "background", saved, tabId: TAB, takeId: "first" }, { id: "ext" } as never, () => undefined);
		await flush();

		expect(storageData.demo_active_recording).toMatchObject({ takeId: "second" });
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	const stored = async (takeId: string) => {
		await saveRecording({ tabId: TAB, takeId, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });
	};

	it.each([
		["keeps the stored take of the next one when a late report names the first", "second", "second", true],
		["removes the stored take that a late report names", "second", "first", false],
		["removes a stored take whose slot is gone", undefined, "first", false],
	])("%s", async (_, active, held, kept) => {
		if (active) storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: active };
		await stored(held);

		await handleRecordingSaved(true, undefined, harness().gate, { tabId: TAB, takeId: "first" });

		expect(await hasRecording(TAB)).toBe(kept);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	it.each([
		["refuses the first", async () => `${PHI} is a PHI site.`],
		["lets the first through", async () => undefined],
	])("leaves the next take alone when it began during the last check, which %s", async (_, verdict) => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "first" };
		const { gate } = harness();
		const next: typeof gate.tabRefusal = async () => {
			storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "second" };
			await stored("second");
			return verdict();
		};

		await handleRecordingSaved(true, undefined, { ...gate, tabRefusal: next }, { tabId: TAB, takeId: "first" });

		expect(await hasRecording(TAB)).toBe(true);
		expect(storageData.demo_active_recording).toMatchObject({ takeId: "second" });
		expect(tabMessages).toEqual([]);
		expect((globalThis as any).chrome.tabs.create).not.toHaveBeenCalled();
	});

	const begin = async (start: () => Promise<void>) => {
		storageData[`demo_tour:${TAB}`] = { script, phase: "tutorial" };
		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, start, harness().gate);
	};

	it("refuses a second start while the recorder is busy with the first", async () => {
		(globalThis as any).chrome.runtime.sendMessage = async (msg: { type?: string }) => (msg.type === MSG.recorderBusy ? { busy: true } : undefined);
		const start = mock(async () => undefined);

		await begin(start);

		expect(start).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("already");
	});

	it("refuses a second start until the last check of the first take is done, and opens the first", async () => {
		storageData.demo_active_recording = { tabId: TAB, hideBody: false, takeId: "first" };
		await stored("first");
		const { gate } = harness();
		const start = mock(async () => undefined);
		let during = 0;
		const tabRefusal: typeof gate.tabRefusal = async () => {
			if (during++ === 0) await begin(start);
			return undefined;
		};

		await handleRecordingSaved(true, undefined, { ...gate, tabRefusal }, { tabId: TAB, takeId: "first" });

		expect(start).not.toHaveBeenCalled();
		expect(JSON.stringify(tabMessages)).toContain("already");
		expect((globalThis as any).chrome.tabs.create).toHaveBeenCalledTimes(1);

		await begin(start);
		expect(start).toHaveBeenCalledTimes(1);
	});

	it("refuses a second start while the first is being prepared", async () => {
		const start = mock(async () => undefined);

		await Promise.all([begin(start), begin(start)]);

		expect(start).toHaveBeenCalledTimes(1);
	});
});

describe("the origins that a take shows before its capture is live", () => {
	const embed = [
		{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
		{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
	];

	it("count for the whole take when they were there at the record gesture", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PHI, "capture");
		storageData = { [`demo_tour:${TAB}`]: { script, phase: "tutorial" } };
		tabFrames = embed;
		watchRecordingForPhi(gate);
		await maybeStartRecording({ id: TAB } as chrome.tabs.Tab, (tabId, tour, _config, seen) => startVideoRecording(tabId, tour, readConfig, seen), gate);
		tabFrames = undefined;
		await handleRecordingReady([1], gate);
		expect(aborted()).toHaveLength(0);

		await allowances.set(PHI, "off");
		await flush();

		expect(aborted()).toHaveLength(1);
	});

	it("are checked right before the capture, so a PHI frame that came since the gesture stops it", async () => {
		const { gate } = harness();
		tabFrames = embed;

		await handleClearForCapture(gate);

		expect(aborted()).toHaveLength(1);
		expect(tabMessages.filter((msg) => msg.type === MSG.videoClearUi)).toHaveLength(0);
	});
});

describe("a check that ends after its take", () => {
	const late = () => {
		const { gate } = harness();
		let answer: (refusal: string) => void = () => undefined;
		const slow = { ...gate, captureRefusal: () => new Promise<string>((resolve) => (answer = resolve)) };
		storageData = { demo_active_recording: { tabId: TAB, hideBody: false, takeId: "first" } };
		return { slow, end: () => answer("The page is PHI.") };
	};
	const retry = () => void (storageData = { demo_active_recording: { tabId: TAB, hideBody: false, takeId: "second" } });

	it("leaves the next take of the same tab alone", async () => {
		const { slow, end } = late();
		watchRecordingForPhi(slow);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/a` });
		await flush();
		retry();
		end();
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("drops its own take", async () => {
		const { slow, end } = late();
		watchRecordingForPhi(slow);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/a` });
		await flush();
		end();
		await flush();

		expect(aborted()).toMatchObject([{ takeId: "first" }]);
	});

	it("leaves the first take of a new worker alone when a check from before it fails", async () => {
		const fresh: typeof import("@/lib/features/demo-recorder") = await import(`@/lib/features/demo-recorder?worker=${crypto.randomUUID()}`);
		const { gate } = harness();
		(globalThis as any).chrome.storage.session = area();
		fresh.watchRecordingForPhi(gate);
		const { get } = chrome.storage.local;
		let fail: () => void = () => undefined;
		Object.assign(chrome.storage.local, { get: () => new Promise((_, reject) => (fail = () => reject(new Error("the storage is busy")))) });
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PLAIN}/a` });
		Object.assign(chrome.storage.local, { get });

		await fresh.startVideoRecording(TAB, script, readConfig);
		fail();
		await flush();

		expect(aborted()).toHaveLength(0);
	});

	it("does not replace the origins that the next take showed", async () => {
		const { gate } = harness();
		const session = area();
		(globalThis as any).chrome.storage.session = session;
		let answer: () => void = () => undefined;
		const slow = { ...gate, captureRefusal: () => new Promise<undefined>((resolve) => (answer = () => resolve(undefined))) };
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(slow);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PLAIN}/a` });
		await flush();
		await startVideoRecording(TAB, script, readConfig, new Set([PHI]));
		answer();
		await flush();

		const { takeId } = storageData.demo_active_recording as { takeId: string };
		expect((await session.get("demo_shown_origins")).demo_shown_origins).toEqual({ takeId, origins: [PHI] });
	});

	it("does not stop the next take when it fails", async () => {
		const { gate } = harness();
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(gate);
		let fail: () => void = () => undefined;
		const get = (globalThis as any).chrome.storage.local.get;
		(globalThis as any).chrome.storage.local.get = () => new Promise((_, reject) => (fail = () => reject(new Error("the storage is busy"))));
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PLAIN}/a` });
		(globalThis as any).chrome.storage.local.get = get;
		await startVideoRecording(TAB, script, readConfig);
		fail();
		await flush();

		expect(aborted()).toHaveLength(0);
		expect(await keepRefusal(TAB, (storageData.demo_active_recording as { takeId: string }).takeId, gate)).toBeUndefined();
	});
});

describe("the background answers if a take may be written to disk", () => {
	const ask = async (tabId = TAB, gate: ReturnType<typeof harness>["gate"] | undefined = harness().gate) => {
		let reply: unknown;
		createRecordingRouter({ gate, keepRefusal } as never)({ type: MSG.keepRecording, target: "background", tabId }, { id: "ext" } as never, (value) => (reply = value));
		await flush();
		return reply;
	};

	it("lets a take of a page that is not PHI through", async () => {
		expect(await ask()).toEqual({ ok: true });
	});

	it("refuses when the tab shows a PHI page", async () => {
		tabUrl = `${PHI}/patient/42`;

		expect(await ask()).toMatchObject({ ok: false });
	});

	it("refuses when no take runs for the tab", async () => {
		expect(await ask(TAB + 1)).toMatchObject({ ok: false });
		storageData = {};
		expect(await ask()).toMatchObject({ ok: false });
	});
});

describe("a take is checked again when the capture goes live", () => {
	it("drops the take and sends no start cue when the tab shows a PHI page", async () => {
		const { gate } = harness();
		tabUrl = `${PHI}/patient/42`;

		await handleRecordingReady([1000], gate);

		expect(cues()).toHaveLength(0);
		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.reason).toContain("PHI");
	});

	it("drops the take when a PHI frame of another origin is in the page", async () => {
		const { gate } = harness();
		tabFrames = [
			{ frameId: 0, parentFrameId: -1, url: `${PLAIN}/start` },
			{ frameId: 3, parentFrameId: 0, url: `${PHI}/embed` },
		];

		await handleRecordingReady([1000], gate);

		expect(cues()).toHaveLength(0);
		expect(aborted()).toHaveLength(1);
	});

	it("drops the take when the check cannot be made", async () => {
		const { gate } = harness();
		const broken = { ...gate, tabRefusal: async () => Promise.reject(new Error("storage is unavailable")) };

		await handleRecordingReady([1000], broken);

		expect(cues()).toHaveLength(0);
		expect(aborted()).toHaveLength(1);
	});

	it("cues the tab when the page is not PHI", async () => {
		const { gate } = harness();

		await handleRecordingReady([1000, 2000], gate);

		expect(cues()).toHaveLength(1);
		expect(aborted()).toHaveLength(0);
	});

	it("cues the tab when the PHI page has an allowance", async () => {
		const { gate, allowances } = harness();
		await allowances.set(PHI, "capture");
		tabUrl = `${PHI}/patient/42`;

		await handleRecordingReady([1000], gate);

		expect(cues()).toHaveLength(1);
	});

	it("drops the take when the router forwards the ready message of a take on a PHI page", async () => {
		const { gate } = harness();
		tabUrl = `${PHI}/patient/42`;
		const route = createRecordingRouter({ gate, handleRecordingReady } as never);

		route({ type: MSG.recordingReady, target: "background", durations: [1000] } as never, {} as never, () => undefined);
		await flush();

		expect(cues()).toHaveLength(0);
		expect(aborted()).toHaveLength(1);
	});

	it("does nothing when no take is active", async () => {
		const { gate } = harness();
		storageData = {};
		tabUrl = `${PHI}/patient/42`;

		await handleRecordingReady([1000], gate);

		expect(cues()).toHaveLength(0);
		expect(aborted()).toHaveLength(0);
	});
});

describe("an abort names the take it is for", () => {

	it("gives each take its own id, in the active record and in the start message", async () => {
		await startVideoRecording(TAB, script, readConfig);
		const start = runtimeMessages.find((msg) => msg.type === MSG.startRecording);
		const first = (storageData.demo_active_recording as { takeId?: string }).takeId;
		storageData = {};
		await startVideoRecording(TAB, script, readConfig);

		expect(typeof first).toBe("string");
		expect(start?.takeId).toBe(first);
		expect((storageData.demo_active_recording as { takeId?: string }).takeId).not.toBe(first);
	});

	it("sends the id of the active take with the abort", async () => {
		const { gate } = harness();
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(gate);

		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		await flush();

		expect(aborted()).toHaveLength(1);
		expect(aborted()[0]?.takeId).toBe((storageData.demo_active_recording as { takeId?: string }).takeId);
	});
});

describe("a saved take whose id was aborted", () => {
	const readConfig = async () => ({ color: "random" as const, voice: "af_heart", narration: "both" as const, videoQuality: "1440p" as const, theme: "dark" as const, closeGroupOnStop: true });
	const errors = () => tabMessages.filter((msg) => msg.type === MSG.videoError);
	const reviews = () => (globalThis as any).chrome.tabs.create.mock.calls.length;

	it("is refused when the tab left the PHI page before the save was reported", async () => {
		const { gate } = harness();
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(gate);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();

		await storeActiveTake();
		await handleRecordingSaved(true, undefined, gate);

		expect(reviews()).toBe(0);
		expect(errors()).toHaveLength(1);
		expect(String(errors()[0]?.error)).toContain("PHI");
	});

	it("is refused after two quick starts, because the abort names the second take", async () => {
		const { gate } = harness();
		await startVideoRecording(TAB, script, readConfig);
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(gate);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();

		await storeActiveTake();
		await handleRecordingSaved(true, undefined, gate);

		expect(reviews()).toBe(0);
		expect(errors()).toHaveLength(1);
	});

	it("does not refuse the next take", async () => {
		const { gate } = harness();
		await startVideoRecording(TAB, script, readConfig);
		watchRecordingForPhi(gate);
		for (const listener of committed) listener({ tabId: TAB, frameId: 0, url: `${PHI}/patient/42` });
		tabUrl = `${PLAIN}/next`;
		await flush();
		storageData = {};
		await startVideoRecording(TAB, script, readConfig);

		await storeActiveTake();
		await handleRecordingSaved(true, undefined, gate);

		expect(reviews()).toBe(1);
		expect(errors()).toHaveLength(0);
	});
});
