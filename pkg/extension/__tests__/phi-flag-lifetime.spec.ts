import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import type { GrantAnswer } from "@/lib/background/grant-store";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { createSiteAllow } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, type FakeBrowser, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const PHI = "https://chart.phi.test";
const PHI_SITE = "https://phi.test";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const OTHER = 8;
const TITLE = "Chart of Test Patient Alpha";
const HIDDEN = "hidden: PHI site";
const DAY = 24 * 60 * 60 * 1000;
const PHI_ANSWER: GrantAnswer = { choice: "phi", scope: "session", remember: "session" };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function browser() {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [
			tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: `${PHI}/records/12345`, title: TITLE, active: true }),
			tabOf({ id: OTHER, windowId: WINDOW, groupId: GROUP, url: `${SITE}/home`, title: "Home page" }),
		],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	return fake;
}

function boot(fake: FakeBrowser, { clock = () => Date.now() }: { clock?: () => number } = {}) {
	const lock = createLock();
	const agentTabs = createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock });
	const control = createSessionControl({ storage: fake.api.storage });
	let ids = 0;
	const issued: string[] = [];
	const siteAllow = createSiteAllow({
		control,
		storage: fake.api.storage,
		windows: { open: async () => 900, close: async () => undefined, onRemoved: () => undefined },
		pageUrl: (path) => `chrome-extension://dg${path}`,
		newId: () => {
			issued.push(`id${++ids}`);
			return issued[issued.length - 1] as string;
		},
		now: clock,
	});
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs,
		isChromium: () => true,
		now: clock,
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow,
	});
	const run = async (request: Record<string, unknown>, sessionId = SESSION) => {
		const result = await handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId, agentIdentity: "claude", fetchAsset: async () => new Blob(["abc"]), deleteAsset: async () => undefined },
		} as never);
		return result.ok ? result.data.text : result.error;
	};
	const tabs = (sessionId = SESSION) => run({ verb: "tabs" }, sessionId);
	return { agentTabs, control, siteAllow, tabs, run, stop: handler.stop, lock, issued };
}

async function flagAsPhi({ siteAllow, issued }: Pick<ReturnType<typeof boot>, "siteAllow" | "issued">, sessionId = SESSION) {
	const pending = siteAllow.requestSiteAllow({ sessionId, siteKey: PHI_SITE });
	await tick();
	siteAllow.answer(issued[issued.length - 1] as string, PHI_ANSWER);
	expect(await pending).toEqual({ answer: "allow" });
}

const localOf = (fake: FakeBrowser) => fake.api.storage.local as NonNullable<FakeBrowser["api"]["storage"]["local"]>;
const localKeysOf = async (fake: FakeBrowser, prefix: string) =>
	Object.keys(await localOf(fake).get(null)).filter((key) => key.startsWith(prefix));

