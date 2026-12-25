import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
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

function harness({ onSelected, flagged = [] as string[], failFrom }: { onSelected?: (call: number) => void; flagged?: string[]; failFrom?: number } = {}) {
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
			assertCaptureAllowed: async (_session, url) => {
				checks += 1;
				if (failFrom !== undefined && checks >= failFrom) throw new Error("storage is unavailable");
				if (flagged.some((site) => url.startsWith(site))) throw new PhiCaptureRefusedError(new URL(url).origin);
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
	return { fake, control, run, ran, select };
}

const errorOf = (result: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => (result.ok ? "" : result.error);
const evaluated = <T extends { func: string }>(ran: T[]) => ran.filter((call) => call.func === "evaluate");

describe("eval checks the tab it runs in", () => {
	it("refuses when another request selects a PHI tab after the check on the old tab", async () => {
		const h = harness({ onSelected: (call) => void (call === 2 && h.select(PHI_TAB)) });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "eval", expression: "document.body.innerText" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("refuses a session-flagged site the same way", async () => {
		const h = harness({ flagged: [PHI], onSelected: (call) => void (call === 2 && h.select(PHI_TAB)) });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		expect(errorOf(await h.run({ verb: "eval", expression: "1" }))).toContain("flagged as PHI");
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("refuses when the tab moves onto a PHI page between the check and the lookup", async () => {
		const h = harness({
			onSelected: (call) => {
				const tab = h.fake.tabs.get(OPEN_TAB);
				if (call === 2 && tab) tab.url = `${PHI}/records/12345`;
			},
		});
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://phi.test");

		const result = await h.run({ verb: "eval", expression: "document.body.innerText" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(evaluated(h.ran)).toEqual([]);
	});

	it("refuses with a fixed text when the PHI check cannot be made at the last moment", async () => {
		const h = harness({ failFrom: 2 });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "eval", expression: "1" }, [PHI]);

		expect(errorOf(result)).toBe("pw --ext: the PHI check could not be made; eval did not run.");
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
