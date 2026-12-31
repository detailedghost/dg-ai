import { describe, expect, it, mock } from "bun:test";
import { CONFIG_READABLE_KEY, CONFIG_SITES_PREFIX, createPhiAllowances, createPhiGate } from "@/lib/background/phi-allowance";
import { createProtoHandler, registerProto, type ProtoBrowserApi } from "@/lib/background/proto";
import { PROTO_CAPTURE_PREVIEW, PROTO_HAS_PENDING, PROTO_NOT_READY, PROTO_SAVE_STYLE_GUIDE, PROTO_SAVE_VERDICT } from "@/lib/features/prototype";

const PHI = "https://chart.phi.test";
const OTHER = "https://plain.test";
let nextTab = 100;
const WINDOW = 2;
const PREVIEW = `data:image/jpeg;base64,${"A".repeat(40)}`;

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;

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

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

type List = { readable: boolean; sites: string[] } | null;

function harness({ tabUrl = `${PHI}/chart`, list = { readable: true, sites: [] } }: { tabUrl?: string; list?: List } = {}) {
	const TAB = nextTab++;
	const session = area();
	if (list) void session.set({ [CONFIG_READABLE_KEY]: list.readable, [`${CONFIG_SITES_PREFIX}earlier`]: list.sites });
	const allowances = createPhiAllowances({ storage: { session } });
	const activated: ((info: { tabId: number; windowId: number }) => void)[] = [];
	const state: { shown?: number; url: string; afterCapture: () => Promise<void>; frames?: { frameId: number; parentFrameId: number; url: string }[] } = { url: tabUrl, afterCapture: async () => {} };
	const frames = { webNavigation: { getAllFrames: async () => state.frames ?? [{ frameId: 0, parentFrameId: -1, url: state.url }] } };
	const gate = createPhiGate({ siteAllow: { siteMarked: async (key) => key === "https://phi.test" }, allowances, storage: { session }, frames });
	let listener!: Listener;
	const created: string[] = [];
	const committed: ((details: { tabId: number; frameId?: number; url?: string }) => void)[] = [];
	const api = {
		tabs: {
			create: mock(async ({ url }: { url: string }) => {
				created.push(url);
				return { id: TAB, windowId: WINDOW, url };
			}),
			get: mock(async () => ({ id: TAB, url: state.url })),
			captureVisibleTab: mock(async () => {
				await state.afterCapture();
				return PREVIEW;
			}),
			query: mock(async () => [{ id: state.shown ?? TAB, windowId: WINDOW, url: state.url }]),
			remove: mock(async () => {}),
			onRemoved: { addListener: () => {} },
			onActivated: { addListener: (fn: (typeof activated)[number]) => void activated.push(fn), removeListener: (fn: (typeof activated)[number]) => void activated.splice(activated.indexOf(fn), 1) },
		},
		webNavigation: { onCommitted: { addListener: (fn: (details: { tabId: number; frameId?: number; url?: string }) => void) => void committed.push(fn) } },
		runtime: { onMessage: { addListener: (fn: Listener) => (listener = fn) } },
	} as unknown as ProtoBrowserApi;
	registerProto({ browserApi: api, gate });
	const handler = createProtoHandler({ browserApi: api, gate });
	const start = (phase: "scrape" | "plant" = "scrape", markedUrl = `${PHI}/chart`, extra: Record<string, unknown> = {}) =>
		handler({ request: { phase, slug: "s", markedUrl, ...extra }, progress: () => {}, signal: new AbortController().signal } as never);
	const send = (message: unknown, reply: (value: unknown) => void, url = state.url) => listener(message, { tab: { id: TAB, windowId: WINDOW, url } }, reply);
	const report = async (message: unknown, url = state.url) => {
		let reply: unknown;
		send(message, (value) => (reply = value), url);
		await flush();
		return reply;
	};
	const activate = (tabId: number, windowId = WINDOW) => {
		if (windowId === WINDOW) state.shown = tabId;
		for (const fn of [...activated]) fn({ tabId, windowId });
	};
	return { activate, activated, allowances, gate, api, created, state, start, send, report, committed, TAB };
}

