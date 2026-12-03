import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createSessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, windowOf } from "./utils/fake-browser";

const KEY = "0123456789abcdef";
const OTHER_KEY = "fedcba9876543210";
const LABEL = "claude · psych-now-core";
const URL_A = "https://a.example.test/";

function setup() {
	const fake = createFakeBrowser({ windows: [windowOf({ id: 1 })], lastFocusedWindowId: 1 });
	const agentTabs = createAgentTabs({
		browserApi: fake.api,
		storage: fake.api.storage,
		lock: createLock(),
	});
	const bind = (sessionId: string, groupKey = KEY, groupLabel = LABEL) =>
		agentTabs.bind({ sessionId, agentIdentity: "claude", groupKey, groupLabel });
	const open = (sessionId: string, url = URL_A) =>
		agentTabs.open({ sessionId, agentIdentity: "claude", url });
	return { fake, agentTabs, bind, open };
}

describe("agent tab group across sessions", () => {
	it("titles a bound session's group with the stable label", async () => {
		const { fake, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		const groupId = fake.tabs.get(tabId)?.groupId as number;
		expect(fake.groups.get(groupId)?.title).toBe(LABEL);
	});

	it("lists the old tabs after close and a new start with the same key", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });

		const adopted = await bind("s2");

		expect(adopted).toEqual([tabId]);
		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([tabId]);
		expect(fake.tabs.get(tabId)?.groupId).toBeDefined();
	});

	it("drops a closed tab from the adopted list", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const first = await open("s1");
		const second = await open("s1", "https://b.example.test/");
		await agentTabs.forget({ sessionId: "s1" });
		fake.removeTab(first.tabId);

		await bind("s2");

		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([second.tabId]);
	});

	it("finds the group again by title after a browser restart gives it a new id", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		const oldGroup = fake.tabs.get(tabId)?.groupId as number;
		await agentTabs.forget({ sessionId: "s1" });
		fake.reload();
		await agentTabs.clearAll();
		fake.renumberGroup(oldGroup, 900);

		await bind("s2");

		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([tabId]);
	});

	it("starts empty when the parked group is gone", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		fake.dropGroup(fake.tabs.get(tabId)?.groupId as number);

		expect(await bind("s2")).toEqual([]);
		expect(await agentTabs.list({ sessionId: "s2" })).toEqual([]);
	});

	it("does not adopt the group of another key", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.forget({ sessionId: "s1" });

		expect(await bind("s2", OTHER_KEY, "codex · other")).toEqual([]);
		expect(await agentTabs.list({ sessionId: "s2" })).toEqual([]);
	});

	it("gives a second live session with the same key its own group and shares no tab", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		await bind("s2");
		const first = await open("s1");
		const second = await open("s2");

		const firstGroup = fake.tabs.get(first.tabId)?.groupId as number;
		const secondGroup = fake.tabs.get(second.tabId)?.groupId as number;
		expect(firstGroup).not.toBe(secondGroup);
		expect(fake.groups.get(secondGroup)?.title).toBe(`${LABEL} · 2`);
		expect((await agentTabs.list({ sessionId: "s1" })).map((tab) => tab.tabId)).toEqual([first.tabId]);
		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([second.tabId]);
	});

	it("parks only the primary group, so a later start adopts it and not the second one", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await bind("s2");
		const first = await open("s1");
		await open("s2");
		await agentTabs.forget({ sessionId: "s2" });
		await agentTabs.forget({ sessionId: "s1" });

		await bind("s3");

		expect((await agentTabs.list({ sessionId: "s3" })).map((tab) => tab.tabId)).toEqual([first.tabId]);
	});

	it("does not take a group that a live session still owns", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");

		expect(await bind("s2")).toEqual([]);
	});

	it("reports the group key of a bound session", async () => {
		const { agentTabs, bind } = setup();
		await bind("s1");
		expect(await agentTabs.groupKeyOf("s1")).toBe(KEY);
		expect(await agentTabs.groupKeyOf("s9")).toBeUndefined();
	});
});

describe("site allowlist per group key", () => {
	it("carries the allowed sites to a new session with the same key", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.parkSites("s1", KEY);
		await control.forget("s1");

		await control.adoptSites("s2", KEY);

		expect(await control.allowed("s2", "https://example.com")).toBe(true);
	});

	it("keeps the sites of one key away from another key", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.parkSites("s1", KEY);

		await control.adoptSites("s2", OTHER_KEY);

		expect(await control.allowed("s2", "https://example.com")).toBe(false);
	});

	it("parks an empty list after a Stop, so a Stop is not undone by the next session", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.parkSites("s1", KEY);
		await control.allow("s2", "https://other.example");
		await control.stop("s2");
		await control.parkSites("s2", KEY);

		await control.adoptSites("s3", KEY);

		expect(await control.allowed("s3", "https://example.com")).toBe(false);
	});
});
