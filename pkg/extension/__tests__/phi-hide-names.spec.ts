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
const TAB = 7;
const OTHER = 8;
const HIDDEN = "hidden: PHI site";
const TITLE = "Chart of Test Patient Alpha";
const PATH = "/records/12345?name=alpha#top";

type Injected = { func: string; args: unknown[]; tabId?: number };

function harness({
	flagged = [] as string[],
	failCheck = false,
	url = `${PHI}${PATH}`,
	title = TITLE,
	running = [] as string[],
	script,
}: { flagged?: string[]; failCheck?: boolean; url?: string; title?: string; running?: string[]; script?: (call: Injected) => unknown } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [
			tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url, title, active: true }),
			tabOf({ id: OTHER, windowId: WINDOW, groupId: GROUP, url: `${SITE}/home`, title: "Home page" }),
		],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	const injected: Injected[] = [];
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; args: unknown[]; target?: { tabId?: number } };
		const call = { func: raw.func.name, args: raw.args, tabId: raw.target?.tabId };
		injected.push(call);
		return script?.(call);
	};
	const lock = createLock();
	const raw = fake.raw as unknown as { tabs: Record<string, unknown> };
	for (const name of ["goBack", "goForward", "reload"]) raw.tabs[name] = async () => undefined;
	const control = createSessionControl({ storage: fake.api.storage });
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => running,
		lock,
		control,
		siteAllow: {
			requestSiteAllow: async () => ({ answer: "allow" }),
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, address) => {
				if (failCheck) throw new Error("storage is unavailable");
				if (flagged.some((site) => address.startsWith(site))) throw new PhiCaptureRefusedError(new URL(address).origin);
			},
		},
	});
	const run = (request: Record<string, unknown>, phiSites: string[] = []) =>
		handler({
			request: phiSites.length ? { ...request, phiSites } : request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude", fetchAsset: async () => new Blob(["abc"]), deleteAsset: async () => undefined },
		} as never);
	return { fake, control, run, injected, flagged };
}

type Result = Awaited<ReturnType<ReturnType<typeof harness>["run"]>>;
const textOf = (result: Result) => (result.ok ? result.data.text : result.error);
const pageCalls = (injected: Injected[]) => injected.filter((call) => call.func === "pwExtPageAction");

describe("tabs on a PHI site", () => {
	it("lists the tab number and the host only for a site in phi_sites", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "tabs" }, [PHI]));

		expect(text).toBe(`### Tabs\n- [selected] ${TAB}: (${HIDDEN}) — https://chart.phi.test\n- ${OTHER}: Home page — ${SITE}/home`);
	});

	it("hides the title and address of a site the person flagged as PHI for the session", async () => {
		const h = harness({ flagged: [PHI] });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "tabs" }));

		expect(text).toContain(`${TAB}: (${HIDDEN}) — https://chart.phi.test`);
		expect(text).not.toContain("Alpha");
		expect(text).not.toContain("12345");
	});

	it("hides a tab that was flagged after it opened", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);
		expect(textOf(await h.run({ verb: "tabs" }))).toContain(TITLE);

		h.flagged.push(PHI);

		const text = textOf(await h.run({ verb: "tabs" }));
		expect(text).not.toContain("Alpha");
		expect(text).toContain(`${TAB}: (${HIDDEN}) — https://chart.phi.test`);
	});

	it("hides a tab that redirected onto a PHI site", async () => {
		const h = harness({ url: `${SITE}/start`, title: "Start" });
		await h.control.allow(SESSION, SITE);
		expect(textOf(await h.run({ verb: "tabs" }, [PHI]))).toContain("Start");
		const tab = h.fake.tabs.get(TAB);
		if (tab) Object.assign(tab, { url: `${PHI}${PATH}`, title: TITLE });

		const text = textOf(await h.run({ verb: "tabs" }, [PHI]));

		expect(text).not.toContain("Alpha");
		expect(text).not.toContain("12345");
		expect(text).toContain(`${TAB}: (${HIDDEN}) — https://chart.phi.test`);
	});

	it("hides a tab when the PHI decision cannot be made", async () => {
		const h = harness({ failCheck: true });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "tabs" }));

		expect(text).not.toContain("Alpha");
		expect(text).toContain(`${TAB}: (${HIDDEN}) — https://chart.phi.test`);
	});

	it("lists a tab that is not PHI exactly as before", async () => {
		const h = harness({ url: `${SITE}/home?x=1`, title: "Home page" });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "tabs" }, [PHI]));

		expect(text).toBe(`### Tabs\n- [selected] ${TAB}: Home page — ${SITE}/home?x=1\n- ${OTHER}: Home page — ${SITE}/home`);
	});
});

