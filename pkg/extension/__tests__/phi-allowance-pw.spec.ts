import { describe, expect, it, spyOn } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPhiAllowances } from "@/lib/background/phi-allowance";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { PHI_CHANGED_DURING } from "@/lib/background/phi-hidden";
import { createSessionControl } from "@/lib/background/session-control";
import { createSiteAllow } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const PHI = "https://chart.phi.test";
const PUBLIC = "https://plain.test";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const TITLE = "Chart of Test Patient Alpha";

function area(failGet = false) {
	const held = new Map<string, unknown>();
	return {
		get: async (keys: string | string[] | null) => {
			if (failGet) throw new Error("storage is unavailable");
			return keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)]));
		},
		set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => held.set(key, value)),
		remove: async (keys: string | string[]) => void (Array.isArray(keys) ? keys : [keys]).forEach((key) => held.delete(key)),
	};
}

function harness({ url = `${PHI}/chart`, frames, failRead = false, onPage, configSites, listLostSince, siteAllow }: { listLostSince?: (since: number) => boolean; siteAllow?: Record<string, unknown>; url?: string; frames?: { frameId: number; parentFrameId: number; url?: string }[]; failRead?: boolean; onPage?: () => void; configSites?: (pass?: unknown) => Promise<string[]> } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url, title: TITLE, active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	if (frames) fake.state.frames = frames;
	const kinds: string[] = [];
	const pointerArgs: unknown[][] = [];
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; args: [{ kind?: string }] };
		if (raw.func.name === "pwExtPointerAction") {
			pointerArgs.push(raw.args);
			return { detail: "moved" };
		}
		if (raw.func.name !== "pwExtPageAction") return undefined;
		kinds.push(raw.args[0].kind ?? "");
		onPage?.();
		return raw.args[0].kind === "count" ? { detail: "button matches 1 element" } : { tree: "t", text: "x" };
	};
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	const allowances = createPhiAllowances({ storage: { session: area(failRead) } });
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow: (siteAllow ?? { requestSiteAllow: async () => ({ answer: "allow" }), assertCaptureAllowed: async () => undefined, siteMarked: async () => false }) as never,
		allowances,
		...(configSites ? { configSites } : {}),
		...(listLostSince ? { listLostSince } : {}),
	});
	const run = (request: Record<string, unknown>, phiSites: string[] = [PHI]) =>
		handler({
			request: { ...request, phiSites },
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { fake, control, allowances, handler, run, kinds, pointerArgs, allow: () => control.allow(SESSION, siteKey(url)) };
}

const siteKey = (url: string) => new URL(url).origin.replace("chart.", "");
type Result = Awaited<ReturnType<ReturnType<typeof harness>["run"]>>;
const textOf = (result: Result) => (result.ok ? result.data.text : result.error);

async function ready(options?: Parameters<typeof harness>[0], level?: "capture" | "all") {
	const h = harness(options);
	await h.control.allow(SESSION, "https://phi.test");
	if (level) await h.allowances.set(PHI, level);
	return h;
}

describe("pw --ext on a PHI site with and without an allowance", () => {
	it("refuses a read with no allowance and tells the agent to ask the person in the popup", async () => {
		const h = await ready();

		const text = textOf(await h.run({ verb: "count", target: "button" }));

		expect(text).toContain("phi_sites");
		expect(text).toContain("popup");
		expect(h.kinds).toEqual([]);
	});

	it("keeps reads, titles and lookups refused under recording and prototypes only, and says so", async () => {
		const h = await ready(undefined, "capture");

		const read = textOf(await h.run({ verb: "count", target: "button" }));
		const tabs = textOf(await h.run({ verb: "tabs" }));
		const lookup = textOf(await h.run({ verb: "click", target: "getByText('Jane')" }));

		expect(read).toContain("recording and prototypes only");
		expect(tabs).not.toContain(TITLE);
		expect(tabs).toContain("hidden: PHI site");
		expect(lookup).not.toBe("");
		expect(h.kinds).toEqual([]);
	});

	it("lets the site act like a site that is not PHI under everything", async () => {
		const h = await ready(undefined, "all");

		const counted = await h.run({ verb: "count", target: "button" });
		const tabs = textOf(await h.run({ verb: "tabs" }));

		expect(counted.ok).toBe(true);
		expect(h.kinds).toEqual(["count"]);
		expect(tabs).toContain(TITLE);
	});

	it("lets the agent see which allowance is on, and that the person set it", async () => {
		const all = await ready(undefined, "all");
		const capture = await ready(undefined, "capture");

		expect(textOf(await all.run({ verb: "click", target: "button" }))).toContain("PHI allowance: everything (set by the person)");
		expect(textOf(await capture.run({ verb: "click", target: "button" }))).toContain("PHI allowance: recording and prototypes only (set by the person)");
	});

	it("names the allowance in the page block of a screenshot too", async () => {
		const h = await ready(undefined, "all");

		expect(textOf(await h.run({ verb: "screenshot" }))).toContain("PHI allowance: everything (set by the person)");
	});

	it.each(["off", "clear all"])("drops the reply when the allowance of the page ends by %s while another frame is still checked", async (end) => {
		const other = "https://other.phi.test";
		const frames = [
			{ frameId: 0, parentFrameId: -1, url: `${PHI}/chart` },
			{ frameId: 4, parentFrameId: 0, url: `${other}/embed` },
			{ frameId: 5, parentFrameId: 0, url: `${PUBLIC}/ad` },
		];
		const state = { captured: false, checks: 0, ended: false };
		const h = harness({
			frames,
			siteAllow: {
				requestSiteAllow: async () => ({ answer: "allow" }),
				siteMarked: async () => false,
				assertCaptureAllowed: async (_session: string, url: string) => {
					if (!state.captured || !url.startsWith(PUBLIC)) return;
					state.checks++;
					await new Promise((resolve) => setTimeout(resolve, 5));
					if (state.checks !== 2 || state.ended) return;
					state.ended = true;
					void (end === "off" ? h.allowances.set(PHI, "off") : h.allowances.clearAll());
				},
			},
		});
		await h.control.allow(SESSION, "https://phi.test");
		await h.allowances.set(PHI, "all");
		await h.allowances.set(other, "all");
		h.fake.raw.tabs.captureVisibleTab.mockImplementation(async () => {
			state.captured = true;
			return "data:image/jpeg;base64,AA==";
		});

		const result = await h.run({ verb: "screenshot" }, ["https://phi.test"]);

		expect(state.ended).toBe(true);
		expect(textOf(result)).toBe(PHI_CHANGED_DURING);
	});

	it.each([
		["drops", "with no allowance", undefined, false],
		["keeps", "with Everything", "all" as const, true],
	])("%s a screenshot when the list could not be read while it was taken, %s", async (_verb, _allowance, level, ok) => {
		const state = { lost: false };
		const h = await ready({ listLostSince: () => state.lost }, level);
		h.fake.raw.tabs.captureVisibleTab.mockImplementation(async () => {
			state.lost = true;
			return "data:image/jpeg;base64,AA==";
		});

		const result = await h.run({ verb: "screenshot" }, []);

		expect(state.lost).toBe(true);
		expect(result.ok).toBe(ok);
		if (!ok) expect(textOf(result)).toContain("config.toml");
	});

	it.each([
		["drops", "with no allowance", undefined, false],
		["keeps", "with Everything", "all" as const, true],
	])("%s a screenshot when the list could not be read while the image was made ready, %s", async (_verb, _allowance, level, ok) => {
		const state = { reads: -1, lost: false };
		const h = await ready({ listLostSince: () => state.lost }, level);
		h.fake.raw.tabs.captureVisibleTab.mockImplementation(async () => {
			state.reads = 0;
			return "data:image/jpeg;base64,AA==";
		});
		const get = h.fake.raw.tabs.get.getMockImplementation() as (id: number) => Promise<never>;
		h.fake.raw.tabs.get.mockImplementation(async (id: number) => {
			if (state.reads >= 0) state.lost = ++state.reads > 1;
			return get(id);
		});

		const result = await h.run({ verb: "screenshot" }, []);

		expect(state.lost).toBe(true);
		expect(result.ok).toBe(ok);
		if (!ok) expect(textOf(result)).toContain("config.toml");
	});

	it("covers the exact origin only, so a subdomain with an allowance elsewhere stays PHI", async () => {
		const h = await ready({ url: "https://other.phi.test/chart" }, "all");
		await h.allowances.set(PHI, "all");

		expect(textOf(await h.run({ verb: "count", target: "button" }, ["https://phi.test"]))).toContain("phi_sites");
	});

	it("checks each frame by itself: an allowance for the page does not cover a PHI frame of another origin", async () => {
		const frames = [
			{ frameId: 0, parentFrameId: -1, url: `${PHI}/chart` },
			{ frameId: 4, parentFrameId: 0, url: "https://other.phi.test/embed" },
		];
		const h = await ready({ frames }, "all");
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "screenshot" }, ["https://phi.test"]);

		expect(textOf(result)).toContain("frame");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("drops the reply when the allowance ends during the call", async () => {
		const state: { allowances?: ReturnType<typeof createPhiAllowances> } = {};
		const h = await ready({ onPage: () => void state.allowances?.set(PHI, "off") }, "all");
		state.allowances = h.allowances;

		const result = await h.run({ verb: "count", target: "button" });

		expect(result.ok).toBe(false);
		expect(textOf(result)).toBe(PHI_CHANGED_DURING);
		expect(PHI_CHANGED_DURING).toContain("an allowance ended");
		expect(PHI_CHANGED_DURING).not.toContain("person flagged this site");
	});

	it.each(["off", "capture"] as const)("drops the reply when the allowance goes to %s and comes back during the call", async (choice) => {
		const state: { allowances?: ReturnType<typeof createPhiAllowances> } = {};
		const h = await ready({ onPage: () => void [choice, "all" as const].map((next) => state.allowances?.set(PHI, next)) }, "all");
		state.allowances = h.allowances;

		expect(textOf(await h.run({ verb: "count", target: "button" }))).toBe(PHI_CHANGED_DURING);
		expect((await h.run({ verb: "tabs" })).ok).toBe(true);
	});

	it("refuses a dialog read when Everything ended and came back after the request began", async () => {
		const h = await ready(undefined, "all");
		const get = h.fake.raw.tabs.get.getMockImplementation()!;
		let armed = true;
		h.fake.raw.tabs.get.mockImplementation(async (...args: Parameters<typeof get>) => {
			if (armed) {
				armed = false;
				await h.allowances.set(PHI, "off");
				await h.allowances.set(PHI, "all");
			}
			return get(...args);
		});

		expect(textOf(await h.run({ verb: "dialog" }))).toBe(PHI_CHANGED_DURING);
		expect(textOf(await h.run({ verb: "dialog" }))).not.toBe(PHI_CHANGED_DURING);
	});

	it("treats a failed read of the allowance as no allowance", async () => {
		const h = await ready({ failRead: true });

		expect(textOf(await h.run({ verb: "count", target: "button" }))).toContain("phi_sites");
		expect(h.kinds).toEqual([]);
	});

	it("judges a blob: frame by its inner address, with and without an allowance for that origin", async () => {
		const frame = (inner: string) => [
			{ frameId: 0, parentFrameId: -1, url: `${PHI}/chart` },
			{ frameId: 4, parentFrameId: 0, url: `blob:${inner}/0b1f` },
		];
		const same = await ready({ frames: frame(PHI) }, "all");
		const other = await ready({ frames: frame("https://other.phi.test") }, "all");

		expect((await same.run({ verb: "screenshot" }, ["https://phi.test"])).ok).toBe(true);
		expect(textOf(await other.run({ verb: "screenshot" }, ["https://phi.test"]))).toContain("frame");
	});

	it("names the element under the pointer only under everything", async () => {
		const none = await ready();
		const capture = await ready(undefined, "capture");
		const all = await ready(undefined, "all");
		await none.run({ verb: "mousemove", x: 1, y: 2 });
		await capture.run({ verb: "mousemove", x: 1, y: 2 });
		await all.run({ verb: "mousemove", x: 1, y: 2 });

		expect(none.pointerArgs.at(-1)?.[2]).toBe("hidden: PHI site");
		expect(capture.pointerArgs.at(-1)?.[2]).toBe("hidden: PHI site");
		expect(all.pointerArgs.at(-1)?.[2]).toBeUndefined();
	});
});

describe("pw --ext uses the PHI list that the extension stored as well as the list in the request", () => {
	it("refuses a read on a stored site when the request carries an empty list", async () => {
		const h = harness({ configSites: async () => ["https://phi.test"] });
		await h.control.allow(SESSION, "https://phi.test");

		const text = textOf(await h.run({ verb: "count", target: "button" }, []));

		expect(text).toContain("phi_sites");
		expect(h.kinds).toEqual([]);
	});

	it("hides the title on a stored site when the request carries an empty list", async () => {
		const h = harness({ configSites: async () => ["https://phi.test"] });
		await h.control.allow(SESSION, "https://phi.test");

		const tabs = textOf(await h.run({ verb: "tabs" }, []));

		expect(tabs).not.toContain(TITLE);
		expect(tabs).toContain("hidden: PHI site");
	});

	it("asks for the stored list with the pass of each check, so one check reads it once", async () => {
		const passes: unknown[] = [];
		const h = harness({ configSites: async (pass) => (passes.push(pass), []) });
		await h.control.allow(SESSION, "https://phi.test");

		await h.run({ verb: "tabs" }, []);

		expect(passes.length).toBeGreaterThan(0);
		expect(passes.every((pass) => pass !== undefined)).toBe(true);
	});

	it("lets an allowance of the person lift it, as for a site of the request", async () => {
		const h = harness({ configSites: async () => ["https://phi.test"] });
		await h.control.allow(SESSION, "https://phi.test");
		await h.allowances.set(PHI, "all");

		expect((await h.run({ verb: "count", target: "button" }, [])).ok).toBe(true);
	});

	it("reads a site that no list names", async () => {
		const h = harness({ url: `${SITE}/page`, configSites: async () => ["https://phi.test"] });
		await h.control.allow(SESSION, SITE);

		expect((await h.run({ verb: "count", target: "button" }, [])).ok).toBe(true);
	});

	it("hides the page when the stored list cannot be read", async () => {
		const h = harness({ configSites: async () => Promise.reject(new Error("storage is unavailable")) });
		await h.control.allow(SESSION, "https://phi.test");

		const tabs = textOf(await h.run({ verb: "tabs" }, []));

		expect(tabs).not.toContain(TITLE);
		expect(h.kinds).toEqual([]);
	});
});

describe("an allowance ends with the control of the session in every way the control can end", () => {
	it("ends when the agent group loses its last tab", async () => {
		const h = await ready(undefined, "all");

		await h.handler.endForLastTab(SESSION);

		expect(await h.allowances.all()).toEqual({});
	});

	it("ends on Stop even when nothing outside the handler clears it", async () => {
		const h = await ready(undefined, "capture");

		await h.handler.stop(SESSION);

		expect(await h.allowances.all()).toEqual({});
	});

	it("ends the allowance of every site, not only of the session's tabs", async () => {
		const h = await ready(undefined, "all");
		await h.allowances.set("https://other.phi.test", "capture");

		await h.handler.endForLastTab(SESSION);

		expect(await h.allowances.all()).toEqual({});
	});

	it("still ends the control when the allowances cannot be cleared", async () => {
		const h = await ready(undefined, "all");
		await h.allowances.set(PHI, "all");
		const failing = { ...h.allowances, clearAll: async () => Promise.reject(new Error("storage is unavailable")) };
		const g = harness();
		const handler = createPwExtHandler({
			browserApi: g.fake.api,
			agentTabs: createAgentTabs({ browserApi: g.fake.api, storage: g.fake.api.storage, lock: createLock() }),
			isChromium: () => true,
			runningThirdParty: async () => [],
			control: g.control,
			allowances: failing,
		});

		await handler.endForLastTab(SESSION);

		expect(await g.control.stopped(SESSION)).toBe(true);
	});

	it("writes a failed clear on Stop to the log", async () => {
		const h = await ready(undefined, "all");
		const failing = { ...h.allowances, clearAll: async () => Promise.reject(new Error("storage is unavailable")) };
		const g = harness();
		const handler = createPwExtHandler({
			browserApi: g.fake.api,
			agentTabs: createAgentTabs({ browserApi: g.fake.api, storage: g.fake.api.storage, lock: createLock() }),
			isChromium: () => true,
			runningThirdParty: async () => [],
			control: g.control,
			allowances: failing,
		});
		const warn = spyOn(console, "warn").mockImplementation(() => undefined);

		try {
			await handler.stop(SESSION);

			expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain("storage is unavailable");
		} finally {
			warn.mockRestore();
		}
	});
});

describe("pw --ext on a site that carries a PHI mark", () => {
	const marked = (on = true) => ({ requestSiteAllow: async () => ({ answer: "allow" }), assertCaptureAllowed: async () => undefined, siteMarked: async () => on });
	const readyMarked = async (level?: "capture" | "all", on = true) => {
		const h = harness({ siteAllow: marked(on) });
		await h.control.allow(SESSION, "https://phi.test");
		if (level) await h.allowances.set(PHI, level);
		return h;
	};

	it("refuses a read in a session that never flagged the site, and says the mark holds in every session", async () => {
		const h = await readyMarked();

		const text = textOf(await h.run({ verb: "count", target: "button" }, []));

		expect(text).toContain("every session until the browser restarts");
		expect(text).toContain("popup");
		expect(text).not.toContain("for this session");
		expect(h.kinds).toEqual([]);
	});

	it("hides the title and the element under the pointer", async () => {
		const h = await readyMarked();

		const tabs = textOf(await h.run({ verb: "tabs" }, []));
		await h.run({ verb: "mousemove", x: 1, y: 2 }, []);

		expect(tabs).not.toContain(TITLE);
		expect(tabs).toContain("hidden: PHI site");
		expect(h.pointerArgs.at(-1)?.[2]).toBe("hidden: PHI site");
	});

	it("keeps reads refused under recording and prototypes only", async () => {
		const h = await readyMarked("capture");

		expect(textOf(await h.run({ verb: "count", target: "button" }, []))).toContain("recording and prototypes only");
		expect(h.kinds).toEqual([]);
	});

	it("reads again under everything, with the title shown", async () => {
		const h = await readyMarked("all");

		expect((await h.run({ verb: "count", target: "button" }, [])).ok).toBe(true);
		expect(textOf(await h.run({ verb: "tabs" }, []))).toContain(TITLE);
	});

	it("reads a site that carries no mark", async () => {
		const h = await readyMarked(undefined, false);

		expect((await h.run({ verb: "count", target: "button" }, [])).ok).toBe(true);
	});

	it("refuses a read when the mark cannot be read", async () => {
		const h = harness({ siteAllow: { ...marked(), siteMarked: async () => Promise.reject(new Error("storage is unavailable")) } });
		await h.control.allow(SESSION, "https://phi.test");

		expect(textOf(await h.run({ verb: "count", target: "button" }, [])).length).toBeGreaterThan(0);
		expect(h.kinds).toEqual([]);
	});

	it("refuses a read in a new session after a plain Allow, with the real mark store", async () => {
		const session = area();
		const control = createSessionControl({ storage: { session, local: area() } as never });
		const store = createSiteAllow({
			control: control as never,
			storage: { session, local: area() } as never,
			windows: { open: async () => 1, close: async () => undefined, onRemoved() {} },
			pageUrl: (path) => path,
			newId: () => "id1",
		});
		const first = store.requestSiteAllow({ sessionId: "older", siteKey: "https://phi.test" });
		await new Promise((resolve) => setTimeout(resolve, 5));
		store.answer("id1", { choice: "phi", scope: "session", remember: "session" });
		await first;
		await store.forget("older");
		const h = harness({ siteAllow: store as never });
		await h.control.allow(SESSION, "https://phi.test");

		const text = textOf(await h.run({ verb: "count", target: "button" }, []));

		expect(text).toContain("every session");
		expect(h.kinds).toEqual([]);
	});

	it("refuses a read when the stub of the site question has no siteMarked at all", async () => {
		const h = harness({ siteAllow: { requestSiteAllow: async () => ({ answer: "allow" }), assertCaptureAllowed: async () => undefined } });
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "count", target: "button" }, []);

		expect(result.ok).toBe(false);
		expect(h.kinds).toEqual([]);
	});
});
