import { describe, expect, it } from "bun:test";
import { PHI_CREDENTIAL_REFUSED, PHI_PICK_REFUSED, PHI_SELECTOR_REFUSED, PHI_TARGET_REFUSED } from "@dg/common";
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

type Injected = { func: string; args: unknown[] };

function harness({
	flagged = [] as string[],
	flagOnAsk = false,
	failCheck = false,
	removed = 0,
	url = `${PHI}/records/12345`,
}: { flagged?: string[]; flagOnAsk?: boolean; failCheck?: boolean; removed?: number; url?: string } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url, title: "Chart", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	const injected: Injected[] = [];
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; args: unknown[] };
		injected.push({ func: raw.func.name, args: raw.args });
		if (raw.func.name === "writeStorage") return { ok: true, removed };
		return raw.func.name === "pwExtPageAction" || raw.func.name === "pwExtInputAction" || raw.func.name === "pwExtPointerAction" ? { detail: "ran" } : undefined;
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
			requestSiteAllow: async () => {
				if (flagOnAsk) flagged.push(PHI);
				return { answer: "allow" };
			},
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
	return { control, run, injected, flagged };
}

type Result = Awaited<ReturnType<ReturnType<typeof harness>["run"]>>;
const textOf = (result: Result) => (result.ok ? result.data.text : result.error);
const pageCalls = (injected: Injected[]) => injected.filter((call) => /^pwExt(Page|Input|Pointer)Action$/.test(call.func));
const UPLOAD = { assetId: "7f1c1c64-8f43-4a35-8f6e-6a5c2f0c1d11", fileName: "a.txt", fileType: "text/plain", fileSize: 3, filePath: "/tmp/a.txt" };

const SELECTORS_ONLY = ["hover", "dblclick", "drag", "check", "uncheck"];
const refusalOf = ({ verb }: Record<string, unknown>) => (SELECTORS_ONLY.includes(String(verb)) ? PHI_SELECTOR_REFUSED : PHI_TARGET_REFUSED);

const LOOKUPS: [string, Record<string, unknown>][] = [
	["click", { verb: "click", target: "getByText('Alice')" }],
	["click by label", { verb: "click", target: "getByLabel('Name')" }],
	["click by role and name", { verb: "click", target: "getByRole('button', { name: 'Alice' })" }],
	["click by value", { verb: "click", target: "input[value^='A12']" }],
	["click by checked state", { verb: "click", target: "input:checked" }],
	["click by has", { verb: "click", target: "li:has(b)" }],
	["fill", { verb: "fill", target: "getByPlaceholder('MRN')", value: "x" }],
	["upload", { verb: "upload", target: "getByTitle('Alice')", ...UPLOAD }],
	["hover", { verb: "hover", target: "#mrn[value^='A12']" }],
	["dblclick", { verb: "dblclick", target: "[aria-label='Alice']" }],
	["drag from", { verb: "drag", target: "getByText('Alice')", to: "#drop" }],
	["drag to", { verb: "drag", target: "#row", to: "getByText('Alice')" }],
	["check", { verb: "check", target: "#hiv[value='yes']" }],
	["uncheck", { verb: "uncheck", target: "a[href*='alice']" }],
	["count", { verb: "count", target: "getByText('Alice')" }],
];