describe("current on a PHI site", () => {
	it("reports the host and the fixed text instead of the address and the title", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "current" }, [PHI]));

		expect(text).toBe(`### Page\n- Page URL: https://chart.phi.test\n- Page Title: (${HIDDEN})`);
	});

	it("hides it for a site the person flagged as PHI", async () => {
		const h = harness({ flagged: [PHI] });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "current" }))).not.toContain("Alpha");
	});

	it("reports the address and the title as before on a site that is not PHI", async () => {
		const h = harness({ url: `${SITE}/home?x=1`, title: "Home page" });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "current" }, [PHI]))).toBe(`### Page\n- Page URL: ${SITE}/home?x=1\n- Page Title: Home page`);
	});
});

describe("actions on a PHI site", () => {
	const detail = (call: Injected) =>
		call.func === "pwExtPageAction" ? { detail: `clicked button (name ${HIDDEN})` } : undefined;

	it.each([
		["click", { verb: "click", target: "#go" }],
		["fill", { verb: "fill", target: "#q", value: "abc" }],
		["press", { verb: "press", key: "Tab" }],
	])("%s tells the page to hide names and closes with the host only", async (_name, request) => {
		const h = harness({ script: detail });
		await h.control.allow(SESSION, SITE);

		const result = await h.run(request, [PHI]);

		expect(textOf(result)).toBe(`### Result\nclicked button (name ${HIDDEN})\n### Page\n- Page URL: https://chart.phi.test\n- Page Title: (${HIDDEN})`);
		expect(pageCalls(h.injected).map((call) => call.args[5])).toEqual([HIDDEN]);
	});

	it("tells the page to hide names for a site the person flagged as PHI", async () => {
		const h = harness({ flagged: [PHI], script: detail });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "click", target: "#go" });

		expect(pageCalls(h.injected).map((call) => call.args[5])).toEqual([HIDDEN]);
	});

	it("tells the page to hide names when the PHI decision cannot be made", async () => {
		const h = harness({ failCheck: true, script: detail });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "click", target: "#go" });

		expect(pageCalls(h.injected).map((call) => call.args[5])).toEqual([HIDDEN]);
		expect(textOf(result)).not.toContain("Alpha");
	});

	it("tells the page to hide names and closes an upload with the host only", async () => {
		const h = harness({ script: (call) => (call.func === "pwExtPageAction" ? { detail: `uploaded a.txt to textbox (name ${HIDDEN})` } : undefined) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "upload", target: "#f", assetId: "7f1c1c64-8f43-4a35-8f6e-6a5c2f0c1d11", fileName: "a.txt", fileType: "text/plain", fileSize: 3, filePath: "/tmp/a.txt" }, [PHI]);

		expect(textOf(result)).toBe(`### Result\nuploaded a.txt to textbox (name ${HIDDEN})\n### Page\n- Page URL: https://chart.phi.test\n- Page Title: (${HIDDEN})`);
		expect(pageCalls(h.injected).map((call) => call.args[5])).toEqual([HIDDEN]);
	});

	it("leaves the page call and the reply of a site that is not PHI exactly as before", async () => {
		const h = harness({ url: `${SITE}/home?x=1`, title: "Home page", script: (call) => (call.func === "pwExtPageAction" ? { detail: 'clicked button "Go"' } : undefined) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "click", target: "#go" }, [PHI]);

		expect(textOf(result)).toBe(`### Result\nclicked button "Go"\n### Page\n- Page URL: ${SITE}/home?x=1\n- Page Title: Home page`);
		expect(pageCalls(h.injected).map((call) => call.args.length)).toEqual([5]);
	});
});

