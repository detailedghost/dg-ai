import { beforeEach, describe, expect, it, mock } from "bun:test";
import { IDBKeyRange as FakeIDBKeyRange, IDBFactory } from "fake-indexeddb";
import { CONFIG_LIST_KEY, createPhiAllowances, createPhiGate } from "@/lib/background/phi-allowance";
import { createRecordingRouter, maybeStartRecording } from "@/lib/background/recording";
import { MSG } from "@/lib/demo-messages";
import type { TourScript } from "@/lib/demo-types";
import { handleRecordingSaved, watchRecordingForPhi } from "@/lib/features/demo-recorder";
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
let storageData: Record<string, unknown>;
let tabMessages: unknown[][];
let runtimeMessages: { type?: string; target?: string; reason?: string }[];
let updated: ((tabId: number, change: { url?: string; status?: string }) => void)[];
const getMediaStreamId = mock(async () => "stream");

type List = { readable: boolean; sites: string[] } | null;

function harness(list: List = { readable: true, sites: [] }) {
	const session = area();
	if (list) void session.set({ [CONFIG_LIST_KEY]: list });
	const allowances = createPhiAllowances({ storage: { session } });
	const gate = createPhiGate({ siteAllow: { siteMarked: async (key) => key === "https://phi.test" }, allowances, storage: { session } });
	return { allowances, gate };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
	(globalThis as any).indexedDB = new IDBFactory();
	(globalThis as any).IDBKeyRange = FakeIDBKeyRange;
	tabUrl = `${PLAIN}/start`;
	storageData = { [`demo_tour:${TAB}`]: { script, phase: "tutorial" } };
	tabMessages = [];
	runtimeMessages = [];
	updated = [];
	getMediaStreamId.mockClear();
	(globalThis as any).chrome = {
		tabs: {
			get: mock(async (id: number) => ({ id, url: tabUrl })),
			sendMessage: mock((...args: unknown[]) => void tabMessages.push(args)),
			create: mock(async () => ({ id: 77 })),
			onUpdated: { addListener: (fn: (typeof updated)[number]) => updated.push(fn) },
		},
		tabCapture: { getMediaStreamId },
		offscreen: { closeDocument: mock(async () => undefined), createDocument: mock(async () => undefined) },
		commands: { getAll: mock(async () => []) },
		storage: {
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
		await saveRecording({ tabId: TAB, blob: new Blob(["A"]), slug: "t", planMarkdown: "#", createdAt: Date.now() });

		await handleRecordingSaved(true, undefined, gate);

		expect(await hasRecording(TAB)).toBe(true);
		expect((globalThis as any).chrome.tabs.create).toHaveBeenCalled();
	});
});
