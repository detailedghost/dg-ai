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
const DIRECTIVE = "#:~:text=Alpha";
const PATH = "/records/12345?name=alpha#top";

type Injected = { func: string; args: unknown[]; tabId?: number };

function harness({
	flagged = [] as string[],
	failCheck = false,
	url = `${PHI}${PATH}`,
	title = TITLE,
	running = [] as string[],
	script,
	frames,
}: {
	flagged?: string[];
	failCheck?: boolean;
	url?: string;
	title?: string;
	running?: string[];
	script?: (call: Injected) => unknown;
	frames?: { frameId: number; parentFrameId: number; url?: string }[];
} = {}) {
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
	if (frames) fake.state.frames = frames;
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

describe("a text fragment directive in an address the agent gives", () => {
	it("is cut from open before the tab is navigated", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, PHI);

		const result = await h.run({ verb: "open", url: `${PHI}/records/1${DIRECTIVE}` }, [PHI]);

		expect(result.ok).toBe(true);
		expect(h.fake.raw.tabs.update.mock.calls.map((call) => (call[1] as { url?: string }).url).filter(Boolean)).toEqual([`${PHI}/records/1`]);
		expect(textOf(result)).not.toContain(":~:");
	});

	it("is cut from new before the tab is created", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, PHI);

		const result = await h.run({ verb: "new", url: `${PHI}/records/1${DIRECTIVE}` }, [PHI]);

		expect(result.ok).toBe(true);
		const created = h.fake.raw.tabs.create.mock.calls.map((call) => (call[0] as { url?: string }).url);
		expect(created).toEqual([`${PHI}/records/1`]);
		expect(textOf(result)).not.toContain(":~:");
	});

	it.each(["\t", "\n", "\r"])("is cut from open when %j hides it", async (gap) => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, PHI);

		const result = await h.run({ verb: "open", url: `${PHI}/records/1#:~${gap}:text=Alpha` }, [PHI]);

		expect(result.ok).toBe(true);
		const opened = h.fake.raw.tabs.update.mock.calls.map((call) => (call[1] as { url?: string }).url).filter(Boolean);
		expect(opened).toEqual([`${PHI}/records/1`]);
		expect(textOf(result)).not.toContain(":~");
	});

	it.each(["\t", "\n", "\r"])("is cut from new when %j hides it", async (gap) => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, PHI);

		const result = await h.run({ verb: "new", url: `${PHI}/records/1#:~${gap}:text=Alpha` }, [PHI]);

		expect(result.ok).toBe(true);
		expect(h.fake.raw.tabs.create.mock.calls.map((call) => (call[0] as { url?: string }).url)).toEqual([`${PHI}/records/1`]);
	});

	it("is cut from an address on a site that is not listed too", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page" });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "open", url: `${SITE}/page#:~:text=hello` });

		expect(h.fake.raw.tabs.update.mock.calls.map((call) => (call[1] as { url?: string }).url).filter(Boolean)).toEqual([`${SITE}/page`]);
	});
});

describe("a page of a PHI site that has no web address of its own", () => {
	it.each([
		["a blob page", `blob:${PHI}/6d2f1c7e-0000-4000-8000-000000000000`],
		["a filesystem page", `filesystem:${PHI}/temporary/report.pdf`],
		["a view-source page", `view-source:${PHI}${PATH}`],
	])("lists %s with no title and no address", async (_name, url) => {
		const h = harness({ url, title: TITLE });
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "tabs" }, [PHI]));

		expect(text).toContain(`${TAB}: (browser page)`);
		for (const leaked of ["Alpha", "12345", "6d2f", "report.pdf"]) expect(text).not.toContain(leaked);
	});

	it("lists a blank page that a PHI page opened with no title and no address", async () => {
		const h = harness({ url: "about:blank", title: TITLE });
		await h.control.allow(SESSION, SITE);
		const other = h.fake.tabs.get(OTHER);
		if (other) Object.assign(other, { url: `${PHI}${PATH}` });
		const blank = h.fake.tabs.get(TAB);
		if (blank) Object.assign(blank, { openerTabId: OTHER });

		const text = textOf(await h.run({ verb: "tabs" }, [PHI]));

		expect(text).toContain(`${TAB}: (browser page)`);
		expect(text).not.toContain("Alpha");
	});
});

describe("screenshot with a frame that has no web address of its own", () => {
	const frames = (nested: string) => [
		{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` },
		{ frameId: 4, parentFrameId: 0, url: nested },
	];

	it.each([
		["blob", `blob:${PHI}/6d2f1c7e-0000-4000-8000-000000000000`],
		["filesystem", `filesystem:${PHI}/temporary/report.pdf`],
	])("is refused for a %s frame of a site in phi_sites, and nothing is captured", async (_name, nested) => {
		const h = harness({ url: `${SITE}/home`, title: "Home page", frames: frames(nested) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(textOf(result)).toContain("phi_sites");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused for a blob frame of a site the person flagged for the session", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page", flagged: [PHI], frames: frames(`blob:${PHI}/6d2f`) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" });

		expect(textOf(result)).toContain("flagged as PHI");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is not refused for a blob frame of another site", async () => {
		const h = harness({ url: `${SITE}/home`, title: "Home page", frames: frames(`blob:${SITE}/6d2f`) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(textOf(result)).not.toContain("phi_sites");
	});
});