describe("the session PHI flag outlives the browser's session storage", () => {
	it("keeps hiding the tab after an extension reload brings the tab group back", async () => {
		const fake = browser();
		const first = boot(fake);
		await flagAsPhi(first);
		expect(await first.tabs()).toContain(`${TAB}: (${HIDDEN}) — ${PHI}`);
		await first.agentTabs.groupChanged({ groupId: GROUP });

		fake.reload();
		const second = boot(fake);
		await second.agentTabs.restore({ paired: new Set([SESSION]) });
		const text = await second.tabs();

		expect(text).not.toContain("Alpha");
		expect(text).not.toContain("12345");
		expect(text).toContain(`${TAB}: (${HIDDEN}) — ${PHI}`);
	});

	it("keeps refusing page data on the flagged site after the reload", async () => {
		const fake = browser();
		const first = boot(fake);
		await flagAsPhi(first);

		fake.reload();
		const second = boot(fake);

		await expect(second.siteAllow.assertCaptureAllowed(SESSION, `${PHI}/records/12345`)).rejects.toThrow("flagged as PHI");
		expect(await second.siteAllow.phiSites(SESSION)).toEqual([PHI_SITE]);
	});

	it("removes the flag where the session ends, from both stores", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow } = rig;
		await flagAsPhi(rig);
		expect(await localKeysOf(fake, "agentWindowPhi:")).toHaveLength(1);

		await siteAllow.forget(SESSION);

		expect(await siteAllow.phiSites(SESSION)).toEqual([]);
		expect(await localKeysOf(fake, "agentWindowPhi:")).toEqual([]);
		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([]);
	});

	it("keeps the flag when the storage read fails while the session ends", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow } = rig;
		await flagAsPhi(rig);
		const local = fake.api.storage.local as unknown as { get: (keys: unknown) => Promise<unknown> };
		const original = local.get;
		local.get = async () => {
			throw new Error("storage is unavailable");
		};

		await expect(siteAllow.forget(SESSION)).rejects.toThrow();
		local.get = original;

		expect(await localKeysOf(fake, "agentWindowPhi:")).toHaveLength(1);
	});

	it("refuses and hides when the persistent flag cannot be read", async () => {
		const fake = browser();
		const first = boot(fake);
		await flagAsPhi(first);
		fake.reload();
		const second = boot(fake);
		await second.agentTabs.restore({ paired: new Set([SESSION]) });
		const local = fake.api.storage.local as unknown as { get: (keys: unknown) => Promise<unknown> };
		local.get = async () => {
			throw new Error("storage is unavailable");
		};

		await expect(second.siteAllow.assertCaptureAllowed(SESSION, `${PHI}/x`)).rejects.toThrow();
	});

	it("keeps the flag for a new session that takes the parked group back", async () => {
		const fake = browser();
		const first = boot(fake);
		await first.control.adoptSites(SESSION, "group-key");
		await flagAsPhi(first);
		await first.siteAllow.forget(SESSION);
		await first.control.forget(SESSION);

		fake.reload();
		const second = boot(fake);
		await second.control.adoptSites("session-2", "group-key");

		expect(await second.siteAllow.phiSites("session-2")).toEqual([PHI_SITE]);
		await expect(second.siteAllow.assertCaptureAllowed("session-2", `${PHI}/records/12345`)).rejects.toThrow("flagged as PHI");
	});

	it.each(["the first", "the second"])("keeps the group flag when two sessions of the group are flagged at once and %s one fails", async (which) => {
		const fake = browser();
		const rig = boot(fake);
		const sessions = [SESSION, "session-2"];
		for (const sessionId of sessions) await rig.control.adoptSites(sessionId, "group-key");
		const failing = sessions[which === "the first" ? 0 : 1];
		const allow = rig.control.allow;
		rig.control.allow = async (sessionId, site) => {
			if (sessionId !== failing) return allow(sessionId, site);
			for (let turn = 0; turn < 5; turn++) await tick();
			throw new Error("storage is unavailable");
		};

		const asked = sessions.map((sessionId) => rig.siteAllow.requestSiteAllow({ sessionId, siteKey: PHI_SITE }));
		await tick();
		for (const id of rig.issued) rig.siteAllow.answer(id, PHI_ANSWER);
		const settled = await Promise.allSettled(asked);

		expect(settled.map((entry) => entry.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);
	});

	it("keeps the group flag for a session that adopted the group before a reload cleared its binding", async () => {
		const fake = browser();
		const first = boot(fake);
		await first.control.adoptSites(SESSION, "group-key");
		await flagAsPhi(first);
		await first.siteAllow.forget(SESSION);
		await first.control.forget(SESSION);
		await first.control.adoptSites("session-2", "group-key");

		fake.reload();
		const second = boot(fake);

		expect(await second.siteAllow.phiSites("session-2")).toEqual([PHI_SITE]);
		await expect(second.siteAllow.assertCaptureAllowed("session-2", `${PHI}/records/12345`)).rejects.toThrow("flagged as PHI");
		await second.siteAllow.dropGroup("group-key");
		expect(await second.siteAllow.phiSites("session-2")).toEqual([PHI_SITE]);
		expect(await second.control.groupKey("session-2")).toBeUndefined();
	});

	it("removes the kept binding when the session ends, and a day after the daemon lost the session", async () => {
		const fake = browser();
		const { control } = boot(fake);
		await control.adoptSites("ended", "group-key");
		await control.adoptSites("gone", "group-key");
		await control.adoptSites("live", "group-key");

		await control.forget("ended");
		for (const key of await localKeysOf(fake, "pwExtPhiGroup:")) await localOf(fake).set({ [key]: { groupKey: "group-key", at: Date.now() - 2 * DAY } });
		await control.releaseGone(new Set(["live"]));

		expect(await localKeysOf(fake, "pwExtPhiGroup:")).toEqual(["pwExtPhiGroup:live"]);
	});

	it("does not flag a session of another group key", async () => {
		const fake = browser();
		const first = boot(fake);
		await first.control.adoptSites(SESSION, "group-key");
		await flagAsPhi(first);
		await first.siteAllow.forget(SESSION);

		await first.control.adoptSites("session-3", "other-key");

		expect(await first.siteAllow.phiSites("session-3")).toEqual([]);
	});

	it("leaves no flag behind when the Allow that set it is closed by the session ending", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow } = rig;
		const pending = siteAllow.requestSiteAllow({ sessionId: SESSION, siteKey: PHI_SITE });
		await tick();
		await siteAllow.forget(SESSION);
		siteAllow.answer("id1", PHI_ANSWER);
		expect(await pending).toEqual({ answer: "closed" });

		expect(await localKeysOf(fake, "agentWindowPhi:")).toEqual([]);
		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([]);
	});
});

