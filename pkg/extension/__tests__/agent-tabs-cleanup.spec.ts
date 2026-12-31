import { describe, expect, it } from "bun:test";
import { createAgentTabs, PARKED_GROUP_TTL_MS } from "@/lib/background/agent-tabs";
import { createSessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, windowOf } from "./utils/fake-browser";

const KEY = "0123456789abcdef";
const OTHER_KEY = "fedcba9876543210";
const LABEL = "claude · psych-now-core";
const DAY_MS = 24 * 60 * 60 * 1000;

function setup() {
	const fake = createFakeBrowser({ windows: [windowOf({ id: 1 })], lastFocusedWindowId: 1 });
	let now = 1_000_000_000_000;
	const agentTabs = createAgentTabs({
		browserApi: fake.api,
		storage: fake.api.storage,
		lock: createLock(),
		now: () => now,
	});
	const bind = (sessionId: string, groupKey = KEY, groupLabel = LABEL) =>
		agentTabs.bind({ sessionId, agentIdentity: "claude", groupKey, groupLabel });
	const open = (sessionId: string, url = "https://a.example.test/") =>
		agentTabs.open({ sessionId, agentIdentity: "claude", url });
	const parkedKeys = async () =>
		Object.keys((await fake.api.storage.local?.get(null)) ?? {}).filter((key) => key.startsWith("agentGroupParked:"));
	return { fake, agentTabs, bind, open, parkedKeys, advance: (ms: number) => void (now += ms) };
}

describe("closeGroup", () => {
	it("closes every tab of the session's group and forgets the group", async () => {
		const { fake, agentTabs, bind, open, parkedKeys } = setup();
		await bind("s1");
		const first = await open("s1");
		const second = await open("s1", "https://b.example.test/");

		expect(await agentTabs.closeGroup({ sessionId: "s1" })).toEqual({ closed: 2, released: 0, groupKey: KEY });

		expect(fake.tabs.has(first.tabId)).toBe(false);
		expect(fake.tabs.has(second.tabId)).toBe(false);
		expect(await agentTabs.list({ sessionId: "s1" })).toEqual([]);
		await agentTabs.forget({ sessionId: "s1" });
		expect(await parkedKeys()).toEqual([]);
	});

	it("returns the group key and unbinds it, so the session's end keeps no sites for the key", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");

		expect(await agentTabs.closeGroup({ sessionId: "s1" })).toEqual({ closed: 1, released: 0, groupKey: KEY });

		expect(await agentTabs.primaryGroupKeyOf("s1")).toBeUndefined();
	});

	it("returns the group key when the session's group is already gone", async () => {
		const { agentTabs, bind } = setup();
		await bind("s1");

		expect(await agentTabs.closeGroup({ sessionId: "s1" })).toEqual({ closed: 0, released: 0, groupKey: KEY });
	});

	it("parks a group the session opens after close --group, so the prune can still close it", async () => {
		const { agentTabs, bind, open, parkedKeys } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.closeGroup({ sessionId: "s1" });
		await open("s1", "https://b.example.test/");

		await agentTabs.forget({ sessionId: "s1" });

		expect(await parkedKeys()).toEqual([`agentGroupParked:${KEY}`]);
		expect(await agentTabs.primaryGroupKeyOf("s1")).toBeUndefined();
	});

	it("returns no key from a second group of the key, so the primary group's kept sites stay", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");
		await bind("s2");
		await open("s2");

		expect(await agentTabs.closeGroup({ sessionId: "s2" })).toEqual({ closed: 1, released: 0 });
	});

	it("leaves the parked group of another session with the same key", async () => {
		const { fake, agentTabs, bind, open, parkedKeys } = setup();
		await bind("s1");
		const kept = await open("s1");
		await bind("s2");
		await open("s2");
		await agentTabs.forget({ sessionId: "s1" });

		await agentTabs.closeGroup({ sessionId: "s2" });

		expect(fake.tabs.has(kept.tabId)).toBe(true);
		expect(await parkedKeys()).toEqual([`agentGroupParked:${KEY}`]);
	});

	it("closes no tab outside the group, nor a tab in another agent's group", async () => {
		const { fake, agentTabs, bind, open } = setup();
		const mine = fake.addTab({ id: 900, windowId: 1, url: "https://mine.example.test/" });
		await bind("s1");
		await open("s1");
		await bind("s2", OTHER_KEY, "codex · other");
		const other = await open("s2");

		await agentTabs.closeGroup({ sessionId: "s1" });

		expect(fake.tabs.has(mine.id)).toBe(true);
		expect(fake.tabs.has(other.tabId)).toBe(true);
	});

	it("reports zero when the session has no group", async () => {
		const { agentTabs } = setup();
		expect(await agentTabs.closeGroup({ sessionId: "s9" })).toEqual({ closed: 0, released: 0 });
	});
});

