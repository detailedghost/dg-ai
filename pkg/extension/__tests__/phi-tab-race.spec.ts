import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { TAB_CHANGED } from "@/lib/background/inject-guard";
import { PHI_CHANGED_DURING } from "@/lib/background/phi-hidden";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { PhiCaptureRefusedError } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const PHI = "https://chart.phi.test";
const WINDOW = 3;
const GROUP = 10;
const PHI_TAB = 7;
const OPEN_TAB = 8;

function harness({ onSelected, flagged = [] as string[], failFrom, afterCheck, onAction }: { onAction?: () => void; onSelected?: (call: number) => void; flagged?: string[]; failFrom?: number; afterCheck?: (call: number) => void } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [
			tabOf({ id: PHI_TAB, windowId: WINDOW, groupId: GROUP, url: `${PHI}/records/12345` }),
			tabOf({ id: OPEN_TAB, windowId: WINDOW, groupId: GROUP, url: `${SITE}/home`, active: true }),
		],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: OPEN_TAB }));
	const ran: { func: string; tabId?: number }[] = [];
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; target?: { tabId?: number } };
		ran.push({ func: raw.func.name, tabId: raw.target?.tabId });
		if (raw.func.name === "pwExtInputAction" || raw.func.name === "pwExtPointerAction" || raw.func.name === "pwExtPageAction") {
			onAction?.();
			return { detail: "done" };
		}
		return raw.func.name === "evaluate" ? { ok: true, text: '"page text"' } : undefined;
	};
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	const tabs = createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock });
	let calls = 0;
	let checks = 0;
	const agentTabs = new Proxy(tabs, {
		get(target, key) {
			if (key !== "selected") return Reflect.get(target, key);
			return async (arg: Parameters<typeof tabs.selected>[0]) => {
				onSelected?.(++calls);
				return target.selected(arg);
			};
		},
	});
	const raw = fake.raw as unknown as { tabs: Record<string, unknown> };
	const navigated: number[] = [];
	for (const name of ["goBack", "goForward", "reload"]) raw.tabs[name] = async (tabId: number) => void navigated.push(tabId);
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs,
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow: {
			requestSiteAllow: async () => ({ answer: "allow" }),
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, url) => {
				checks += 1;
				if (failFrom !== undefined && checks >= failFrom) throw new Error("storage is unavailable");
				if (flagged.some((site) => url.startsWith(site))) throw new PhiCaptureRefusedError(new URL(url).origin);
				afterCheck?.(checks);
			},
		},
	});
	const run = (request: Record<string, unknown>, phiSites: string[] = []) =>
		handler({
			request: phiSites.length ? { ...request, phiSites } : request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	const select = (tabId: number) => agentTabs.select({ sessionId: SESSION, tabId });
	return { fake, control, run, ran, select, navigated };
}

const errorOf = (result: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => (result.ok ? "" : result.error);
const evaluated = <T extends { func: string }>(ran: T[]) => ran.filter((call) => call.func === "evaluate");

describe("eval checks the tab it runs in", () => {
	it("runs on the tab that was checked when another request selects a PHI tab", async () => {
		const h: ReturnType<typeof harness> = harness({ onSelected: (call) => void (call === 2 && h.select(PHI_TAB)) });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "eval", expression: "document.body.innerText" }, [PHI]);

		expect(result.ok).toBe(true);
		expect(evaluated(h.ran)).toEqual([{ func: "evaluate", tabId: OPEN_TAB }]);
	});

	it("refuses when the tab moves onto a PHI page after the check", async () => {
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => {
				const tab = h.fake.tabs.get(OPEN_TAB);
				if (call === 1 && tab) tab.url = `${PHI}/records/12345`;
			},
		});
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "eval", expression: "document.body.innerText" }, [PHI]);

		expect(errorOf(result)).toBe(TAB_CHANGED);
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("refuses a session-flagged site when the tab moves onto it after the check", async () => {
		const h: ReturnType<typeof harness> = harness({
			flagged: [PHI],
			afterCheck: (call) => {
				const tab = h.fake.tabs.get(OPEN_TAB);
				if (call === 1 && tab) tab.url = `${PHI}/records/12345`;
			},
		});
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		expect(errorOf(await h.run({ verb: "eval", expression: "1" }))).toBe(TAB_CHANGED);
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("refuses with a fixed text when the PHI check cannot be made at the last moment", async () => {
		const h = harness({ failFrom: 2 });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "eval", expression: "1" }, [PHI]);

		expect(errorOf(result)).toBe(PHI_CHANGED_DURING);
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("still runs on a tab that is not PHI", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "eval", expression: "1" }, [PHI]);

		expect(result.ok).toBe(true);
		expect(evaluated(h.ran)).toEqual([{ func: "evaluate", tabId: OPEN_TAB }]);
	});
});

