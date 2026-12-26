import { describe, expect, it, mock } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPhiAllowances } from "@/lib/background/phi-allowance";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { PHI_CHANGED_DURING } from "@/lib/background/phi-hidden";
import { createSessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const PHI = "https://chart.phi.test";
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

function harness({ url = `${PHI}/chart`, frames, failRead = false, onPage }: { url?: string; frames?: { frameId: number; parentFrameId: number; url?: string }[]; failRead?: boolean; onPage?: () => void } = {}) {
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
	const noted: string[][] = [];
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow: { requestSiteAllow: async () => ({ answer: "allow" }), assertCaptureAllowed: async () => undefined },
		allowances,
		phiGate: { noteConfigSites: mock(async (sites: readonly string[]) => void noted.push([...sites])) },
	});
	const run = (request: Record<string, unknown>, phiSites: string[] = [PHI]) =>
		handler({
			request: { ...request, phiSites },
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { fake, control, allowances, run, kinds, noted, pointerArgs, allow: () => control.allow(SESSION, siteKey(url)) };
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

	it("treats a failed read of the allowance as no allowance", async () => {
		const h = await ready({ failRead: true });

		expect(textOf(await h.run({ verb: "count", target: "button" }))).toContain("phi_sites");
		expect(h.kinds).toEqual([]);
	});

	it("passes the config list to the gate so the recorders know it", async () => {
		const h = await ready();
		await h.run({ verb: "tabs" }, [PHI, "https://b.test"]);

		expect(h.noted.at(-1)).toEqual([PHI, "https://b.test"]);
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
