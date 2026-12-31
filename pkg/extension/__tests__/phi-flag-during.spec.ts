import { describe, expect, it, spyOn } from "bun:test";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSharedGrants } from "@/lib/background/grant-store";
import { STILL_LOADING } from "@/lib/background/inject-guard";
import { createSessionControl } from "@/lib/background/session-control";
import { PhiCaptureRefusedError } from "@/lib/background/site-allow-prompt";
import { createWebMcpGrants } from "@/lib/background/webmcp-approval";
import { STOPPED_SCRIPTS_KEY } from "@/lib/background/webmcp-scripts";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://example.test";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const FLAGGED = "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.";
const REVOKED = "The person revoked this site or tool while the request ran, so nothing more ran and the reply was dropped. Retry to ask again.";

type Call = { func: string; args: unknown[] };

function harness({ flagged = [] as string[], onScript, afterCheck, frames, onAsk, onSiteAsk }: { onAsk?: () => void; onSiteAsk?: () => Promise<void>; flagged?: string[]; onScript?: (call: Call) => unknown; afterCheck?: (call: number, url: string) => void; frames?: { frameId: number; parentFrameId: number; url: string; documentId: string }[] } = {}) {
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
	if (frames) fake.state.frames = frames;
	let checks = 0;
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	const webmcpGrants = createWebMcpGrants({ storage: fake.api.storage });
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control,
		webmcpGrants,
		approvals: {
			ask: async () => {
				onAsk?.();
				return { answer: "allow", remember: false };
			},
		},
		siteAllow: {
			requestSiteAllow: async () => {
				await onSiteAsk?.();
				return { answer: "allow" };
			},
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, url) => {
				if (flagged.some((site) => url.startsWith(site))) throw new PhiCaptureRefusedError(new URL(url).origin);
				afterCheck?.(++checks, url);
			},
		},
	});
	const saved: string[] = [];
	const run = (request: Record<string, unknown>, signal = new AbortController().signal) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal,
			progress: () => undefined,
			context: {
				sessionId: SESSION,
				agentIdentity: "claude",
				storeCredential: async ({ name }: { name: string }) => {
					saved.push(name);
					return name;
				},
			},
		} as never);
	return { fake, flagged, control, run, saved, webmcpGrants };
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

	it("refuses a page read when the flag arrives after the first check and before the read", async () => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => void (call === 1 && h.flagged.push(SITE)),
			onScript: (call) => {
				ran.push(call.func);
				return { tree: '- button "Discharge Test Patient Alpha"', text: "Test Patient Alpha" };
			},
		});
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "snapshot" });

		expect(textOf(result)).toBe(FLAGGED);
		expect(ran).not.toContain("pwExtPageAction");
	});

	it.each([2, 3, 4])("sends no request of fetch when the flag arrives after check %d", async (at) => {
		const kinds: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => void (call === at && h.flagged.push(SITE)),
			onScript: ({ func, args }) => (func === "pwExtNetwork" ? void kinds.push((args[0] as { kind: string }).kind) : undefined),
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "fetch", url: "/api/save", method: "POST" }))).toBe(FLAGGED);
		expect(kinds).not.toContain("fetch");
	});

	it("sends no request of fetch when the flag arrives in the last wait before the send", async () => {
		const kinds: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func, args }) => {
				if (func === "pwExtNetwork") kinds.push((args[0] as { kind: string }).kind);
				else if (kinds.includes("seal")) h.flagged.push(SITE);
				return undefined;
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "fetch", url: "/api/save", method: "POST" }))).toBe(FLAGGED);
		expect(kinds).not.toContain("fetch");
	});

	it("clicks nothing by text when the flag arrives between the lookup check and the run", async () => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => void (call === 1 && h.flagged.push(SITE)),
			onScript: (call) => void ran.push(call.func),
		});
		await h.control.allow(SESSION, SITE);

		expect((await h.run({ verb: "click", target: "getByText('Alpha')" })).ok).toBe(false);
		expect(ran).not.toContain("pwExtPageAction");
	});

	it.each([
		["check", { verb: "check", target: "input[value^='A12']" }],
		["hover", { verb: "hover", target: "input[value^='A12']" }],
		["localstorage-delete", { verb: "localstorage-delete", key: "patient-42" }],
	])("runs no page script of %s when the flag arrives before the injection", async (_name, request) => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => void (call === 1 && h.flagged.push(SITE)),
			onScript: (call) => void ran.push(call.func),
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run(request))).toBe(FLAGGED);
		expect(ran).toEqual([]);
	});

	it("drops the key count of a storage write when the flag arrived while it ran", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func !== "writeStorage") return undefined;
				h.flagged.push(SITE);
				return { ok: true, removed: 1 };
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "localstorage-delete", key: "patient-42" }))).toBe(FLAGGED);
	});

	it("keeps the reply of a request when no flag arrives", async () => {
		const h = harness({ onScript: (call) => (call.func === "pwExtPageAction" ? { detail: 'clicked button "Go"' } : undefined) });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toContain('clicked button "Go"');
	});

	it("keeps the reply of a click that moves the tab to a PHI page and names nothing of that page", async () => {
		const h: ReturnType<typeof harness> = harness({
			flagged: ["https://chart.test"],
			onScript: (call) => {
				if (call.func !== "pwExtPageAction") return undefined;
				Object.assign(h.fake.tabs.get(TAB) ?? {}, { url: "https://chart.test/records/12345", title: "Test Patient Alpha" });
				return { detail: 'clicked link "Records"' };
			},
		});
		await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run({ verb: "click", target: "#go" }));

		expect(text).toContain('clicked link "Records"');
		expect(text).not.toMatch(/chart\.test|12345|Alpha/);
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

describe("a PHI flag that arrives for a frame while a request runs in it", () => {
	const CHILD = "https://panel.test";
	const NAMED = "Test Patient Alpha";
	const frames = [
		{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "D0" },
		{ frameId: 5, parentFrameId: 0, url: `${CHILD}/records`, documentId: "D5" },
		{ frameId: 6, parentFrameId: 5, url: "about:blank", documentId: "D6" },
	];

	const framed = async (flagOn: (func: string, kind: string, prefix?: string) => boolean, armed = { check: false }) => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			frames,
			afterCheck: (_call, url) => void (armed.check && url.startsWith(CHILD) && h.flagged.push(CHILD)),
			onScript: ({ func, args }) => {
				ran.push(func);
				const action = (args[0] ?? {}) as { kind?: string; refPrefix?: string };
				if (flagOn(func, action.kind ?? "", action.refPrefix)) h.flagged.push(CHILD);
				if (func === "pwExtInputAction" || func === "pwExtPointerAction") return { detail: `did "${NAMED}"` };
				if (func === "pwExtTrustedProbe") return { error: `"${NAMED}" is covered` };
				if (func !== "pwExtPageAction") return undefined;
				if (action.kind !== "snapshot") return { detail: `did "${NAMED}"` };
				return action.refPrefix ? { tree: `- button "${NAMED}" [ref=f1e1]`, text: NAMED } : { tree: "- iframe [frame=0]", text: "top text" };
			},
		});
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, CHILD);
		return { ...h, ran };
	};

	it("drops the snapshot when the flag arrives before the frame was read", async () => {
		const h = await framed((_func, kind, prefix) => kind === "snapshot" && prefix !== undefined);

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toBe(FLAGGED);
	});

	it("drops the snapshot when the flag arrives after the frame was read", async () => {
		const h = await framed((func) => func === "pwExtWebMcp");

		expect(textOf(await h.run({ verb: "snapshot" }))).toBe(FLAGGED);
	});

	const ACTIONS = ["f1e1", "f2e1"].flatMap((target) =>
		["click", "check", "hover"].map((verb) => [`${verb} on ${target}`, { verb, target }] as const),
	);

	it.each(ACTIONS)("runs nothing for %s when the flag arrives after the frame check", async (_name, request) => {
		const armed = { check: false };
		const h = await framed(() => false, armed);
		expect(textOf(await h.run({ verb: "snapshot" }))).toContain(NAMED);
		h.ran.length = 0;
		armed.check = true;

		expect(textOf(await h.run(request))).toBe(FLAGGED);
		expect(h.ran.filter((func) => func.endsWith("Action"))).toEqual([]);
	});

	it.each(ACTIONS)("drops the reply of %s", async (_name, request) => {
		const h = await framed((func, kind) => kind === "click" || func === "pwExtInputAction" || func === "pwExtPointerAction");
		expect(textOf(await h.run({ verb: "snapshot" }))).toContain(NAMED);

		expect(textOf(await h.run(request))).toBe(FLAGGED);
	});

	it.each(["click", "check", "hover", "fill"])("gives the one lookup failure for %s when the frame of a ref is gone and the page is hidden", async (verb) => {
		const h = await framed(() => false);
		await h.run({ verb: "snapshot" });
		h.flagged.push(SITE);
		const request = { verb, ...(verb === "fill" ? { value: "x" } : {}) };

		const unknown = textOf(await h.run({ ...request, target: "f9e1" }));
		h.fake.state.frames = frames.slice(0, 1);
		const gone = textOf(await h.run({ ...request, target: "f1e1" }));

		expect(unknown).toBe("The target did not match exactly one element (details hidden: PHI site).");
		expect(gone).toBe(unknown);
	});

	it("sends no real input into a frame when the top page is a PHI page", async () => {
		const h = await framed(() => false);
		await h.run({ verb: "snapshot" });
		h.flagged.push(SITE);
		h.ran.length = 0;

		const result = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(result.ok).toBe(false);
		expect(textOf(result)).not.toContain(NAMED);
		expect(h.ran.filter((func) => func !== "pwExtShim")).toEqual([]);
	});

	it("drops the refusal of real input that names the element", async () => {
		const h = await framed((func) => func === "pwExtTrustedProbe");
		expect(textOf(await h.run({ verb: "snapshot" }))).toContain(NAMED);

		expect(textOf(await h.run({ verb: "click", target: "f1e1", trusted: true }))).toBe(FLAGGED);
	});
});