describe("a browser error on a PHI site", () => {
	const REFUSED = `Cannot access contents of url "${PHI}${PATH}". Extension manifest must request permission to access this host.`;
	const throws = (call: Injected) => {
		if (call.func === "pwExtPageAction" || call.func === "pwExtInputAction") throw new Error(REFUSED);
		return undefined;
	};
	const FIXED = `pw --ext failed in the browser (details ${HIDDEN}).`;

	it.each([
		["click", { verb: "click", target: "#go" }],
		["check", { verb: "check", target: "#hiv" }],
	])("%s answers with a fixed text for a site in phi_sites", async (_name, request) => {
		const h = harness({ script: throws });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run(request, [PHI]))).toBe(FIXED);
	});

	it("answers with the fixed text for a site the person flagged as PHI", async () => {
		const h = harness({ flagged: [PHI], script: throws });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toBe(FIXED);
	});

	it("answers with the fixed text when the PHI decision cannot be made", async () => {
		const h = harness({ failCheck: true, script: throws });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toBe(FIXED);
	});

	it("answers with the fixed text when the browser gives no address after the failure", async () => {
		const h = harness({
			url: `${SITE}/home`,
			title: "Home page",
			script: () => {
				const tab = h.fake.tabs.get(TAB);
				if (tab) Object.assign(tab, { url: undefined });
				throw new Error(REFUSED);
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toBe(FIXED);
	});

	it("keeps the browser's text for a page that is not PHI", async () => {
		const h = harness({ url: `${SITE}/home?x=1`, title: "Home page", script: throws });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }, [PHI]))).toBe(`pw --ext failed in the browser: ${REFUSED}`);
	});

	it.each([
		["new", "create", PHI, FIXED],
		["open", "update", PHI, FIXED],
		["new", "create", "https://plain.test", `pw --ext failed in the browser: ${REFUSED}`],
		["open", "update", "https://plain.test", `pw --ext failed in the browser: ${REFUSED}`],
	] as const)("%s decides by the site it was to open when tabs.%s fails for %s", async (verb, call, site, expected) => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		h.fake.api.tabs[call] = async () => {
			throw new Error(REFUSED);
		};

		expect(textOf(await h.run({ verb, url: `${site}/records` }, [PHI]))).toBe(expected);
	});
});

describe("dialog on a PHI site", () => {
	const dialogs = (call: Injected) =>
		call.func === "pwExtDialogs"
			? {
					dialogs: [{ type: "prompt", message: "Discharge Test Patient Alpha?", defaultValue: "Alpha", answer: "dismiss", by: "default", seen: false, at: 1 }],
				}
			: undefined;

	it("hides the message and the default value of the last dialog", async () => {
		const h = harness({ script: dialogs });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "dialog" }, [PHI]));

		expect(text).toContain(`prompt (message ${HIDDEN}), dismissed by default`);
		expect(text).not.toContain("Alpha");
	});

	it("shows the message of a dialog on a site that is not PHI as before", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page", script: dialogs });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "dialog" }, [PHI]));

		expect(text).toContain('prompt "Discharge Test Patient Alpha?" (default "Alpha"), dismissed by default');
	});
});

describe("routes that carry no page text", () => {
	it("opens a tab and answers with the address the agent gave, not the page it ended on", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "new", url: `${SITE}/start` }, [PHI]);

		expect(textOf(result)).toMatch(/^### Result\nOpened https:\/\/example\.test\/start in tab \d+$/);
	});

	it.each([
		[{ verb: "go-back" }, `### Result\nWent back tab ${TAB}`],
		[{ verb: "reload" }, `### Result\nReloaded tab ${TAB}`],
		[{ verb: "tab-select", tabId: TAB }, `### Result\nSelected tab ${TAB}`],
	])("answers %j with the tab number only", async (request, expected) => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run(request, [PHI]))).toBe(expected);
	});

	it("keeps the Web MCP tool list free of a PHI tab", async () => {
		const h = harness({
			running: [`${PHI}/*`, `${SITE}/*`],
			script: (call) => (call.func === "pwExtWebMcp" ? { api: "modelContext", tools: [{ name: call.tabId === TAB ? "dg_outlook_list" : "dg_outlook_move", description: "d" }] } : undefined),
		});
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "webmcp-tools" }, [PHI]));

		expect(text).toContain("dg_outlook_move");
		expect(text).not.toContain("dg_outlook_list");
	});
});