describe("a lookup by text or value on a PHI site", () => {
	it.each(LOOKUPS)("%s is refused for a site in phi_sites, with no page script", async (_name, request) => {
		const h = harness();
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, PHI);

		const result = await h.run(request, [PHI]);

		expect(result.ok).toBe(false);
		expect(pageCalls(h.injected)).toEqual([]);
		if (request.verb !== "count") expect(textOf(result)).toBe(refusalOf(request));
	});

	it.each(LOOKUPS.filter(([, request]) => request.verb !== "count"))("%s is refused for a site the person flagged", async (_name, request) => {
		const h = harness({ flagged: [PHI] });
		await h.control.allow(SESSION, PHI);

		const result = await h.run(request);

		expect(textOf(result)).toBe(refusalOf(request));
		expect(pageCalls(h.injected)).toEqual([]);
	});

	it("is refused when the PHI decision cannot be made", async () => {
		const h = harness({ failCheck: true });
		await h.control.allow(SESSION, PHI);

		expect(textOf(await h.run({ verb: "click", target: "getByText('Alice')" }))).toBe(PHI_TARGET_REFUSED);
		expect(pageCalls(h.injected)).toEqual([]);
	});

	it("is refused when the site question itself sets the PHI flag", async () => {
		const h = harness({ flagOnAsk: true, url: `${PHI}/records/1` });

		expect(textOf(await h.run({ verb: "click", target: "getByText('Alice')" }))).toBe(PHI_TARGET_REFUSED);
		expect(textOf(await h.run({ verb: "hover", target: "[title='Alice']" }))).toBe(PHI_SELECTOR_REFUSED);
		expect(pageCalls(h.injected)).toEqual([]);
	});

	it("gives the same refusal for a text that is on the page and one that is not", async () => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		const here = textOf(await h.run({ verb: "click", target: "getByText('Chart')" }, [PHI]));
		const gone = textOf(await h.run({ verb: "click", target: "getByText('zzzz')" }, [PHI]));

		expect(here).toBe(gone);
	});

	it("refuses pick, which looks an option up by its text", async () => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		expect(textOf(await h.run({ verb: "pick", target: "#s", value: "Alice" }, [PHI]))).toBe(PHI_PICK_REFUSED);
		expect(textOf(await h.run({ verb: "pick", target: "#s", value: "Alice", trusted: true }, [PHI]))).toBe(PHI_PICK_REFUSED);
		expect(pageCalls(h.injected)).toEqual([]);
	});

	it.each([
		["click", { verb: "click", target: "getByText('Alice')", trusted: true }],
		["hover", { verb: "hover", target: "getByText('Alice')", trusted: true }],
		["click at a point", { verb: "click", at: [10, 10], trusted: true }],
	])("refuses trusted %s with no page script and no debugger", async (_name, request) => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		const result = await h.run(request, [PHI]);

		expect(result.ok).toBe(false);
		expect(h.injected.map((call) => call.func).filter((func) => func !== "pwExtShim")).toEqual([]);
	});
});

describe("a target that cannot reveal page text on a PHI site", () => {
	it.each([
		["click", { verb: "click", target: "#go" }, "pwExtPageAction"],
		["click a ref", { verb: "click", target: "e12" }, "pwExtPageAction"],
		["click by test id", { verb: "click", target: "getByTestId('save')" }, "pwExtPageAction"],
		["fill", { verb: "fill", target: "input[name=mrn]", value: "x" }, "pwExtPageAction"],
		["hover", { verb: "hover", target: "ul li:nth-child(2)" }, "pwExtPointerAction"],
		["drag", { verb: "drag", target: "#a", to: "#b" }, "pwExtPointerAction"],
		["check", { verb: "check", target: "[role=checkbox]" }, "pwExtInputAction"],
	])("%s still runs", async (_name, request, func) => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		const result = await h.run(request, [PHI]);

		expect(result.ok).toBe(true);
		expect(pageCalls(h.injected).map((call) => call.func)).toEqual([func]);
	});
});

describe("a getBy locator for a verb that takes selectors only", () => {
	it.each([
		["hover", { verb: "hover", target: "getByTestId('save')" }],
		["drag", { verb: "drag", target: "#a", to: "getByTestId('save')" }],
		["check", { verb: "check", target: "getByRole('checkbox')" }],
	])("%s refuses it with a text that does not offer it", async (_name, request) => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		const text = textOf(await h.run(request, [PHI]));

		expect(text).toContain("Use a ref or a CSS selector");
		expect(text).not.toContain("getBy");
		expect(pageCalls(h.injected)).toEqual([]);
	});
});

describe("the pointer verbs on a PHI site", () => {
	it("tell the page to hide, so a lost target gets the fixed text", async () => {
		const h = harness();
		await h.control.allow(SESSION, PHI);

		await h.run({ verb: "hover", target: "#a" }, [PHI]);
		await h.run({ verb: "dblclick", target: "#a" }, [PHI]);
		await h.run({ verb: "drag", target: "#a", to: "#b" }, [PHI]);

		expect(pageCalls(h.injected).map((call) => call.args[2])).toEqual(["hidden: PHI site", "hidden: PHI site", "hidden: PHI site"]);
	});

	it("send the same arguments as before for a page that is not PHI", async () => {
		const h = harness({ url: `${SITE}/home` });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "hover", target: "#a" }, [PHI]);

		expect(pageCalls(h.injected).map((call) => call.args.length)).toEqual([2]);
	});
});