describe("pruneParked", () => {
	it("closes a parked group unused for longer than the limit and returns its key", async () => {
		const { fake, agentTabs, bind, open, parkedKeys, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		advance(PARKED_GROUP_TTL_MS + 1);

		expect(await agentTabs.pruneParked()).toEqual([KEY]);

		expect(fake.tabs.has(tabId)).toBe(false);
		expect(await parkedKeys()).toEqual([]);
	});

	it("keeps a parked group used within the limit", async () => {
		const { fake, agentTabs, bind, open, parkedKeys, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		advance(PARKED_GROUP_TTL_MS - DAY_MS);

		expect(await agentTabs.pruneParked()).toEqual([]);

		expect(fake.tabs.has(tabId)).toBe(true);
		expect(await parkedKeys()).toEqual([`agentGroupParked:${KEY}`]);
	});

	it("drops an old parked record whose group is gone, and closes nothing else", async () => {
		const { fake, agentTabs, bind, open, parkedKeys, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		fake.dropGroup(fake.tabs.get(tabId)?.groupId as number);
		advance(PARKED_GROUP_TTL_MS + 1);

		expect(await agentTabs.pruneParked()).toEqual([KEY]);

		expect(fake.tabs.has(tabId)).toBe(true);
		expect(await parkedKeys()).toEqual([]);
	});

	it("never closes a group found only by its title, such as the person's own group after a restart", async () => {
		const { fake, agentTabs, bind, open, parkedKeys, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		fake.renumberGroup(fake.tabs.get(tabId)?.groupId as number, 905);
		advance(PARKED_GROUP_TTL_MS + 1);

		expect(await agentTabs.pruneParked()).toEqual([KEY]);

		expect(fake.tabs.has(tabId)).toBe(true);
		expect(await parkedKeys()).toEqual([]);
	});

	it("shows a parked record with no time as parked now", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		const stored = (await fake.api.storage.local?.get(`agentGroupParked:${KEY}`)) ?? {};
		const { parkedAt: _dropped, ...legacy } = stored[`agentGroupParked:${KEY}`] as Record<string, unknown>;
		await fake.api.storage.local?.set({ [`agentGroupParked:${KEY}`]: legacy });

		expect((await agentTabs.listParked())[0]?.parkedAt).toBe(1_000_000_000_000);
	});

	it("stamps a parked record with no time instead of closing it", async () => {
		const { fake, agentTabs, bind, open, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		const stored = (await fake.api.storage.local?.get(`agentGroupParked:${KEY}`)) ?? {};
		const { parkedAt: _dropped, ...legacy } = stored[`agentGroupParked:${KEY}`] as Record<string, unknown>;
		await fake.api.storage.local?.set({ [`agentGroupParked:${KEY}`]: legacy });

		expect(await agentTabs.pruneParked()).toEqual([]);
		advance(PARKED_GROUP_TTL_MS - DAY_MS);
		expect(await agentTabs.pruneParked()).toEqual([]);

		expect(fake.tabs.has(tabId)).toBe(true);
	});

	it("does not close a group a live session took back", async () => {
		const { fake, agentTabs, bind, open, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2");
		advance(PARKED_GROUP_TTL_MS + 1);

		expect(await agentTabs.pruneParked()).toEqual([]);

		expect(fake.tabs.has(tabId)).toBe(true);
	});

	it("keeps parked groups of other keys within the limit", async () => {
		const { agentTabs, bind, open, parkedKeys, advance } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		advance(PARKED_GROUP_TTL_MS + 1);
		await bind("s2", OTHER_KEY, "codex · other");
		await open("s2");
		await agentTabs.forget({ sessionId: "s2" });

		expect(await agentTabs.pruneParked()).toEqual([KEY]);

		expect(await parkedKeys()).toEqual([`agentGroupParked:${OTHER_KEY}`]);
	});
});

describe("listParked and closeParked", () => {
	it("lists parked groups with their title, tab count and age", async () => {
		const { agentTabs, bind, open, advance } = setup();
		await bind("s1");
		await open("s1");
		await open("s1", "https://b.example.test/");
		const parkedAt = 1_000_000_000_000;
		await agentTabs.forget({ sessionId: "s1" });
		advance(DAY_MS);

		expect(await agentTabs.listParked()).toEqual([{ groupKey: KEY, title: LABEL, tabs: 2, parkedAt }]);
	});

	it("lists parked groups without reading every stored value", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await fake.api.storage.local?.set({ "webmcpScriptCode:big": "x".repeat(1000) });
		const get = fake.api.storage.local?.get as unknown as { mock: { calls: unknown[][] }; mockClear(): void };
		get.mockClear();

		expect((await agentTabs.listParked()).map((group) => group.groupKey)).toEqual([KEY]);
		expect(get.mock.calls.some(([keys]) => keys === null || keys === undefined)).toBe(false);
	});

	it("closes one parked group by key and leaves the others", async () => {
		const { fake, agentTabs, bind, open, parkedKeys } = setup();
		await bind("s1");
		const first = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2", OTHER_KEY, "codex · other");
		const second = await open("s2");
		await agentTabs.forget({ sessionId: "s2" });

		expect(await agentTabs.closeParked({ groupKey: KEY })).toEqual({ closed: 1, removed: true });

		expect(fake.tabs.has(first.tabId)).toBe(false);
		expect(fake.tabs.has(second.tabId)).toBe(true);
		expect(await parkedKeys()).toEqual([`agentGroupParked:${OTHER_KEY}`]);
	});
});

describe("closeParked after a take-back", () => {
	it("reports nothing removed when a live session took the group back", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2");

		expect(await agentTabs.closeParked({ groupKey: KEY })).toEqual({ closed: 0, removed: false });

		expect(fake.tabs.has(tabId)).toBe(true);
	});
});

describe("dropKeptSites", () => {
	it("removes the kept site list of one key", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.parkSites("s1", KEY);
		await control.parkSites("s1", OTHER_KEY);

		await control.dropKeptSites(KEY);

		await control.adoptSites("s2", KEY);
		await control.adoptSites("s3", OTHER_KEY);
		expect(await control.allowed("s2", "https://example.com")).toBe(false);
		expect(await control.allowed("s3", "https://example.com")).toBe(true);
	});
});