const refused = (result: unknown) => (result as { ok: boolean; error?: string });

describe("dg proto --ext on a PHI site", () => {
	for (const phase of ["scrape", "plant"] as const)
		it(`refuses a ${phase} and opens no tab`, async () => {
			const h = harness();

			const result = refused(await h.start(phase));

			expect(result.ok).toBe(false);
			expect(result.error).toContain("popup");
			expect(h.created).toEqual([]);
		});

	it("opens the tab for a site that is not PHI", async () => {
		const h = harness();
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		expect(h.created).toEqual([`${OTHER}/page`]);
		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${OTHER}/login` } }, `${OTHER}/login`);
		expect(refused(await pending).ok).toBe(false);
	});

	it("refuses a prototype and opens no tab before the daemon has sent the list, without calling the site PHI", async () => {
		const h = harness({ list: null });

		const result = refused(await h.start("scrape", `${OTHER}/page`));

		expect(result.ok).toBe(false);
		expect(result.error).toContain("has not sent its PHI site list");
		expect(result.error).not.toContain("is a PHI site");
		expect(h.created).toEqual([]);
	});

	it("refuses a prototype when the daemon could not read config.toml", async () => {
		const h = harness({ list: { readable: false, sites: [] } });

		const result = refused(await h.start("scrape", `${OTHER}/page`));

		expect(result.error).toContain("could not read config.toml");
		expect(h.created).toEqual([]);
	});

	it("refuses a site from the daemon's config list, and lets the allowance of the popup open it", async () => {
		const h = harness({ tabUrl: `${OTHER}/page`, list: { readable: true, sites: [OTHER] } });

		const refusal = refused(await h.start("scrape", `${OTHER}/page`));
		await h.allowances.set(OTHER, "capture");
		void h.start("scrape", `${OTHER}/page`);
		await flush();

		expect(refusal.error).toContain("is a PHI site");
		expect(h.created).toEqual([`${OTHER}/page`]);
	});

	it("refuses a prototype when a PHI frame of another origin is in the page, and drops it when one appears", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();
		h.state.frames = [
			{ frameId: 0, parentFrameId: -1, url: `${OTHER}/page` },
			{ frameId: 5, parentFrameId: 0, url: `${PHI}/embed` },
		];

		for (const listener of h.committed) listener({ tabId: h.TAB });
		const result = refused(await pending);

		expect(result.ok).toBe(false);
		expect(result.error).toContain(`A frame of this page is on ${PHI}`);
	});

	it("takes no preview picture while a PHI frame is in the page", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		void h.start("plant", `${OTHER}/page`);
		await flush();
		h.state.frames = [
			{ frameId: 0, parentFrameId: -1, url: `${OTHER}/page` },
			{ frameId: 5, parentFrameId: 0, url: `${PHI}/embed` },
		];

		const reply = await h.report({ type: PROTO_CAPTURE_PREVIEW });

		expect(reply).toMatchObject({ saved: false });
		expect(h.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	const planted = async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		void h.start("plant", `${OTHER}/page`);
		await flush();
		return h;
	};

	it.each([
		["the allowance ends", async (h: ReturnType<typeof harness>) => void (await h.allowances.set(PHI, "off"))],
		["the tab shows another page", async (h: ReturnType<typeof harness>) => void (h.state.url = "https://other.phi.test/embed")],
	])("takes no picture when %s while the tab in front is read the last time", async (_, change) => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		void h.start("plant");
		await flush();
		const query = h.api.tabs.query as unknown as ReturnType<typeof mock>;
		const read = query.getMockImplementation() as () => Promise<unknown>;
		let reads = 0;
		query.mockImplementation(async () => {
			if (++reads === 2) {
				await change(h);
				await flush();
			}
			return read();
		});

		const reply = await h.report({ type: PROTO_CAPTURE_PREVIEW }).then(async (value) => (await flush(), value));

		expect(reads).toBe(2);
		expect(h.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
		expect(reply ?? { saved: false }).toMatchObject({ saved: false });
	});

	it("takes no picture when another tab comes to the front during the check", async () => {
		const h = await planted();
		const list = h.gate.tabRefusal;
		h.gate.tabRefusal = async (...args) => (h.activate(999), list(...args));

		const reply = await h.report({ type: PROTO_CAPTURE_PREVIEW });

		expect(reply).toMatchObject({ saved: false });
		expect(h.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
		expect(h.activated).toHaveLength(0);
	});

	it.each([
		["keeps no picture when another tab was in front for a moment", WINDOW, false],
		["keeps the picture when a tab of another window comes to the front", WINDOW + 1, true],
	])("%s", async (_, windowId, saved) => {
		const h = await planted();
		h.state.afterCapture = async () => {
			h.activate(999, windowId);
			h.activate(h.TAB, windowId);
		};

		expect(await h.report({ type: PROTO_CAPTURE_PREVIEW })).toMatchObject({ saved });
	});

	it("keeps no picture when a PHI frame appears in the page during the capture", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		void h.start("plant", `${OTHER}/page`);
		await flush();
		h.state.afterCapture = async () => {
			h.state.frames = [
				{ frameId: 0, parentFrameId: -1, url: `${OTHER}/page` },
				{ frameId: 5, parentFrameId: 0, url: `${PHI}/embed` },
			];
		};

		const reply = await h.report({ type: PROTO_CAPTURE_PREVIEW });

		expect(h.api.tabs.captureVisibleTab).toHaveBeenCalled();
		expect(reply).toMatchObject({ saved: false });
	});

	it("takes no word from the request about which sites are PHI", async () => {
		const h = harness({ tabUrl: `${OTHER}/page`, list: { readable: true, sites: [OTHER] } });

		const result = refused(await h.start("scrape", `${OTHER}/page`, { phiSites: [], notPhi: true, phi: false }));

		expect(result.error).toContain("is a PHI site");
		expect(h.created).toEqual([]);
	});

	for (const level of ["capture", "all"] as const)
		it(`opens the tab while the ${level} allowance is on`, async () => {
			const h = harness();
			await h.allowances.set(PHI, level);
			void h.start();
			await flush();

			expect(h.created.length).toBe(1);
		});

	it("stops a scrape when the tab lands on a PHI site by redirect", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		const reply = await h.report({ type: PROTO_HAS_PENDING }, `${PHI}/chart`);

		expect(reply).toEqual({ pending: false });
		expect(refused(await pending).ok).toBe(false);
	});

	it("drops a style guide that a PHI page sent after the allowance ended", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const pending = h.start();
		await flush();
		await h.allowances.set(PHI, "off");

		await h.report({ type: PROTO_SAVE_STYLE_GUIDE, styleGuide: {} });

		expect(refused(await pending).error).toContain("PHI");
	});

	it("ends the request at once when the allowance ends while it waits", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const pending = h.start();
		await flush();

		await h.allowances.set(PHI, "off");
		await flush();

		expect(refused(await pending).ok).toBe(false);
	});

	it("ends the request when the allowance ends and comes back before the check, and lets the next request run", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const pending = h.start();
		await flush();

		Object.assign(h.api.tabs, { get: async () => (await flush(), { id: h.TAB, url: h.state.url }) });
		await Promise.all([h.allowances.set(PHI, "off"), h.allowances.set(PHI, "capture")]);
		await flush();
		await flush();

		expect(refused(await pending).error).toContain("ended");
		void h.start("plant");
		await flush();
		expect(await h.report({ type: PROTO_CAPTURE_PREVIEW })).toMatchObject({ saved: true });
	});

	it("opens no tab when the deadline passes during the check", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const check = h.gate.captureRefusal;
		const slow = { ...h.gate, captureRefusal: async (...args: Parameters<typeof check>) => (await new Promise((resolve) => setTimeout(resolve, 15)), check(...args)) };
		const handler = createProtoHandler({ browserApi: h.api, gate: slow, deadlineMs: 5 });

		const result = await handler({ request: { phase: "scrape", slug: "s", markedUrl: `${OTHER}/page` }, progress: () => {} } as never);
		await new Promise((resolve) => setTimeout(resolve, 25));

		expect(refused(result).ok).toBe(false);
		expect(h.created).toEqual([]);
	});

	it("takes no picture before the allowance, and keeps none after it ends mid capture", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		void h.start("plant");
		await flush();
		h.state.afterCapture = async () => void (await h.allowances.set(PHI, "off"));

		const reply = (await h.report({ type: PROTO_CAPTURE_PREVIEW })) as { saved: boolean };

		expect(reply.saved).toBe(false);
	});

	it("takes the picture while an allowance is on", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		void h.start("plant");
		await flush();

		const reply = (await h.report({ type: PROTO_CAPTURE_PREVIEW })) as { saved: boolean };

		expect(reply.saved).toBe(true);
		expect(h.api.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);
	});

	it("reports a not-ready landing on a PHI page by origin only", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const pending = h.start();
		await flush();

		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${PHI}/chart/jane-roe?mrn=1` } });

		const result = (await pending) as { notReady: { landedUrl: string } };
		expect(result.notReady.landedUrl).toBe(PHI);
	});

	it.each([
		["the address that was asked for on a PHI page", PHI, "capture", `${PHI}/chart?view=short`],
		["its own address on any other page", OTHER, undefined, `${OTHER}/chart?view=short&mrn=1#jane-roe`],
	] as const)("reports a style guide with %s", async (_, site, level, url) => {
		const h = harness({ tabUrl: `${site}/chart` });
		if (level) await h.allowances.set(site, level);
		const pending = h.start("scrape", `${site}/chart?view=short#_proto=abc`);
		await flush();
		const styleGuide = {
			meta: { url: `${site}/chart?view=short&mrn=1#jane-roe`, scrapedAt: 1, sameOrigin: true },
			tokens: { customProps: {}, colors: ["rgb(0, 0, 0)"], fontStack: "sans-serif", typeScale: [], spacing: [], radii: [], shadows: [] },
			components: { button: {}, input: {}, link: {} },
		};

		await h.report({ type: PROTO_SAVE_STYLE_GUIDE, styleGuide });

		expect(await pending).toMatchObject({ ok: true, data: { styleGuide: { meta: { url } } } });
	});

	it("sends no preview after the allowance ended before the verdict", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const pending = h.start("plant");
		await flush();
		await h.report({ type: PROTO_CAPTURE_PREVIEW });
		await h.allowances.set(PHI, "off");
		await flush();
		await h.report({ type: PROTO_SAVE_VERDICT, verdict: { slug: "s", action: "approve", selectedKey: "a", ts: 1 } });

		const result = (await pending) as { ok: boolean; data?: { previewDataUrl?: string } };
		expect(result.ok).toBe(false);
		expect(result.data?.previewDataUrl).toBeUndefined();
	});

	it("drops a style guide that arrives from a PHI page the tab moved to, with no allowance change", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		await h.report({ type: PROTO_SAVE_STYLE_GUIDE, styleGuide: {} }, `${PHI}/chart`);

		expect(refused(await pending).error).toContain("popup");
	});

	it("takes no picture when the tab is on a PHI page, though the request began elsewhere", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		void h.start("plant", `${OTHER}/page`);
		await flush();
		h.state.url = `${PHI}/chart`;

		const reply = (await h.report({ type: PROTO_CAPTURE_PREVIEW })) as { saved: boolean };

		expect(reply.saved).toBe(false);
		expect(h.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("keeps no picture when the tab moves to a PHI page during the capture", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		void h.start("plant", `${OTHER}/page`);
		await flush();
		h.state.afterCapture = async () => void (h.state.url = `${PHI}/chart`);

		const reply = (await h.report({ type: PROTO_CAPTURE_PREVIEW })) as { saved: boolean };

		expect(reply.saved).toBe(false);
		expect(h.api.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);
	});
});

