import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createFakeBrowser, createLock, windowOf } from "./utils/fake-browser";

const KEY = "kept-group-1";
const LABEL = "claude · psych-now-core";
const MINUTE_MS = 60 * 1000;
const IDLE_MS = 60 * MINUTE_MS;

function setup({ busy = () => false }: { busy?: (agent: { sessionId: string }) => boolean } = {}) {
	const fake = createFakeBrowser({ windows: [windowOf({ id: 1 })], lastFocusedWindowId: 1 });
	let now = 1_000_000_000_000;
	const agentTabs = createAgentTabs({
		browserApi: fake.api,
		storage: fake.api.storage,
		lock: createLock(),
		busy,
		now: () => now,
	});
	const open = (sessionId: string, url = "https://a.example.test/") =>
		agentTabs.open({ sessionId, agentIdentity: "claude", url });
	const bind = (sessionId: string, groupKey = KEY) =>
		agentTabs.bind({ sessionId, agentIdentity: "claude", groupKey, groupLabel: LABEL });
	return { fake, agentTabs, open, bind, advance: (ms: number) => void (now += ms) };
}

describe("handed-over tabs", () => {
	it("ungroups a tab the person handed over and closes the tabs the agent opened", async () => {
		const { fake, agentTabs, open } = setup();
		const opened = await open("s1");
		const mine = fake.addTab({ id: 900, windowId: 1, url: "https://mine.example.test/" });
		await agentTabs.adopt({ sessionId: "s1", agentIdentity: "claude", tabId: mine.id });

		expect(await agentTabs.closeGroup({ sessionId: "s1" })).toEqual({ closed: 1, released: 1 });

		expect(fake.tabs.has(opened.tabId)).toBe(false);
		expect(fake.tabs.get(mine.id)?.groupId).toBe(-1);
	});
});

describe("tabs the agent did not open", () => {
	it("ungroups a tab the person made in the group and closes the agent's tabs", async () => {
		const { fake, agentTabs, open } = setup();
		const opened = await open("s1");
		const groupId = fake.tabs.get(opened.tabId)?.groupId as number;
		const mine = fake.addTab({ id: 901, windowId: 1, groupId, url: "https://mine.example.test/" });

		expect(await agentTabs.closeGroup({ sessionId: "s1" })).toEqual({ closed: 1, released: 1 });

		expect(fake.tabs.has(opened.tabId)).toBe(false);
		expect(fake.tabs.get(mine.id)?.groupId).toBe(-1);
	});
});

describe("closeIdle", () => {
	it("closes a group idle for the full hour and returns its key with the session that held it", async () => {
		const { fake, agentTabs, open, bind, advance } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		advance(IDLE_MS);

		expect(await agentTabs.closeIdle({ idleMs: IDLE_MS })).toEqual([{ groupKey: KEY, sessionId: "s1" }]);

		expect(fake.tabs.has(tabId)).toBe(false);
		expect(await agentTabs.list({ sessionId: "s1" })).toEqual([]);
	});

	it("keeps a group idle for 59 minutes", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(59 * MINUTE_MS);

		expect(await agentTabs.closeIdle({ idleMs: IDLE_MS })).toEqual([]);

		expect(fake.tabs.has(tabId)).toBe(true);
	});

	it("closes the group of a session with no group key without a key to drop", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(IDLE_MS);

		expect(await agentTabs.closeIdle({ idleMs: IDLE_MS })).toEqual([]);

		expect(fake.tabs.has(tabId)).toBe(false);
	});

	it("restarts the clock on an agent verb", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(59 * MINUTE_MS);
		await agentTabs.touch({ sessionId: "s1" });
		advance(2 * MINUTE_MS);

		await agentTabs.closeIdle({ idleMs: IDLE_MS });

		expect(fake.tabs.has(tabId)).toBe(true);
	});

	it("restarts the clock when the person uses a tab in the group", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(59 * MINUTE_MS);
		await agentTabs.touchGroup({ groupId: fake.tabs.get(tabId)?.groupId as number });
		advance(2 * MINUTE_MS);

		await agentTabs.closeIdle({ idleMs: IDLE_MS });

		expect(fake.tabs.has(tabId)).toBe(true);
	});

	it("ignores activity in another group", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(IDLE_MS);
		await agentTabs.touchGroup({ groupId: 999 });

		await agentTabs.closeIdle({ idleMs: IDLE_MS });

		expect(fake.tabs.has(tabId)).toBe(false);
	});

	it("skips a busy session", async () => {
		const { fake, agentTabs, open, advance } = setup({ busy: ({ sessionId }) => sessionId === "s1" });
		const busyTab = await open("s1");
		const idleTab = await open("s2");
		advance(IDLE_MS);

		await agentTabs.closeIdle({ idleMs: IDLE_MS });

		expect(fake.tabs.has(busyTab.tabId)).toBe(true);
		expect(fake.tabs.has(idleTab.tabId)).toBe(false);
	});

	it("stamps a record with no time instead of closing it", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		const key = "agentTabs:s1";
		const stored = (await fake.api.storage.session.get(key))[key] as Record<string, unknown>;
		const { lastActiveAt: _dropped, ...legacy } = stored;
		await fake.api.storage.session.set({ [key]: legacy });

		await agentTabs.closeIdle({ idleMs: IDLE_MS });
		expect(fake.tabs.has(tabId)).toBe(true);

		advance(IDLE_MS);
		await agentTabs.closeIdle({ idleMs: IDLE_MS });
		expect(fake.tabs.has(tabId)).toBe(false);
	});

	it("lets the next open start a new group after an idle close", async () => {
		const { fake, agentTabs, open, advance } = setup();
		await open("s1");
		advance(IDLE_MS);
		await agentTabs.closeIdle({ idleMs: IDLE_MS });

		const next = await open("s1", "https://b.example.test/");

		expect(fake.tabs.has(next.tabId)).toBe(true);
		expect(await agentTabs.list({ sessionId: "s1" })).toHaveLength(1);
	});
});

describe("recovery", () => {
	it("restarts the idle clock for a group recovered after a reload", async () => {
		const { fake, agentTabs, open, advance } = setup();
		const { tabId } = await open("s1");
		advance(58 * MINUTE_MS);
		await agentTabs.touch({ sessionId: "s1" });
		advance(3 * MINUTE_MS);
		await fake.api.storage.session.remove("agentTabs:s1");

		await agentTabs.restore();

		expect(await agentTabs.closeIdle({ idleMs: IDLE_MS })).toEqual([]);
		expect(fake.tabs.has(tabId)).toBe(true);
	});
});