describe("storage deletes and clears on a PHI site", () => {
	const STORAGE = [
		["localstorage-delete", { verb: "localstorage-delete", key: "patient-12345" }],
		["sessionstorage-delete", { verb: "sessionstorage-delete", key: "patient-12345" }],
		["localstorage-clear", { verb: "localstorage-clear" }],
		["sessionstorage-clear", { verb: "sessionstorage-clear" }],
	] as const;

	it.each(STORAGE)("%s answers alike whether keys were there or not", async (_name, request) => {
		const there = harness({ removed: 5 });
		const none = harness({ removed: 0 });
		await there.control.allow(SESSION, "https://phi.test");
		await none.control.allow(SESSION, "https://phi.test");

		const first = textOf(await there.run(request, [PHI]));
		const second = textOf(await none.run(request, [PHI]));

		expect(first).toBe(second);
		expect(first).not.toMatch(/Found no|Cleared \d/);
	});

	it.each(STORAGE)("%s answers alike for a site the person flagged", async (_name, request) => {
		const there = harness({ removed: 5, flagged: [PHI] });
		const none = harness({ removed: 0, flagged: [PHI] });
		await there.control.allow(SESSION, "https://phi.test");
		await none.control.allow(SESSION, "https://phi.test");

		expect(textOf(await there.run(request))).toBe(textOf(await none.run(request)));
	});

	it("still reports what a delete and a clear removed on a page that is not PHI", async () => {
		const some = harness({ removed: 1, url: `${SITE}/home` });
		const none = harness({ removed: 0, url: `${SITE}/home` });
		await some.control.allow(SESSION, SITE);
		await none.control.allow(SESSION, SITE);

		expect(textOf(await some.run({ verb: "localstorage-delete", key: "k" }, [PHI]))).toContain('Deleted localStorage "k"');
		expect(textOf(await none.run({ verb: "localstorage-delete", key: "k" }, [PHI]))).toContain('Found no localStorage "k"');
		expect(textOf(await some.run({ verb: "localstorage-clear" }, [PHI]))).toContain("Cleared 1 key from localStorage");
	});
});

describe("credential save from page storage on a PHI site", () => {
	it.each(["local", "session"])("refuses the %s storage source with one text, and asks nothing", async (source) => {
		const h = harness();
		await h.control.allow(SESSION, "https://phi.test");

		const there = textOf(await h.run({ verb: "credential", name: "tok", source, key: "auth", path: "user.id" }, [PHI]));
		const gone = textOf(await h.run({ verb: "credential", name: "tok", source, key: "missing" }, [PHI]));

		expect(there).toBe(PHI_CREDENTIAL_REFUSED);
		expect(gone).toBe(PHI_CREDENTIAL_REFUSED);
		expect(h.injected.map((call) => call.func).filter((func) => func !== "pwExtShim")).toEqual([]);
	});

	it("refuses it for a site the person flagged", async () => {
		const h = harness({ flagged: [PHI] });
		await h.control.allow(SESSION, "https://phi.test");

		expect(textOf(await h.run({ verb: "credential", name: "tok", source: "local", key: "auth" }))).toBe(PHI_CREDENTIAL_REFUSED);
	});
});

describe("a lookup on a page that is not PHI", () => {
	it.each(LOOKUPS.filter(([, request]) => request.verb !== "count" && request.verb !== "upload"))("%s runs as before", async (_name, request) => {
		const h = harness({ url: `${SITE}/home` });
		await h.control.allow(SESSION, SITE);

		const result = await h.run(request, [PHI]);

		expect(result.ok).toBe(true);
		expect(pageCalls(h.injected).length).toBe(1);
	});

	it("runs pick as before", async () => {
		const h = harness({ url: `${SITE}/home` });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "pick", target: "#s", value: "Alice" }, [PHI]);

		expect(pageCalls(h.injected).length).toBe(1);
	});
});