describe("a PHI flag that arrives while real input is sent", () => {
	it("drops the reply that names the element", async () => {
		const h = harness({ onScript: ({ func }) => (func === "pwExtPointInfo" ? { vw: 800, vh: 600, desc: "div#test-patient-alpha", overFrame: false } : undefined) });
		await h.control.allow(SESSION, SITE);
		const debug = h.fake.api.debugger;
		if (!debug) throw new Error("the fake browser has no debugger");
		const detach = debug.detach.bind(debug);
		debug.detach = async (target) => {
			h.flagged.push(SITE);
			return detach(target);
		};

		expect(textOf(await h.run({ verb: "click", at: [10, 10], trusted: true }))).toBe(FLAGGED);
	});

	it("drops the refusal that names the element under the point", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func }) => {
				if (func !== "pwExtPointInfo") return undefined;
				h.flagged.push(SITE);
				return { vw: 800, vh: 600, desc: "iframe#test-patient-alpha", overFrame: true };
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", at: [10, 10], trusted: true }))).toBe(FLAGGED);
	});
});

describe("a PHI flag that arrives while the values approval is open", () => {
	const kindOf = (args: unknown[]) => (args[0] as { kind?: string } | undefined)?.kind;
	const flaggedAt = async (moment: "ask" | "read" | "never") => {
		const kinds: (string | undefined)[] = [];
		const flag = () => void h.flagged.push(SITE);
		const h: ReturnType<typeof harness> = harness({
			onAsk: () => (moment === "ask" ? flag() : undefined),
			onScript: ({ func, args }) => {
				if (func !== "pwExtNetwork") return undefined;
				kinds.push(kindOf(args));
				if (kindOf(args) !== "storage-get") return undefined;
				if (moment === "read") flag();
				return { value: "patient-42-value" };
			},
		});
		await h.control.allow(SESSION, SITE);
		return { ...h, kinds };
	};
	const SAVE = { verb: "credential", name: "tok", source: "local", key: "auth" };

	it("saves a stored value when no flag arrives", async () => {
		const h = await flaggedAt("never");

		expect((await h.run(SAVE)).ok).toBe(true);
		expect(h.saved).toEqual(["tok"]);
	});

	it.each(["ask", "read"] as const)("saves nothing when the flag arrives at the %s", async (moment) => {
		const h = await flaggedAt(moment);

		expect((await h.run(SAVE)).ok).toBe(false);
		expect(h.saved).toEqual([]);
		expect(h.kinds.includes("storage-get")).toBe(moment === "read");
	});

	it.each([
		["network", { verb: "network", values: true }, "read"],
		["storage", { verb: "storage", values: true }, "storage"],
		["fetch", { verb: "fetch", url: "/api/save", method: "POST" }, "fetch"],
	])("%s does not run on the page", async (_name, request, kind) => {
		const h = await flaggedAt("ask");

		expect(textOf(await h.run(request))).toBe(FLAGGED);
		expect(h.kinds).not.toContain(kind);
	});
});

