import { describe, expect, it } from "bun:test";
import type { PwExtRequest } from "@dg/common";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { createSiteAllow } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const USER_WINDOW = 3;
const USER_TAB = 21;
const SITE = "https://app.example.test/home";

async function harness(options: { answer?: "allow" | "deny"; allowed?: boolean; noWindow?: boolean } = {}) {
	const fake = createFakeBrowser(
		options.noWindow
			? { windows: [], lastFocusedWindowId: 999 }
			: {
					windows: [windowOf({ id: USER_WINDOW })],
					lastFocusedWindowId: USER_WINDOW,
					tabs: [tabOf({ id: USER_TAB, windowId: USER_WINDOW, url: "https://user.example.test/", active: true })],
				},
	);
	const storage = fake.api.storage;
	const control = createSessionControl({ storage });
	if (options.allowed) await control.allow(SESSION, "https://example.test");
	const lock = createLock();
	const agentTabs = createAgentTabs({ browserApi: fake.api, storage, lock });
	const prompts: string[] = [];
	const siteAllow = createSiteAllow({
		control,
		storage,
		pageUrl: (path) => `chrome-extension://dg${path}`,
		newId: () => "prompt-1",
		windows: {
			open: async (url) => {
				prompts.push(url);
				queueMicrotask(() => siteAllow.answer("prompt-1", { choice: options.answer ?? "allow", scope: "session", remember: "session" }));
				return 900;
			},
			close: async () => undefined,
			onRemoved: () => undefined,
		},
	});
	const handler = createPwExtHandler({ browserApi: fake.api, agentTabs, lock, control, siteAllow });
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: {
				sessionId: SESSION,
				agentIdentity: "agent",
				fetchAsset: async () => new Blob(),
				deleteAsset: async () => undefined,
				storeCredential: async () => "",
			},
		} as never);
	return { run, fake, prompts };
}

const agentTabsOf = (h: Awaited<ReturnType<typeof harness>>) =>
	[...h.fake.tabs.values()].filter((tab) => tab.id !== USER_TAB);

describe.each<PwExtRequest["verb"]>(["open", "new"])("%s with no agent tab yet", (verb) => {
	const request = { verb, url: SITE } as PwExtRequest;

	it("adds a background tab to the group in the active window and opens no window", async () => {
		const h = await harness({ allowed: true });
		expect(await h.run(request)).toMatchObject({ ok: true });
		expect(h.prompts).toEqual([]);
		expect(h.fake.raw.windows.create).not.toHaveBeenCalled();
		const [tab] = agentTabsOf(h);
		expect(tab?.url).toBe(SITE);
		expect(tab?.windowId).toBe(USER_WINDOW);
		expect(tab?.active).toBe(false);
		expect(h.fake.tabs.get(USER_TAB)?.active).toBe(true);
		const record = h.fake.record(SESSION);
		expect(tab?.groupId).toBe(record?.groupId as number);
		expect(record?.selectedTabId).toBe(tab?.id as number);
	});

	it("opens a window only when no normal window exists", async () => {
		const h = await harness({ allowed: true, noWindow: true });
		expect(await h.run(request)).toMatchObject({ ok: true });
		expect(h.fake.raw.windows.create).toHaveBeenCalledTimes(1);
		expect(h.fake.raw.windows.create.mock.calls[0]?.[0]).toMatchObject({ focused: false });
	});

	it("asks first for a new site, then opens it after Allow", async () => {
		const h = await harness({ answer: "allow" });
		expect(await h.run(request)).toMatchObject({ ok: true });
		expect(h.prompts).toHaveLength(1);
		expect(agentTabsOf(h).map((tab) => tab.url)).toEqual([SITE]);
	});

	it("opens nothing after Deny", async () => {
		const h = await harness({ answer: "deny" });
		expect(await h.run(request)).toMatchObject({ ok: false });
		expect(h.prompts).toHaveLength(1);
		expect(h.fake.raw.windows.create).not.toHaveBeenCalled();
		expect(h.fake.raw.tabs.create).not.toHaveBeenCalled();
		expect(h.fake.record(SESSION)).toBeUndefined();
	});

	it("opens a later tab in the same window and group", async () => {
		const h = await harness({ allowed: true });
		await h.run(request);
		expect(await h.run({ verb: "new", url: "https://other.example.test/" })).toMatchObject({ ok: true });
		const tabs = agentTabsOf(h);
		expect(tabs).toHaveLength(2);
		expect(new Set(tabs.map((tab) => tab.windowId))).toEqual(new Set([USER_WINDOW]));
		expect(new Set(tabs.map((tab) => tab.groupId)).size).toBe(1);
		expect(h.fake.raw.windows.create).not.toHaveBeenCalled();
	});

	it("refuses the Proton Mail tab and opens nothing", async () => {
		const h = await harness({ allowed: true });
		expect(await h.run({ verb, url: "https://mail.proton.me/u/0/inbox" } as PwExtRequest)).toMatchObject({ ok: false });
		expect(h.fake.raw.windows.create).not.toHaveBeenCalled();
		expect(h.fake.raw.tabs.create).not.toHaveBeenCalled();
	});
});
