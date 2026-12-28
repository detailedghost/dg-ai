import { describe, expect, it } from "bun:test";
import { createAgentTabs, MAX_PARKED_GROUPS } from "@/lib/background/agent-tabs";
import { createSessionControl, MAX_GROUP_SITE_LISTS } from "@/lib/background/session-control";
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

	it("ends only the session that holds an adopted group when the person closes its last tab", async () => {
		const fake = createFakeBrowser({ windows: [windowOf({ id: 1 })], lastFocusedWindowId: 1 });
		const gone: string[] = [];
		const agentTabs = createAgentTabs({
			browserApi: fake.api,
			storage: fake.api.storage,
			lock: createLock(),
			graceMs: 20,
			onGroupGone: (sessionId) => void gone.push(sessionId),
		});
		await agentTabs.bind({ sessionId: "s1", agentIdentity: "claude", groupKey: KEY, groupLabel: LABEL });
		const { tabId } = await agentTabs.open({ sessionId: "s1", agentIdentity: "claude", url: URL_A });
		const groupId = fake.tabs.get(tabId)?.groupId as number;
		await agentTabs.forget({ sessionId: "s1" });
		await agentTabs.bind({ sessionId: "s2", agentIdentity: "claude", groupKey: KEY, groupLabel: LABEL });

		await agentTabs.tabMoved({ tabId, groupId: -1 });
		fake.removeTab(tabId);
		await agentTabs.groupRemoved({ groupId });

		expect(gone).toEqual(["s2"]);
	});

	it("retitles an adopted group with the new session's label", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });

		await bind("s2", KEY, "teal-fox · psych-now-core");

		const groupId = fake.tabs.get(tabId)?.groupId as number;
		expect(fake.groups.get(groupId)?.title).toBe("teal-fox · psych-now-core");
		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([tabId]);
	});

	it("parks an adopted group again under its new label", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2", KEY, "teal-fox · psych-now-core");
		await agentTabs.forget({ sessionId: "s2" });

		await bind("s3", KEY, "plum-owl · psych-now-core");

		expect((await agentTabs.list({ sessionId: "s3" })).map((tab) => tab.tabId)).toEqual([tabId]);
	});

	it("parks the group of the session that held the key last when each session has its own label", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1", KEY, "amber-otter · psych-now-core");
		await bind("s2", KEY, "teal-fox · psych-now-core");
		await open("s1");
		const second = await open("s2");
		await agentTabs.forget({ sessionId: "s1" });
		await agentTabs.forget({ sessionId: "s2" });

		await bind("s3", KEY, "plum-owl · psych-now-core");

		expect((await agentTabs.list({ sessionId: "s3" })).map((tab) => tab.tabId)).toEqual([second.tabId]);
	});

	it("keeps the sites of the first session when the second session of the key closes its group", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1", KEY, "amber-otter · psych-now-core");
		await bind("s2", KEY, "teal-fox · psych-now-core");
		await open("s1");
		await open("s2");

		expect(await agentTabs.primaryGroupKeyOf("s2")).toBeUndefined();
		expect(await agentTabs.primaryGroupKeyOf("s1")).toBe(KEY);
		expect(await agentTabs.closeGroup({ sessionId: "s2" })).toEqual({ closed: 1, released: 0 });
	});

	it("keeps a session primary when it binds again after a second session joined its key", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1", KEY, "amber-otter · psych-now-core");
		const first = await open("s1");
		await bind("s2", KEY, "teal-fox · psych-now-core");
		await bind("s1", KEY, "amber-otter · psych-now-core");

		expect(await agentTabs.primaryGroupKeyOf("s1")).toBe(KEY);
		expect(await agentTabs.primaryGroupKeyOf("s2")).toBeUndefined();
		await agentTabs.forget({ sessionId: "s1" });
		await agentTabs.forget({ sessionId: "s2" });

		await bind("s3", KEY, "plum-owl · psych-now-core");

		expect((await agentTabs.list({ sessionId: "s3" })).map((tab) => tab.tabId)).toEqual([first.tabId]);
	});

	it("retitles a live group when its session binds again under a new label, and parks it", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");

		await bind("s1", KEY, "amber-otter · psych-now-core");

		const groupId = fake.tabs.get(tabId)?.groupId as number;
		expect(fake.groups.get(groupId)?.title).toBe("amber-otter · psych-now-core");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2", KEY, "teal-fox · psych-now-core");
		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([tabId]);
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

	it("does not take a parked group that a live session already owns", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		const groupId = fake.tabs.get(tabId)?.groupId as number;
		await agentTabs.forget({ sessionId: "s1" });
		await agentTabs.adopt({ sessionId: "s9", agentIdentity: "other", tabId });
		fake.renumberGroup(groupId, 901);
		fake.reload();
		await agentTabs.adopt({ sessionId: "s9", agentIdentity: "other", tabId });

		expect(await bind("s2")).toEqual([]);
		expect(await agentTabs.list({ sessionId: "s2" })).toEqual([]);
	});

	it("does not adopt a user's group that only shares the title", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		const groupId = fake.tabs.get(tabId)?.groupId as number;
		await agentTabs.forget({ sessionId: "s1" });
		fake.dropGroup(groupId);
		fake.addGroup({ id: 77, windowId: 1, title: LABEL });
		fake.addGroup({ id: 78, windowId: 1, title: LABEL });

		expect(await bind("s2")).toEqual([]);
	});

	it("does not adopt the parked group after the person renamed it", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		const groupId = fake.tabs.get(tabId)?.groupId as number;
		await agentTabs.forget({ sessionId: "s1" });
		const group = fake.groups.get(groupId);
		if (group) group.title = "my research";

		expect(await bind("s2")).toEqual([]);
	});

	it("does not adopt by title when another key parked a group with the same title", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const first = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2", OTHER_KEY, LABEL);
		await open("s2");
		await agentTabs.forget({ sessionId: "s2" });
		fake.renumberGroup(fake.tabs.get(first.tabId)?.groupId as number, 950);

		expect(await bind("s3")).toEqual([]);
	});

	it("hands the group back without parking it when the session is stopped", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await open("s1");
		await agentTabs.forget({ sessionId: "s1", keep: false });

		expect(await bind("s2")).toEqual([]);
	});

	it("keeps the park when the group cannot be updated, so a later start can try again", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1");
		const { tabId } = await open("s1");
		await agentTabs.forget({ sessionId: "s1" });
		fake.raw.tabGroups.update.mockImplementationOnce(async () => {
			throw new Error("busy");
		});

		await expect(bind("s2")).rejects.toThrow("busy");
		await agentTabs.forget({ sessionId: "s2" });
		expect(await bind("s3")).toEqual([tabId]);
	});

	it("keeps at most MAX_PARKED_GROUPS parked groups, dropping the oldest", async () => {
		const { fake, agentTabs, bind, open } = setup();
		for (let n = 0; n <= MAX_PARKED_GROUPS; n++) {
			await bind(`s${n}`, `key-${n}`, `label ${n}`);
			await open(`s${n}`);
			await agentTabs.forget({ sessionId: `s${n}` });
			await Bun.sleep(1);
		}
		const parked = Object.keys((await fake.api.storage.local?.get(null)) ?? {}).filter((key) => key.startsWith("agentGroupParked:"));
		expect(parked).toHaveLength(MAX_PARKED_GROUPS);
		expect(parked).not.toContain("agentGroupParked:key-0");
	});

	it("names the primary group key of a session, and none for its second group", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("s1");
		await bind("s2");
		await open("s1");
		await open("s2");
		expect(await agentTabs.primaryGroupKeyOf("s1")).toBe(KEY);
		expect(await agentTabs.primaryGroupKeyOf("s2")).toBeUndefined();
		expect(await agentTabs.primaryGroupKeyOf("s9")).toBeUndefined();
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

	it("leaves out the PHI sites, so the next session asks about them again", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.allow("s1", "https://ehr.example.org");
		await control.parkSites("s1", KEY, ["https://ehr.example.org"]);

		await control.adoptSites("s2", KEY);

		expect(await control.allowed("s2", "https://example.com")).toBe(true);
		expect(await control.allowed("s2", "https://ehr.example.org")).toBe(false);
	});

	it("clears the kept list at once when a session of that key is stopped", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		await control.allow("s1", "https://example.com");
		await control.parkSites("s1", KEY);
		await control.adoptSites("s2", KEY);
		await control.stop("s2");

		await control.adoptSites("s3", KEY);

		expect(await control.allowed("s3", "https://example.com")).toBe(false);
	});

	it("keeps at most MAX_GROUP_SITE_LISTS kept lists, dropping the oldest", async () => {
		const fake = createFakeBrowser();
		const control = createSessionControl({ storage: fake.api.storage });
		for (let n = 0; n <= MAX_GROUP_SITE_LISTS; n++) {
			await control.allow(`s${n}`, "https://example.com");
			await control.parkSites(`s${n}`, `key-${n}`);
			await Bun.sleep(1);
		}
		const lists = Object.keys((await fake.api.storage.local?.get(null)) ?? {}).filter((key) => key.startsWith("pwExtGroupSites:"));
		expect(lists).toHaveLength(MAX_GROUP_SITE_LISTS);
		expect(lists).not.toContain("pwExtGroupSites:key-0");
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

describe("group ownership handover", () => {
	it("keeps the promoted primary's sites when a session starts after the first primary parked", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a", KEY, "amber-otter · psych-now-core");
		await open("a");
		await bind("b", KEY, "teal-fox · psych-now-core");
		await open("b");
		await agentTabs.forget({ sessionId: "a" });

		const adopted = await bind("c", KEY, "plum-owl · psych-now-core");

		expect(adopted).toEqual([]);
		expect(await agentTabs.primaryGroupKeyOf("b")).toBe(KEY);
		expect(await agentTabs.primaryGroupKeyOf("c")).toBeUndefined();
	});

	it("promotes a secondary when its primary is forgotten", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a");
		await bind("b");
		await open("a");
		await open("b");

		await agentTabs.forget({ sessionId: "a" });

		expect(await agentTabs.primaryGroupKeyOf("b")).toBe(KEY);
	});

	it("promotes a secondary when its primary closes its group", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a");
		await bind("b");
		await open("a");
		await open("b");

		await agentTabs.closeGroup({ sessionId: "a" });

		expect(await agentTabs.primaryGroupKeyOf("b")).toBe(KEY);
	});

	it("does not promote a secondary when another secondary ends", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a");
		await bind("b");
		await bind("c");
		await open("a");
		await open("b");
		await open("c");

		await agentTabs.forget({ sessionId: "b" });

		expect(await agentTabs.primaryGroupKeyOf("c")).toBeUndefined();
	});

	it("parks a recovered group that still has an old title", async () => {
		const { fake, agentTabs, bind, open } = setup();
		await bind("s1", KEY, "claude · psych-now-core");
		const { tabId } = await open("s1");
		await fake.api.storage.session.remove("agentGroupBinding:s1");

		await bind("s1", KEY, "amber-otter · psych-now-core");
		await agentTabs.forget({ sessionId: "s1" });
		await bind("s2", KEY, "teal-fox · psych-now-core");

		expect((await agentTabs.list({ sessionId: "s2" })).map((tab) => tab.tabId)).toEqual([tabId]);
	});
	it("keeps one primary when a session forgets after it closed its group", async () => {
		const { agentTabs, bind, open } = setup();
		for (const id of ["a", "b", "c"]) {
			await bind(id);
			await open(id);
		}

		await agentTabs.closeGroup({ sessionId: "a" });
		await agentTabs.forget({ sessionId: "a" });

		const primaries = await Promise.all(["b", "c"].map((id) => agentTabs.primaryGroupKeyOf(id)));
		expect(primaries.filter((key) => key !== undefined)).toHaveLength(1);
	});

	it("keeps one primary when a session closes its group twice", async () => {
		const { agentTabs, bind, open } = setup();
		for (const id of ["a", "b", "c"]) {
			await bind(id);
			await open(id);
		}

		await agentTabs.closeGroup({ sessionId: "a" });
		await agentTabs.closeGroup({ sessionId: "a" });

		const primaries = await Promise.all(["b", "c"].map((id) => agentTabs.primaryGroupKeyOf(id)));
		expect(primaries.filter((key) => key !== undefined)).toHaveLength(1);
	});

	it("leaves a parked group alone when a secondary binds while a promoted primary lives", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a");
		const first = await open("a");
		await bind("b");
		await open("b");
		await agentTabs.forget({ sessionId: "a" });

		const adopted = await bind("c");

		expect(adopted).toEqual([]);
		expect(await agentTabs.primaryGroupKeyOf("b")).toBe(KEY);
		expect(await agentTabs.primaryGroupKeyOf("c")).toBeUndefined();
		expect((await agentTabs.listParked()).map((group) => group.groupKey)).toEqual([KEY]);
		expect(first.tabId).toBeDefined();
	});

	it("promotes a secondary that has a group over one that never opened one", async () => {
		const { agentTabs, bind, open } = setup();
		await bind("a");
		await bind("b");
		await bind("c");
		await open("a");
		await open("c");

		await agentTabs.forget({ sessionId: "a" });

		expect(await agentTabs.primaryGroupKeyOf("c")).toBe(KEY);
		expect(await agentTabs.primaryGroupKeyOf("b")).toBeUndefined();
	});
});