describe("a change just before the last action", () => {
	const FRAMES = [
		{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "top" },
		{ frameId: 4, parentFrameId: 0, url: "https://frame.test/a", documentId: "inner" },
	];

	it.each([["the page", SITE], ["a frame", "https://frame.test"]])("takes no picture when %s is flagged while the tab comes to the front", async (_name, site) => {
		const h: ReturnType<typeof harness> = harness({ frames: FRAMES, onScript: ({ func }) => void (func === "nextFrame" && h.flagged.push(site)) });
		await h.control.allow(SESSION, SITE);

		expect((await h.run({ verb: "screenshot" })).ok).toBe(false);
		expect(h.flagged).toEqual([site]);
		expect(h.fake.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it.each(["go-back", "go-forward", "reload"])("sends no %s to a page that the tab moved to after the check", async (verb) => {
		const h = harness();
		await h.control.allow(SESSION, SITE);
		await h.control.allow(SESSION, "https://next.test");
		const moved: string[] = [];
		for (const name of ["goBack", "goForward", "reload"]) Object.assign(h.fake.api.tabs, { [name]: async () => void moved.push(name) });
		const held = h.control.allowed;
		let checks = 0;
		h.control.allowed = async (sessionId, site) => {
			const answer = await held(sessionId, site);
			const tab = h.fake.tabs.get(TAB);
			if (++checks === 2 && tab) tab.url = "https://next.test/";
			return answer;
		};

		expect(textOf(await h.run({ verb }))).toBe("The tab left the agent's group or changed while the request ran; nothing was done. Retry.");
		expect(moved).toEqual([]);
	});
});

describe("a revoke while a request runs", () => {
	const VALUES = [
		["network", { verb: "network", values: true }],
		["storage", { verb: "storage", values: true }],
		["fetch", { verb: "fetch", url: "/x", values: true }],
	] as const;
	const allowed = async (options: Parameters<typeof harness>[0]) => {
		const h = harness(options);
		await h.control.allow(SESSION, SITE);
		await h.control.allowValues(SESSION, SITE);
		return h;
	};
	const readKind = ({ args }: Call) => (args[0] as { kind?: string } | undefined)?.kind;

	it.each(VALUES)("drops the values that %s read", async (verb, request) => {
		let revoke = () => undefined as void;
		const h = await allowed({
			onScript: (call) => {
				if (call.func !== "pwExtNetwork" || readKind(call) !== (verb === "network" ? "read" : verb)) return undefined;
				revoke();
				return verb === "storage"
					? { items: [{ key: "name", length: 5, type: "text", value: "Alpha" }], total: 1 }
					: { entries: [{ at: 1, via: "fetch", method: "GET", url: `${SITE}/x`, status: 200, requestHeaders: [], responseHeaders: [], response: { type: "text/plain", size: 5, text: "Alpha" } }] };
			},
		});
		expect(textOf(await h.run(request))).toContain("Alpha");
		revoke = () => void h.control.dropSite(SITE);

		expect(textOf(await h.run(request))).toBe(REVOKED);
	});

	it.each(VALUES)("reads nothing for %s when it comes after the approval check", async (verb, request) => {
		const kinds: unknown[] = [];
		const h = await allowed({ onScript: (call) => void (call.func === "pwExtNetwork" && kinds.push(readKind(call))) });
		const held = h.control.valuesAllowed;
		h.control.valuesAllowed = async (sessionId, site) => {
			const answer = await held(sessionId, site);
			void h.control.dropSite(SITE);
			return answer;
		};

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect(kinds).not.toContain(verb === "network" ? "read" : verb);
	});

	it.each([
		["click", { verb: "click", target: "#go" }],
		["snapshot", { verb: "snapshot" }],
		["check", { verb: "check", target: "#a" }],
		["eval", { verb: "eval", expression: "1" }],
	])("drops the reply of %s", async (_name, request) => {
		let revoke = () => undefined as void;
		const h = await allowed({
			onScript: ({ func }) => {
				if (!["pwExtPageAction", "pwExtInputAction", "evaluate"].includes(func)) return undefined;
				revoke();
				return func === "evaluate" ? { ok: true, text: "Alpha" } : request.verb === "snapshot" ? { tree: "- text: Alpha", text: "Alpha" } : { detail: "Alpha" };
			},
		});
		revoke = () => void h.control.dropAllSites();

		expect(textOf(await h.run(request))).toBe(REVOKED);
	});

	const ACTS = [
		["click", { verb: "click", target: "#go" }, "pwExtPageAction"],
		["fill", { verb: "fill", target: "#a", value: "x" }, "pwExtPageAction"],
		["pick", { verb: "pick", target: "#a", value: "x" }, "pwExtPageAction"],
		["check", { verb: "check", target: "#a" }, "pwExtInputAction"],
		["hover", { verb: "hover", target: "#a" }, "pwExtPointerAction"],
		["eval", { verb: "eval", expression: "1" }, "evaluate"],
		["localstorage-set", { verb: "localstorage-set", key: "k", value: "v" }, "writeStorage"],
		["fetch", { verb: "fetch", url: "/x", method: "POST" }, "fetch"],
		["dialog", { verb: "dialog", answer: "accept" }, "answer"],
		["call", { verb: "call", tool: "page_tool", args: {} }, "pwExtWebMcp"],
	] as const;
	const loading = async (atReady: (h: ReturnType<typeof harness>) => unknown) => {
		const ran: unknown[] = [];
		const h: ReturnType<typeof harness> = await allowed({
			onScript: (call) => {
				ran.push(call.func, readKind(call));
				return undefined;
			},
		});
		h.fake.state.ready = () => {
			ran.push("pwExtReady");
			return atReady(h);
		};
		Object.assign(h.fake.tabs.get(TAB) ?? {}, { status: "loading" });
		return { h, ran };
	};

	it.each(ACTS)("while %s waits for the page to load runs nothing there", async (_name, request, effect) => {
		const { h, ran } = await loading((held) => void held.control.dropSite(SITE));

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect(ran).toContain("pwExtReady");
		expect(ran).not.toContain(effect);
	});

	it("ends the wait for a page that does not finish its load", async () => {
		const { h, ran } = await loading((held) => {
			void held.control.dropSite(SITE);
			return new Promise(() => undefined);
		});

		expect(textOf(await h.run({ verb: "hover", target: "#a" }))).toBe(REVOKED);
		expect(ran).not.toContain("pwExtPointerAction");
	});

	it("waits for the next document when a reload destroys the one that it waits for", async () => {
		let probes = 0;
		const { h, ran } = await loading(() => {
			probes += 1;
			if (probes === 1) throw new Error("The document was destroyed.");
		});

		await h.run({ verb: "hover", target: "#a" });

		expect(ran.filter((name) => name === "pwExtReady" || name === "pwExtPointerAction")).toEqual(["pwExtReady", "pwExtReady", "pwExtPointerAction"]);
	});

	it("runs nothing when the person revokes the site while the next document loads", async () => {
		let probes = 0;
		const { h, ran } = await loading((held) => {
			probes += 1;
			if (probes === 1) throw new Error("The document was destroyed.");
			void held.control.dropSite(SITE);
			return new Promise(() => undefined);
		});

		expect(textOf(await h.run({ verb: "hover", target: "#a" }))).toBe(REVOKED);
		expect(ran).not.toContain("pwExtPointerAction");
	});

	it("runs an action in the next document when the first is gone and the tab does not load any more", async () => {
		let probes = 0;
		const { h, ran } = await loading((held) => {
			if (++probes > 1) return undefined;
			Object.assign(held.fake.tabs.get(TAB) ?? {}, { status: "complete" });
			throw new Error("The document was destroyed.");
		});

		await h.run({ verb: "hover", target: "#a" });

		expect(ran.filter((name) => name === "pwExtReady" || name === "pwExtPointerAction")).toEqual(["pwExtReady", "pwExtReady", "pwExtPointerAction"]);
	});

	it.each(ACTS.flatMap((act) => ["loading", "complete"].map((status) => [...act, status] as const)))("%s runs only in the document that was loaded at the checks, so a reload cannot hold it back past a revoke (%#)", async (_name, request, effect, status) => {
		const { h } = await loading(() => ({ documentId: "D1" }));
		Object.assign(h.fake.tabs.get(TAB) ?? {}, { status });

		await h.run(request);

		const sent = h.fake.raw.scripting.executeScript.mock.calls.map(([details]) => details as { func: { name: string }; args: unknown[]; target: unknown });
		const acts = sent.filter((call) => call.func.name === effect || readKind({ func: call.func.name, args: call.args }) === effect);
		expect(acts.map((call) => call.target)).toEqual(acts.map(() => ({ tabId: TAB, documentIds: ["D1"] })));
		expect(acts).not.toEqual([]);
	});

	it("reports the browser failure at once when the browser runs no script on a page that is loaded", async () => {
		const { h, ran } = await loading(() => {
			throw new Error("Cannot access contents of the page.");
		});
		Object.assign(h.fake.tabs.get(TAB) ?? {}, { status: "complete" });

		expect(textOf(await h.run({ verb: "hover", target: "#a" }))).toContain("Cannot access contents of the page.");
		expect(ran.filter((name) => name === "pwExtReady" || name === "pwExtPointerAction")).toEqual(["pwExtReady"]);
	});

	it("runs nothing on a page that loads for too long", async () => {
		const late = new AbortController();
		const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(late.signal);
		try {
			const { h, ran } = await loading(() => {
				late.abort();
				return new Promise(() => undefined);
			});

			expect(textOf(await h.run({ verb: "hover", target: "#a" }))).toBe(STILL_LOADING);
			expect(ran).not.toContain("pwExtPointerAction");
		} finally {
			timeout.mockRestore();
		}
	});

	it("runs an action on a page that finished its load", async () => {
		const { h, ran } = await loading(() => undefined);

		await h.run({ verb: "click", target: "#go" });

		expect(ran.filter((name) => name === "pwExtReady" || name === "pwExtPageAction")).toEqual(["pwExtReady", "pwExtPageAction"]);
	});

	it.each([
		["the dialogs", { verb: "dialog" }, "pwExtDialogs", 3],
		["the console", { verb: "console" }, "pwExtConsoleHook", 1],
	])("gives %s of the page a new capture epoch", async (_name, request, func, at) => {
		const epochs: unknown[] = [];
		const h = await allowed({
			onScript: (call) => {
				if (call.func === func && readKind(call) !== "forget") epochs.push(call.args[at]);
				if (call.func === "pwExtPageAction") epochs.push((call.args[0] as { epoch?: string }).epoch);
				return call.func === "pwExtDialogs" ? { dialogs: [] } : call.func === "pwExtPageAction" ? { started: false, entries: [] } : undefined;
			},
		});
		await h.run(request);
		const before = new Set(epochs.splice(0));

		await h.control.dropSite(SITE);
		await h.control.allow(SESSION, SITE);
		await h.run(request);

		expect([...before, ...epochs].every((epoch) => typeof epoch === "string")).toBe(true);
		expect(before.size).toBe(1);
		expect(new Set(epochs).size).toBe(1);
		expect(before.has(epochs[0])).toBe(false);
	});

	it.each(["works", "fails"])("tells the page at once to forget the dialog answer that the agent set, also when the read of the capture epoch %s", async (read) => {
		const calls: unknown[][] = [];
		const h = await allowed({
			onScript: ({ func, args }) => {
				if (func !== "pwExtDialogs") return undefined;
				calls.push(args);
				return { dialogs: [] };
			},
		});
		await h.run({ verb: "dialog", answer: "accept" });
		const seen = calls.length;
		if (read === "fails") h.control.captureEpoch = () => Promise.reject(new Error("storage down"));

		await h.control.dropSite(SITE);

		expect(calls.slice(seen)).toEqual([[{ kind: "forget" }]]);
	});

	it.each([
		["open", { verb: "open", url: "https://next.test/" }],
		["new", { verb: "new", url: "https://next.test/" }],
	])("of the address of %s after its approval check opens nothing", async (_name, request) => {
		const h = harness();
		await h.control.allow(SESSION, "https://next.test");
		const held = h.control.allowed;
		h.control.allowed = async (sessionId, site) => {
			const answer = await held(sessionId, site);
			await h.control.dropSite("https://next.test");
			return answer;
		};

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect([...h.fake.tabs.values()].map(({ url }) => url)).toEqual([`${SITE}/home`]);
	});

	it("drops the text of a browser error", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func }) => {
				if (func !== "pwExtPageAction") return undefined;
				void h.control.dropSite(SITE);
				throw new Error("Cannot access contents of url https://example.test/home?name=Alpha");
			},
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toBe(REVOKED);
	});

	it("does not give the approval back when it comes with the answer to the site question", async () => {
		const h: ReturnType<typeof harness> = harness({ onSiteAsk: () => h.control.dropSite(SITE) });

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toBe(REVOKED);
		expect(await h.control.allowed(SESSION, SITE)).toBe(false);
	});

	it.each(["go-back", "go-forward", "reload"])("that lands with the last approval check sends no %s", async (verb) => {
		const h = harness();
		await h.control.allow(SESSION, SITE);
		const moved: string[] = [];
		for (const name of ["goBack", "goForward", "reload"]) Object.assign(h.fake.api.tabs, { [name]: async () => void moved.push(name) });
		const held = h.control.allowed;
		let checks = 0;
		h.control.allowed = async (sessionId, site) => {
			const answer = await held(sessionId, site);
			if (++checks === 2) void h.control.dropSite(SITE);
			return answer;
		};

		expect(textOf(await h.run({ verb }))).toBe(REVOKED);
		expect(checks).toBe(2);
		expect(moved).toEqual([]);
	});

	it("takes no picture and does not bring the tab to the front", async () => {
		const h: ReturnType<typeof harness> = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "top" }], afterCheck: (call) => void (call === 3 && h.control.dropSite(SITE)) });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "screenshot" }))).toBe(REVOKED);
		expect(h.fake.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
		expect(h.fake.api.windows.update).not.toHaveBeenCalled();
	});

	it.each([
		["an unmask", { verb: "unmask", minutes: 5 }],
		["real input", { verb: "click", at: [10, 10], trusted: true }],
	])("while the question for %s is open keeps no approval", async (_name, request) => {
		const h: ReturnType<typeof harness> = harness({ onAsk: () => void h.control.dropSite(SITE) });
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect(Object.keys(await h.fake.api.storage.session.get(null)).filter((key) => key.startsWith("pwExtUnmask:"))).toEqual([]);
	});

	it.each([
		["an unmask", { verb: "unmask", minutes: 5 }],
		["real input", { verb: "click", at: [10, 10], trusted: true }],
	])("while the approval for %s waits for its write keeps no approval", async (_name, request) => {
		let asked = false;
		const h = harness({ onAsk: () => void (asked = true) });
		await h.control.allow(SESSION, SITE);
		const { get, set } = h.fake.api.storage.session;
		const written: string[] = [];
		Object.assign(h.fake.api.storage.session, {
			get: async (key: string | null) => {
				const held = await get(key);
				if (asked && key?.startsWith("pwExtUnmask:")) void h.control.dropSite(SITE);
				return held;
			},
			set: async (items: Record<string, unknown>) => {
				written.push(...Object.keys(items));
				return set(items);
			},
		});

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect(asked).toBe(true);
		expect(written.filter((key) => key.startsWith("pwExtUnmask:"))).toEqual([]);
	});

	const PANEL = "https://panel.test";
	const PASSWORD = { verb: "fill", target: "f1e1", value: "hunter2-secret", secret: true };
	const framed = async (options: Parameters<typeof harness>[0] = {}) => {
		const filled: unknown[] = [];
		const h = harness({
			frames: [
				{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "d0" },
				{ frameId: 1, parentFrameId: 0, url: `${PANEL}/login`, documentId: "d1" },
			],
			onScript: ({ func, args }) => {
				if (func !== "pwExtPageAction") return undefined;
				const { kind, refPrefix } = args[0] as { kind: string; refPrefix?: string };
				if (kind === "fill") return filled.push(args[0]), { detail: "filled" };
				return refPrefix ? { tree: '- textbox "Password" [ref=f1e1]', text: "" } : { tree: "- iframe [frame=0]", text: "" };
			},
			...options,
		});
		for (const site of [SITE, PANEL]) await h.control.allow(SESSION, site);
		expect(textOf(await h.run({ verb: "snapshot" }))).toContain("f1e1");
		return { h, filled };
	};
	const unmaskKeys = async (h: ReturnType<typeof harness>) => Object.keys(await h.fake.api.storage.session.get(null)).filter((key) => key.startsWith("pwExtUnmask:"));

	it("of a frame while its password approval waits for its write keeps no approval and fills nothing", async () => {
		let asked = false;
		const { h, filled } = await framed({ onAsk: () => void (asked = true) });
		const { get, set } = h.fake.api.storage.session;
		const written: string[] = [];
		Object.assign(h.fake.api.storage.session, {
			get: async (key: string | null) => {
				const held = await get(key);
				if (asked && key?.startsWith("pwExtUnmask:")) void h.control.dropSite(PANEL);
				return held;
			},
			set: async (items: Record<string, unknown>) => {
				written.push(...Object.keys(items));
				return set(items);
			},
		});

		expect(textOf(await h.run(PASSWORD))).toBe(REVOKED);
		expect(asked).toBe(true);
		expect(written.filter((key) => key.startsWith("pwExtUnmask:"))).toEqual([]);
		expect(filled).toEqual([]);
	});

	it.each([
		["the site", (h: ReturnType<typeof harness>) => h.control.dropSite(PANEL)],
		["all sites", (h: ReturnType<typeof harness>) => h.control.dropAllSites()],
	])("of %s asks again for a password fill in a frame that was approved before", async (_name, revoke) => {
		let asked = 0;
		const { h, filled } = await framed({ onAsk: () => void asked++ });
		for (let n = 0; n < 2; n++) expect(textOf(await h.run(PASSWORD))).toContain("filled");
		expect(asked).toBe(1);

		await revoke(h);

		expect(await unmaskKeys(h)).toEqual([]);
		for (const site of [SITE, PANEL]) await h.control.allow(SESSION, site);
		expect(textOf(await h.run(PASSWORD))).toContain("filled");
		expect(asked).toBe(2);
		expect(filled).toHaveLength(3);
	});

	it.each([
		["an unmask", { verb: "unmask", minutes: 5 }],
		["real input", { verb: "click", at: [10, 10], trusted: true }],
		["a password fill in a frame", PASSWORD],
	])("just before the question for %s asks nothing", async (_name, request) => {
		let asked = 0;
		let revoke = () => undefined as void;
		const { h } = await framed({ onAsk: () => void asked++, afterCheck: () => revoke() });
		revoke = () => void h.control.dropSite(SITE);

		expect(textOf(await h.run(request))).toBe(REVOKED);
		expect(asked).toBe(0);
	});

	it("ends an unmask that was approved before", async () => {
		const h = harness({ onScript: ({ func }) => (func === "pwExtPageAction" ? { tree: "- text: alpha@example.test", text: "alpha@example.test" } : undefined) });
		await h.control.allow(SESSION, SITE);
		await h.run({ verb: "unmask", minutes: 5 });
		expect(textOf(await h.run({ verb: "snapshot" }))).toContain("alpha@example.test");

		await h.control.dropSite(SITE);
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "snapshot" }))).not.toContain("alpha@example.test");
	});

	it("of the site while the approval of a Web MCP tool waits keeps no tool grant", async () => {
		const h: ReturnType<typeof harness> = harness({
			onAsk: () => void h.control.dropSite("https://live.com"),
			onScript: ({ func }) => (func === "pwExtDocumentStart" ? 1 : undefined),
		});
		const tab = h.fake.tabs.get(TAB);
		if (tab) tab.url = "https://outlook.live.com/mail";

		expect(textOf(await h.run({ verb: "call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
		expect(await h.webmcpGrants.list()).toEqual([]);
	});

	it("of a Web MCP tool while its approval waits does not run the tool", async () => {
		const TOOL = { site: "https://live.com", tool: "area:mail" };
		const kinds: unknown[] = [];
		const h: ReturnType<typeof harness> = harness({
			onAsk: () => void h.webmcpGrants.revoke(SESSION, TOOL),
			onScript: ({ func, args }) => {
				if (func === "pwExtDocumentStart") return 1;
				if (func === "pwExtWebMcp") kinds.push((args[0] as { kind: string }).kind);
				return undefined;
			},
		});
		const tab = h.fake.tabs.get(TAB);
		if (tab) tab.url = "https://outlook.live.com/mail";

		expect(textOf(await h.run({ verb: "call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
		expect(kinds).not.toContain("call");
		expect(await h.webmcpGrants.has(SESSION, TOOL)).toBe(false);
	});

	const mailTab = (h: ReturnType<typeof harness>) => {
		const tab = h.fake.tabs.get(TAB);
		if (tab) tab.url = "https://outlook.live.com/mail";
	};
	const TOOLS = { api: "modelContext", tools: [{ name: "dg_outlook_search", description: "Search" }] };

	it("lists no tools of a site that is revoked before its tab is asked", async () => {
		const kinds: unknown[] = [];
		const h: ReturnType<typeof harness> = harness({
			afterCheck: (call) => void (call === 1 && h.control.dropSite("https://live.com")),
			onScript: ({ func, args }) => (func === "pwExtWebMcp" ? (kinds.push((args[0] as { kind: string }).kind), TOOLS) : undefined),
		});
		mailTab(h);

		expect(textOf(await h.run({ verb: "webmcp-tools" }))).not.toContain("dg_outlook_search");
		expect(kinds).toEqual([]);
	});

	it.each([
		["a PHI site", ["https://outlook.live.com"], [{ name: "dg_outlook_search", description: "Search" }]],
		["a site with no such tool", [], []],
	])("of %s drops the reply that no tab can run the tool", async (_name, flagged, tools) => {
		const h: ReturnType<typeof harness> = harness({
			flagged: [...flagged],
			onScript: ({ func }) => {
				if (func !== "pwExtWebMcp") return undefined;
				void h.control.dropSite("https://live.com");
				return { api: "modelContext", tools };
			},
		});
		mailTab(h);

		expect(textOf(await h.run({ verb: "webmcp-call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
	});

	it("of a tool while the tabs are searched does not run it with another grant", async () => {
		const TOOL = { site: "https://live.com", tool: "area:mail" };
		const kinds: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func, args }) => {
				if (func === "pwExtDocumentStart") return 1;
				if (func !== "pwExtWebMcp") return undefined;
				kinds.push((args[0] as { kind: string }).kind);
				void h.webmcpGrants.revoking(TOOL, async () => undefined);
				return TOOLS;
			},
		});
		mailTab(h);
		await h.webmcpGrants.add(SESSION, TOOL);

		expect(textOf(await h.run({ verb: "webmcp-call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
		expect(kinds).toEqual(["tools"]);
	});

	it.each([
		["the site cancels a pick", (h: ReturnType<typeof harness>) => h.control.dropSite(SITE), { verb: "pick", target: "#city", value: "Oslo" }, "pwExtPageAction", REVOKED],
		["another site keeps a pick", (h: ReturnType<typeof harness>) => h.control.dropSite("https://other.test"), { verb: "pick", target: "#city", value: "Oslo" }, "pwExtPageAction", undefined],
		["the site cancels a tool call", (h: ReturnType<typeof harness>) => h.control.dropSite("https://live.com"), { verb: "call", tool: "dg_outlook_search", args: {} }, "pwExtWebMcp", REVOKED],
		["the tool cancels a tool call", (h: ReturnType<typeof harness>) => h.webmcpGrants.revoking({ site: "https://live.com", tool: "area:mail" }, async () => undefined), { verb: "webmcp-call", tool: "dg_outlook_search", args: {} }, "pwExtWebMcp", REVOKED],
	] as const)("of %s that waits in the page", async (_name, revoke, request, func, reply) => {
		const canceled: unknown[] = [];
		let nonce: unknown;
		const h: ReturnType<typeof harness> = harness({
			onScript: (call) => {
				if (call.func === "pwExtDocumentStart") return 1;
				if (call.func === "pwExtCancel") return void canceled.push(call.args[0]);
				const action = call.args[0] as { kind: string; cancel?: string };
				if (call.func !== func) return undefined;
				if (action.kind === "tools") return TOOLS;
				nonce = action.cancel;
				void revoke(h);
				return { api: "modelContext", output: "done", detail: "picked" };
			},
		});
		if (func === "pwExtWebMcp") mailTab(h);
		else await h.control.allow(SESSION, SITE);

		const text = textOf(await h.run(request));

		expect(typeof nonce).toBe("string");
		expect(canceled).toEqual(reply === undefined ? [] : [nonce]);
		if (reply !== undefined) expect(text).toBe(reply);
	});

	it.each([
		["shares", ["other"], REVOKED, false],
		["does not share", [], undefined, true],
	] as const)("of the grant that another session %s stops only a call that uses it", async (_name, owners, reply, runs) => {
		const TOOL = { site: "https://live.com", tool: "area:mail" };
		const kinds: string[] = [];
		let revoke = () => undefined as void;
		const h: ReturnType<typeof harness> = harness({
			afterCheck: () => revoke(),
			onScript: ({ func, args }) => {
				if (func === "pwExtDocumentStart") return 1;
				if (func !== "pwExtWebMcp") return undefined;
				kinds.push((args[0] as { kind: string }).kind);
				revoke = () => void h.webmcpGrants.revoke("other", TOOL, () => new Promise(() => undefined));
				return kinds.at(-1) === "call" ? { api: "modelContext", output: "done" } : TOOLS;
			},
		});
		mailTab(h);
		await h.webmcpGrants.add("other", TOOL);
		if (owners.length === 0) await h.webmcpGrants.add(SESSION, TOOL);
		for (const owner of owners) await createSharedGrants({ storage: h.fake.api.storage }).add(owner, { kind: "tool", ...TOOL });

		const text = textOf(await h.run({ verb: "webmcp-call", tool: "dg_outlook_search", args: { query: "x" } }));

		if (reply === undefined) expect(text).toContain("done");
		else expect(text).toBe(reply);
		expect(kinds.includes("call")).toBe(runs);
	});

	it("of a hidden row drops the tab list", async () => {
		const h: ReturnType<typeof harness> = harness({ flagged: ["https://chart.test"], afterCheck: () => void h.control.dropSite("https://chart.test") });
		h.fake.tabs.set(8, tabOf({ id: 8, windowId: WINDOW, groupId: GROUP, url: "https://chart.test/a" }));

		expect(textOf(await h.run({ verb: "tabs" }))).toBe(REVOKED);
	});

	it("of a PHI frame drops the refusal of a screenshot that names it", async () => {
		const h: ReturnType<typeof harness> = harness({
			flagged: ["https://chart.test"],
			afterCheck: () => void h.control.dropSite("https://chart.test"),
			frames: [
				{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "d0" },
				{ frameId: 1, parentFrameId: 0, url: "https://chart.test/a", documentId: "d1" },
			],
		});
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "screenshot" }))).toBe(REVOKED);
	});

	it("while the window comes to the front runs nothing on the page for a screenshot", async () => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({
			frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "top" }],
			onScript: ({ func }) => void ran.push(func),
		});
		await h.control.allow(SESSION, SITE);
		h.fake.api.windows.update = async () => h.control.dropSite(SITE);

		expect(textOf(await h.run({ verb: "screenshot" }))).toBe(REVOKED);
		expect(ran).not.toContain("nextFrame");
	});

	it("while the stopped scripts are read does not ask the page when it started", async () => {
		const ran: string[] = [];
		const h: ReturnType<typeof harness> = harness({ onScript: ({ func }) => void ran.push(func) });
		mailTab(h);
		const { get } = h.fake.api.storage.local as { get(key: unknown): Promise<Record<string, unknown>> };
		Object.assign(h.fake.api.storage.local as object, {
			get: async (key: unknown) => {
				if (!Array.isArray(key)) return get(key);
				void h.control.dropSite("https://live.com");
				return { [STOPPED_SCRIPTS_KEY]: [{ matches: ["https://outlook.live.com/*"], stoppedAt: 5 }] };
			},
		});

		expect(textOf(await h.run({ verb: "call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
		expect(ran).not.toContain("pwExtDocumentStart");
	});

	it.each(["autoDiscardable", "group", "record", "select"])("of the address of new at the step %s closes the new tab", async (step) => {
		const h = harness();
		await h.control.allow(SESSION, "https://next.test");
		const { tabs, storage } = h.fake.api;
		const { update, group } = tabs;
		const { set } = storage.session;
		const revoke = () => void h.control.dropSite("https://next.test");
		let records = 0;
		tabs.update = (async (id: number, props: { autoDiscardable?: boolean }) => {
			if (step === "autoDiscardable" && props.autoDiscardable === false) revoke();
			return update(id, props);
		}) as typeof update;
		tabs.group = (async (...at: Parameters<typeof group>) => {
			if (step === "group") revoke();
			return group(...at);
		}) as typeof group;
		storage.session.set = async (items) => {
			await set(items);
			if (JSON.stringify(items).includes("openedTabIds") && ++records === (step === "record" ? 1 : 2) && ["record", "select"].includes(step)) revoke();
		};

		expect(textOf(await h.run({ verb: "new", url: "https://next.test/" }))).toBe(REVOKED);
		expect([...h.fake.tabs.values()].map(({ url }) => url)).toEqual([`${SITE}/home`]);
		expect(h.fake.record(SESSION)?.selectedTabId).toBe(TAB);
	});

	it("of the address of new while the tab joins the group does not select the tab", async () => {
		const h = harness();
		await h.control.allow(SESSION, "https://next.test");
		const group = h.fake.api.tabs.group;
		h.fake.api.tabs.group = (async (...at: Parameters<typeof group>) => {
			void h.control.dropSite("https://next.test");
			return group(...at);
		}) as typeof group;

		expect(textOf(await h.run({ verb: "new", url: "https://next.test/" }))).toBe(REVOKED);
		const held = JSON.stringify(await h.fake.api.storage.session.get(null));
		expect(held).toContain(`"selectedTabId":${TAB}`);
		expect(held).not.toContain("pwExtDialogShims");
	});

	it.each(["select", "close", "tab-select"])("stops a %s that waits for its turn", async (verb) => {
		const h: ReturnType<typeof harness> = harness({ afterCheck: (call) => void (call === 1 && h.control.dropSite(SITE)) });
		h.fake.tabs.set(8, tabOf({ id: 8, windowId: WINDOW, groupId: GROUP, url: `${SITE}/second` }));
		const get = h.fake.api.tabs.get;
		if (verb === "tab-select")
			h.fake.api.tabs.get = async (id) => {
				const tab = await get(id);
				if (id === 8) void h.control.dropSite(SITE);
				return tab;
			};

		expect(textOf(await h.run({ verb, tabId: 8 }))).toBe(REVOKED);
		expect(h.fake.tabs.has(8)).toBe(true);
		expect(JSON.stringify(await h.fake.api.storage.session.get(null))).toContain(`"selectedTabId":${TAB}`);
	});

	it("of every grant just before a Web MCP question asks nothing", async () => {
		let asked = 0;
		const h: ReturnType<typeof harness> = harness({ onAsk: () => void asked++, onScript: ({ func }) => (func === "pwExtDocumentStart" ? 1 : undefined) });
		const tab = h.fake.tabs.get(TAB);
		if (tab) tab.url = "https://outlook.live.com/mail";
		const { groupKey } = h.control;
		let calls = 0;
		h.control.groupKey = async (sessionId) => {
			const answer = await groupKey(sessionId);
			if (++calls === 2) await h.control.dropAllSites(() => h.webmcpGrants.forgetAll());
			return answer;
		};

		expect(textOf(await h.run({ verb: "call", tool: "dg_outlook_search", args: { query: "x" } }))).toBe(REVOKED);
		expect(asked).toBe(0);
		expect(await h.webmcpGrants.list()).toEqual([]);
	});

	it("of another site or another group keeps the reply", async () => {
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func }) => {
				if (func !== "pwExtPageAction") return undefined;
				void h.control.dropSite("https://other.test");
				void h.control.dropSite(SITE, "group-b");
				return { detail: "Alpha" };
			},
		});
		await h.control.adoptSites(SESSION, "group-a");
		await h.control.allow(SESSION, SITE);

		expect(textOf(await h.run({ verb: "click", target: "#go" }))).toContain("Alpha");
	});
});

describe("a revoke while the values approval is open", () => {
	it.each([
		["the site", (control: ReturnType<typeof createSessionControl>) => control.dropSite(SITE)],
		["all sites", (control: ReturnType<typeof createSessionControl>) => control.dropAllSites()],
	])("of %s leaves no values approval behind and reads nothing", async (_name, revoke) => {
		const kinds: unknown[] = [];
		let revoked: Promise<void> | undefined;
		const h: ReturnType<typeof harness> = harness({
			onAsk: () => {
				revoked = revoke(h.control);
			},
			onScript: ({ func, args }) => (func === "pwExtNetwork" ? void kinds.push((args[0] as { kind: string }).kind) : undefined),
		});
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "network", values: true });
		await revoked;

		expect(textOf(result)).toBe(REVOKED);
		expect(await h.control.valuesAllowed(SESSION, SITE)).toBe(false);
		expect(kinds).toEqual([]);
	});

	it("just before the question asks nothing and keeps no approval", async () => {
		let asked = 0;
		const h: ReturnType<typeof harness> = harness({ onAsk: () => void asked++ });
		await h.control.allow(SESSION, SITE);
		const { valuesAllowed } = h.control;
		h.control.valuesAllowed = async (...at) => {
			const answer = await valuesAllowed(...at);
			await h.control.dropSite(SITE);
			return answer;
		};

		expect(textOf(await h.run({ verb: "network", values: true }))).toBe(REVOKED);
		expect(asked).toBe(0);
		expect(await valuesAllowed(SESSION, SITE)).toBe(false);
	});

	it("just after the answer reads nothing", async () => {
		const kinds: unknown[] = [];
		const h: ReturnType<typeof harness> = harness({
			onScript: ({ func, args }) => (func === "pwExtNetwork" ? void kinds.push((args[0] as { kind: string }).kind) : undefined),
		});
		await h.control.allow(SESSION, SITE);
		const allowValues = h.control.allowValues;
		h.control.allowValues = async (sessionId, site) => {
			await allowValues(sessionId, site);
			await h.control.dropSite(SITE);
		};

		const result = await h.run({ verb: "network", values: true });

		expect(textOf(result)).toBe(REVOKED);
		expect(kinds).not.toContain("read");
	});

	it.each([
		["another group", "group-b", true],
		["the group of the session", "group-a", false],
	])("in %s", async (_name, groupKey, kept) => {
		const h: ReturnType<typeof harness> = harness({ onAsk: () => void h.control.dropSite(SITE, groupKey) });
		await h.control.adoptSites(SESSION, "group-a");
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "network", values: true });

		expect(await h.control.valuesAllowed(SESSION, SITE)).toBe(kept);
	});

	it("of another site keeps the approval", async () => {
		const h: ReturnType<typeof harness> = harness({ onAsk: () => void h.control.dropSite("https://other.test") });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "network", values: true });

		expect(await h.control.valuesAllowed(SESSION, SITE)).toBe(true);
	});
});

