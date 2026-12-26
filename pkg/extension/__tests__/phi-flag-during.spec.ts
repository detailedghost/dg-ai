import { describe, expect, it } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { PhiCaptureRefusedError } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const FLAGGED = "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.";

type Call = { func: string; args: unknown[] };

function harness({ flagged = [] as string[], onScript }: { flagged?: string[]; onScript?: (call: Call) => unknown } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: `${SITE}/home`, title: "Home page", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; args: unknown[] };
		return onScript?.({ func: raw.func.name, args: raw.args });
	};
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		siteAllow: {
			requestSiteAllow: async () => ({ answer: "allow" }),
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, url) => {
				if (flagged.some((site) => url.startsWith(site))) throw new PhiCaptureRefusedError(new URL(url).origin);
			},
		},
	});
	const run = (request: Record<string, unknown>) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { flagged, control, run };
}

const textOf = (result: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => (result.ok ? result.data.text : result.error);

describe("a PHI flag that arrives while a request runs", () => {
	it("drops the reply of a click that was shown names", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func !== "pwExtPageAction") return undefined;
				h.flagged.push(SITE);
				return { detail: 'clicked button "Discharge Test Patient Alpha"' };
			},
		});
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "click", target: "#go" });

		expect(textOf(result)).toBe(FLAGGED);
		expect(result.ok).toBe(false);
	});

	it("drops the reply of an input verb that was shown names", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func !== "pwExtInputAction") return undefined;
				h.flagged.push(SITE);
				return { detail: 'checked checkbox "Test Patient Alpha"' };
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "check", target: "#hiv" }))).toBe(FLAGGED);
	});

	it("drops a snapshot that was read before the flag arrived", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func !== "pwExtPageAction") return undefined;
				h.flagged.push(SITE);
				return { tree: '- button "Discharge Test Patient Alpha"', text: "Test Patient Alpha" };
			},
		});
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toBe(FLAGGED);
	});

	it("drops an eval result that was read before the flag arrived", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func !== "evaluate") return undefined;
				h.flagged.push(SITE);
				return { ok: true, text: '"Test Patient Alpha"' };
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "eval", expression: "document.title" }))).toBe(FLAGGED);
	});

	it("keeps the reply of a request when no flag arrives", async () => {
		const h = harness({ onScript: (call) => (call.func === "pwExtPageAction" ? { detail: 'clicked button "Go"' } : undefined) });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toContain('clicked button "Go"');
	});

	it("keeps the reply of a request that was already hidden when it began", async () => {
		const h = harness({
			flagged: [SITE],
			onScript: (call) => (call.func === "pwExtPageAction" ? { detail: "clicked button (name hidden: PHI site)" } : undefined),
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toContain("clicked button (name hidden: PHI site)");
	});
});
