import { describe, expect, it, mock } from "bun:test";
import { PW_EXT_NO_TAB_ERROR } from "@dg/common";
import { VERBS, type NavigationVerb } from "@dg/common/pw-ext-verbs/navigation";
import { PW_EXT_BLOCKED_ERROR, PW_EXT_MAILBOX_ERROR, PW_EXT_PRIVATE_ERROR } from "@/lib/background/tab-guards";
import { createNavigationHandler, type NavigationBrowserApi } from "@/lib/background/pw-verbs/navigation";
import { gated } from "./utils/gated";

const SESSION = "session-1";
const OWNED = 7;
const FOREIGN = 20;
const WEB = "https://app.example.test/home";

type Tab = { url?: string; incognito?: boolean };

function harness({ tabs = { [OWNED]: { url: WEB } } as Record<number, Tab>, selected = OWNED as number | null, allowed = async () => true, hides = async (_input: { url: string }) => false } = {}) {
	const calls: string[] = [];
	const api: NavigationBrowserApi = {
		tabs: {
			get: async (id) => tabs[id] ?? {},
			goBack: mock(async (id: number) => void calls.push(`go-back:${id}`)),
			goForward: mock(async (id: number) => void calls.push(`go-forward:${id}`)),
			reload: mock(async (id: number) => void calls.push(`reload:${id}`)),
		},
	};
	const agentTabs = {
		owns: async ({ tabId }: { sessionId: string; tabId: number }) => tabId === OWNED,
		selected: async () => (selected === null ? undefined : ({ tabId: selected } as never)),
	};
	return { calls, run: gated(createNavigationHandler({ browserApi: api, agentTabs, control: { allowed } }), (url) => hides({ url })), api };
}

describe("navigation handler", () => {
	it.each(VERBS)("runs %s on the selected tab", async (verb) => {
		const h = harness();
		const result = await h.run({ verb }, { sessionId: SESSION });
		expect(result.ok).toBe(true);
		expect(h.calls).toEqual([`${verb}:${OWNED}`]);
	});

	it.each(VERBS)("refuses %s on a tab outside the agent tab group", async (verb) => {
		const h = harness({ tabs: { [FOREIGN]: { url: WEB } } });
		const result = await h.run({ verb, tabId: FOREIGN }, { sessionId: SESSION });
		expect(result).toEqual({
			ok: false,
			error: `pw --ext: tab ${FOREIGN} is not in this agent's tab group; run pw --ext tabs to list them.`,
		});
		expect(h.calls).toEqual([]);
	});

	it("names the verb and the tab in the result", async () => {
		const h = harness();
		const result = await h.run({ verb: "go-back", tabId: OWNED }, { sessionId: SESSION });
		expect(result).toEqual({ ok: true, data: { text: `### Result\nWent back tab ${OWNED}` } });
	});

	it("refuses when the agent has no selected tab", async () => {
		const h = harness({ selected: null });
		expect(await h.run({ verb: "reload" }, { sessionId: SESSION })).toEqual({ ok: false, error: PW_EXT_NO_TAB_ERROR });
		expect(h.calls).toEqual([]);
	});

	it.each<[string, Tab, string]>([
		["a private window", { url: WEB, incognito: true }, PW_EXT_PRIVATE_ERROR],
		["a browser page", { url: "chrome://settings" }, PW_EXT_BLOCKED_ERROR],
		["a tab with no url", {}, PW_EXT_BLOCKED_ERROR],
		["the mailbox", { url: "https://mail.proton.me/u/0/inbox" }, PW_EXT_MAILBOX_ERROR],
	])("refuses %s", async (_name, tab, error) => {
		const verb: NavigationVerb = "reload";
		const h = harness({ tabs: { [OWNED]: tab } });
		expect(await h.run({ verb }, { sessionId: SESSION })).toEqual({ ok: false, error });
		expect(h.calls).toEqual([]);
	});

	it("reports a browser failure such as an empty history", async () => {
		const api: NavigationBrowserApi = {
			tabs: {
				get: async () => ({ url: WEB }),
				goBack: async () => {
					throw new Error("Cannot find a previous page in history.");
				},
				goForward: async () => undefined,
				reload: async () => undefined,
			},
		};
		const run = gated(createNavigationHandler({
			control: { allowed: async () => true },
			browserApi: api,
			agentTabs: { owns: async () => true, selected: async () => undefined },
		}));
		expect(await run({ verb: "go-back", tabId: OWNED }, { sessionId: SESSION })).toEqual({
			ok: false,
			error: `pw --ext go-back failed on tab ${OWNED}: Cannot find a previous page in history.`,
		});
	});
});

describe("navigation on a site this session was not allowed", () => {
	it.each(VERBS)("does not run %s", async (verb) => {
		const { calls, run } = harness({ allowed: async () => false });

		const result = await run({ verb }, { sessionId: SESSION });

		expect(result).toEqual({ ok: false, error: "pw --ext: example.test is not on this session's allowed sites; nothing ran." });
		expect(calls).toEqual([]);
	});
});

describe("navigation error on a PHI page", () => {
	const FIXED = "pw --ext failed in the browser (details hidden: PHI site).";

	it.each([
		["hidden", async () => true],
		["unknown", async () => {
			throw new Error("storage is unavailable");
		}],
	])("answers with the fixed text when the tab is %s", async (_name, hides) => {
		const { run, api } = harness({ hides });
		api.tabs.reload = async () => {
			throw new Error('Cannot access url "https://app.example.test/records/12345?name=alpha"');
		};

		expect(await run({ verb: "reload" }, { sessionId: SESSION })).toEqual({ ok: false, error: FIXED });
	});

	it.each([
		["moved to a PHI page", async () => ({ url: "https://phi.example.test/records/12345" })],
		["cannot be read any more", async () => Promise.reject(new Error("No tab"))],
	])("answers with the fixed text when the tab %s meanwhile", async (_name, live) => {
		const { run, api } = harness({ hides: async ({ url }) => url.startsWith("https://phi.") });
		api.tabs.goBack = async () => {
			api.tabs.get = live;
			throw new Error('Cannot access url "https://phi.example.test/records/12345"');
		};

		expect(await run({ verb: "go-back" }, { sessionId: SESSION })).toEqual({ ok: false, error: FIXED });
	});
});