describe("a cancel while a request waits", () => {
	it("in the first frame check of a screenshot does not bring the tab to the front", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home`, documentId: "top" }] });
		await h.control.allow(SESSION, SITE);
		const list = h.fake.api.webNavigation?.getAllFrames;
		const armed = new AbortController();
		Object.assign(h.fake.api.webNavigation ?? {}, {
			getAllFrames: async (...at: Parameters<NonNullable<typeof list>>) => {
				armed.abort();
				return list?.(...at);
			},
		});

		expect((await h.run({ verb: "screenshot" }, armed.signal)).ok).toBe(false);
		expect(h.fake.api.tabs.update).not.toHaveBeenCalled();
		expect(h.fake.api.windows.update).not.toHaveBeenCalled();
	});

	it("of resize changes no window", async () => {
		const controller = new AbortController();
		const h = harness();
		const query = h.fake.api.tabs.query;
		h.fake.api.tabs.query = (async (...at: Parameters<typeof query>) => {
			controller.abort();
			return query(...at);
		}) as typeof query;

		expect((await h.run({ verb: "resize", width: 800, height: 600 }, controller.signal)).ok).toBe(false);
		expect(h.fake.api.windows.update).not.toHaveBeenCalled();
	});

	it("of tab-select does not change the selected tab", async () => {
		const controller = new AbortController();
		const h = harness();
		h.fake.tabs.set(8, tabOf({ id: 8, windowId: WINDOW, groupId: GROUP, url: `${SITE}/second` }));
		const get = h.fake.api.tabs.get;
		h.fake.api.tabs.get = (async (...at: Parameters<typeof get>) => {
			controller.abort();
			return get(...at);
		}) as typeof get;

		await h.run({ verb: "tab-select", tabId: 8 }, controller.signal);
		expect(JSON.stringify(await h.fake.api.storage.session.get(null))).toContain(`"selectedTabId":${TAB}`);
	});
});