describe("old PHI flags are swept", () => {
	it("removes the flag of a session the daemon no longer lists after a day, and keeps a listed one", async () => {
		const fake = browser();
		let at = Date.UTC(2026, 10, 1);
		const rig = boot(fake, { clock: () => at });
		const { siteAllow } = rig;
		await flagAsPhi(rig, "gone");
		await flagAsPhi(rig, "live");
		at += 2 * DAY;

		await siteAllow.releaseGone(new Set(["live"]));

		expect(await siteAllow.phiSites("gone")).toEqual([]);
		expect(await siteAllow.phiSites("live")).toEqual([PHI_SITE]);
	});

	it("keeps a young flag of an unlisted session", async () => {
		const fake = browser();
		let at = Date.UTC(2026, 10, 1);
		const rig = boot(fake, { clock: () => at });
		const { siteAllow } = rig;
		await flagAsPhi(rig, "gone");
		at += DAY / 2;

		await siteAllow.releaseGone(new Set());

		expect(await localKeysOf(fake, "agentWindowPhi:")).toHaveLength(1);
	});

	it("keeps a group flag of any age while its group can come back", async () => {
		const fake = browser();
		let at = Date.UTC(2026, 10, 1);
		const rig = boot(fake, { clock: () => at });
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);
		at += 400 * DAY;

		await siteAllow.releaseGone(new Set([SESSION]), new Set(["group-key"]));

		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);
	});

	it("keeps the group flag of a session that joined after the sweep listed the group keys", async () => {
		const fake = browser();
		const rig = boot(fake);
		await rig.control.adoptSites(SESSION, "new-key");
		await flagAsPhi(rig);

		await rig.siteAllow.releaseGone(new Set(), new Set());

		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);
	});

	it("removes a group flag when no parked group and no live session holds its key", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);
		await control.forget(SESSION);

		await siteAllow.releaseGone(new Set([SESSION]), new Set(["other-key"]));

		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([]);
	});

	it("removes a group flag a day after the daemon lost the last session of its key", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);
		for (const key of await localKeysOf(fake, "pwExtPhiGroup:")) await localOf(fake).set({ [key]: { groupKey: "group-key", at: Date.now() - 2 * DAY } });

		await control.releaseGone(new Set([SESSION]));
		await siteAllow.releaseGone(new Set(), new Set());
		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);

		await control.releaseGone(new Set());
		await siteAllow.releaseGone(new Set(), new Set());
		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([]);
	});

	it("removes no group flag when the keys that can come back are not known", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);

		await siteAllow.releaseGone(new Set([SESSION]));

		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);
	});

	it.each([
		["one kept group", { verb: "close", keptKey: "kept-group-1" }],
		["every kept group", { verb: "close", keptAll: true }],
	])("removes the group flag when the CLI closes %s", async (_name, request) => {
		const fake = browser();
		const rig = boot(fake);
		await rig.agentTabs.bind({ sessionId: "ended", agentIdentity: "claude", groupKey: "kept-group-1", groupLabel: "claude · kept" });
		await rig.agentTabs.open({ sessionId: "ended", agentIdentity: "claude", url: `${SITE}/kept` });
		await rig.control.adoptSites("ended", "kept-group-1");
		await flagAsPhi(rig, "ended");
		await rig.agentTabs.forget({ sessionId: "ended" });
		await rig.siteAllow.forget("ended");
		await rig.control.forget("ended");
		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(1);

		expect(await rig.run(request)).toContain("1 kept group");

		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([]);
	});

	it.each([
		["removes the group flag", [], 0],
		["keeps the group flag for another live session", ["session-2"], 1],
	] as const)("a Stop that closes the group %s", async (_name, others, left) => {
		const fake = browser();
		const rig = boot(fake);
		await rig.agentTabs.bind({ sessionId: "stopped", agentIdentity: "claude", groupKey: "stop-group-1", groupLabel: "claude · stop" });
		await rig.agentTabs.open({ sessionId: "stopped", agentIdentity: "claude", url: `${SITE}/stop` });
		for (const sessionId of ["stopped", ...others]) await rig.control.adoptSites(sessionId, "stop-group-1");
		await flagAsPhi(rig, "stopped");

		await rig.stop("stopped");

		expect(await localKeysOf(fake, "agentGroupPhi:")).toHaveLength(left);
	});

	it("removes the flags of one group key when that group is gone for good", async () => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);
		await control.adoptSites("session-2", "other-key");
		await flagAsPhi(rig, "session-2");

		await siteAllow.dropGroup("group-key", SESSION);

		expect(await localKeysOf(fake, "agentGroupPhi:")).toEqual([`agentGroupPhi:other-key:${PHI_SITE}`]);
	});

	it.each([
		["another session of the key ends its group", SESSION],
		["an idle group closes and its session lives on", undefined],
	])("keeps the group flag when %s", async (_name, ended) => {
		const fake = browser();
		const rig = boot(fake);
		const { siteAllow, control } = rig;
		await control.adoptSites(SESSION, "group-key");
		await flagAsPhi(rig);
		await control.adoptSites("session-2", "group-key");

		await siteAllow.dropGroup("group-key", ended);
		await siteAllow.forget(SESSION);

		expect(await siteAllow.phiSites("session-2")).toEqual([PHI_SITE]);
		await expect(siteAllow.assertCaptureAllowed("session-2", `${PHI}/records/12345`)).rejects.toThrow("flagged as PHI");
	});

	it("drops nothing when the storage read fails", async () => {
		const fake = browser();
		let at = Date.UTC(2026, 10, 1);
		const rig = boot(fake, { clock: () => at });
		const { siteAllow } = rig;
		await flagAsPhi(rig, "gone");
		at += 40 * DAY;
		const local = fake.api.storage.local as unknown as { get: (keys: unknown) => Promise<unknown> };
		const original = local.get;
		local.get = async () => {
			throw new Error("storage is unavailable");
		};

		await expect(siteAllow.releaseGone(new Set())).rejects.toThrow();
		local.get = original;

		expect(await localKeysOf(fake, "agentWindowPhi:")).toHaveLength(1);
	});

	it("stamps a flag with no readable time instead of dropping it", async () => {
		const fake = browser();
		const at = Date.UTC(2026, 10, 1);
		const rig = boot(fake, { clock: () => at });
		const { siteAllow } = rig;
		await localOf(fake).set({ [`agentWindowPhi:gone:${PHI_SITE}`]: true });

		await siteAllow.releaseGone(new Set());

		expect(await localKeysOf(fake, "agentWindowPhi:")).toHaveLength(1);
		expect(await siteAllow.phiSites("gone")).toEqual([PHI_SITE]);
	});
});