describe("input, pointer and navigation verbs act on the tab that was asked", () => {
	const reached = (h: ReturnType<typeof harness>) => [...h.ran.map((call) => call.tabId), ...h.navigated];

	it.each([
		["check", { verb: "check", target: "#a" }],
		["hover", { verb: "hover", target: "#a" }],
		["reload", { verb: "reload" }],
	])("%s stays on the selected tab when another request selects a tab on a site that was not allowed", async (_name, request) => {
		const h: ReturnType<typeof harness> = harness({ onSelected: (call) => void (call === 2 && h.select(PHI_TAB)) });
		await h.control.allow(SESSION, SITE);

		await h.run(request);

		expect(reached(h)).not.toContain(PHI_TAB);
	});

	it.each([
		["check", { verb: "check", target: "input[value^='A12']" }],
		["hover", { verb: "hover", target: "input[value^='A12']" }],
		["drag", { verb: "drag", target: "input[value^='A12']", to: "#b" }],
		["type", { verb: "type", text: "a" }],
		["localstorage-delete", { verb: "localstorage-delete", key: "patient-42" }],
	])("%s runs nothing when the tab moves onto an allowed PHI page after the check", async (_name, request) => {
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => {
				const tab = h.fake.tabs.get(OPEN_TAB);
				if (call === 1 && tab) tab.url = `${PHI}/records/12345`;
			},
		});
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run(request, [PHI]);

		expect(errorOf(result)).toBe("The tab left the agent's group or changed while the request ran; nothing was done. Retry.");
		expect(h.ran).toEqual([]);
	});

	it("eval runs nothing when the tab moves to another allowed page after the check", async () => {
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => {
				const tab = h.fake.tabs.get(OPEN_TAB);
				if (call === 1 && tab) tab.url = `${SITE}/other`;
			},
		});
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "eval", expression: "1" });

		expect(result.ok).toBe(false);
		expect(evaluated(h.ran)).toEqual([]);
	});
});

describe("a browser error of a request on a PHI tab", () => {
	const RAW = `Cannot access contents of url "${PHI}/records/12345".`;
	const HIDDEN_ERROR = "pw --ext failed in the browser (details hidden: PHI site).";
	const REQUESTS: [string, Record<string, unknown>][] = [
		["click", { verb: "click", target: "#a" }],
		["check", { verb: "check", target: "#a" }],
		["hover", { verb: "hover", target: "#a" }],
	];
	const failing = async (before: (h: ReturnType<typeof harness>) => unknown) => {
		const h: ReturnType<typeof harness> = harness({
			onAction: () => {
				throw new Error(RAW);
			},
		});
		const script = h.fake.state.script;
		h.fake.state.script = (async (details: never) => {
			await before(h);
			return script?.(details);
		}) as never;
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");
		return h;
	};

	it.each(REQUESTS)("%s hides it when another request selected a tab that is not PHI", async (_name, request) => {
		const h = await failing((rig) => rig.select(OPEN_TAB));
		await h.select(PHI_TAB);

		expect(errorOf(await h.run(request, [PHI]))).toBe(HIDDEN_ERROR);
	});

	it.each(REQUESTS)("%s hides it when the tab is gone", async (_name, request) => {
		const h = await failing((rig) => rig.fake.removeTab(OPEN_TAB));

		expect(errorOf(await h.run(request, [PHI]))).toBe(HIDDEN_ERROR);
	});

	it.each(REQUESTS)("%s hides it when the tab moved onto a PHI page", async (_name, request) => {
		const h = await failing((rig) => {
			const tab = rig.fake.tabs.get(OPEN_TAB);
			if (tab) tab.url = `${PHI}/records/12345`;
		});

		expect(errorOf(await h.run(request, [PHI]))).toBe(HIDDEN_ERROR);
	});

	it("shows it for a tab that is not PHI", async () => {
		const h = await failing(() => undefined);

		expect(errorOf(await h.run({ verb: "click", target: "#a" }, [PHI]))).toContain("Cannot access contents");
	});

	it("refuses a dialog read before the page can give an error", async () => {
		const h = harness();
		h.fake.state.script = (() => ({ error: "Chart of Test Patient Alpha" })) as never;
		await h.control.allow(SESSION, "https://phi.test");
		await h.select(PHI_TAB);

		const error = errorOf(await h.run({ verb: "dialog" }, [PHI]));

		expect(error).toContain("dialog) are refused there");
		expect(error).not.toContain("Alpha");
	});
});