describe("dg proto --ext judges the address of the navigation event", () => {
	it("drops a waiting request when the tab commits to a PHI page and moves on before the check reads the tab", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 0, url: `${PHI}/patient/42` });
		h.state.url = `${OTHER}/next`;
		const result = refused(await pending);

		expect(result.ok).toBe(false);
		expect(result.error).toContain("PHI");
	});

	it("drops a waiting request when a frame commits to a PHI page and is gone before the frames are listed", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 4, url: `${PHI}/embed` });
		const result = refused(await pending);

		expect(result.ok).toBe(false);
		expect(result.error).toContain("PHI");
	});

	it("keeps a waiting request when the event names a page that is not PHI", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 0, url: `${OTHER}/next` });
		await flush();
		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${OTHER}/login` } }, `${OTHER}/login`);

		expect(refused(await pending).error ?? "").not.toContain("PHI");
	});

	it("keeps a waiting request when the PHI event is for another tab", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB + 1, frameId: 0, url: `${PHI}/patient/42` });
		await flush();
		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${OTHER}/login` } }, `${OTHER}/login`);

		expect(refused(await pending).error ?? "").not.toContain("PHI");
	});

	it("keeps a waiting request when the PHI event has an allowance", async () => {
		const h = harness({ tabUrl: `${PHI}/chart` });
		await h.allowances.set(PHI, "capture");
		const pending = h.start("scrape", `${PHI}/chart`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 0, url: `${PHI}/patient/42` });
		await flush();
		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${PHI}/login` } }, `${PHI}/login`);

		expect(refused(await pending).error ?? "").not.toContain("popup");
	});

	it("still checks the tab when the event carries no address", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();
		h.state.url = `${PHI}/chart`;

		for (const listener of h.committed) listener({ tabId: h.TAB });

		expect(refused(await pending).ok).toBe(false);
	});

	it("returns no preview of a frame that left the page before its allowance ended", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		await h.allowances.set(PHI, "capture");
		const pending = h.start("plant", `${OTHER}/page`);
		await flush();
		h.state.frames = [{ frameId: 0, parentFrameId: -1, url: `${OTHER}/page` }, { frameId: 2, parentFrameId: 0, url: `${PHI}/embed` }];
		expect(await h.report({ type: PROTO_CAPTURE_PREVIEW })).toMatchObject({ saved: true });
		h.state.frames = undefined;

		await h.allowances.set(PHI, "off");
		const result = refused(await pending);

		expect(result.ok).toBe(false);
		expect(result.error).toContain(PHI);
		expect(JSON.stringify(result)).not.toContain("base64");
	});

	it("returns no result while the check of a short visit still runs", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const check = h.gate.captureRefusal;
		h.gate.captureRefusal = async (url, ...rest) => {
			if (url?.startsWith(PHI)) await held;
			return check(url, ...rest);
		};
		const pending = h.start("scrape", `${OTHER}/page`);
		await flush();

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 3, url: `${PHI}/embed` });
		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${OTHER}/login` } });
		release();
		const result = refused(await pending);

		expect(result.error).toContain(PHI);
	});

	it("does not let the page script begin while the check of a short visit still runs", async () => {
		const h = harness({ tabUrl: `${OTHER}/page` });
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const check = h.gate.captureRefusal;
		h.gate.captureRefusal = async (url, ...rest) => {
			if (url?.startsWith(PHI)) await held;
			return check(url, ...rest);
		};
		const pending = h.start("plant", `${OTHER}/page`);
		await flush();
		const replies: unknown[] = [];

		for (const listener of h.committed) listener({ tabId: h.TAB, frameId: 3, url: `${PHI}/embed` });
		h.send({ type: PROTO_HAS_PENDING }, (value) => replies.push(value));
		await flush();
		expect(replies).toEqual([]);
		release();
		await flush();

		expect(replies).toEqual([{ pending: false }]);
		expect(refused(await pending).error).toContain(PHI);
	});

	it("returns no result when the allowance ends while the report is checked", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		const view = h.gate.viewOf;
		h.gate.viewOf = async (url) => {
			const answer = await view(url);
			await h.allowances.set(PHI, "off");
			return answer;
		};
		const pending = h.start("scrape");
		await flush();

		await h.report({ type: PROTO_NOT_READY, error: { code: "login-page", message: "m", landedUrl: `${PHI}/login` } });

		expect(refused(await pending).error).toContain("PHI site");
	});
});
