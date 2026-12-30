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

function harness({ flagged = [] as string[], frames }: { flagged?: string[]; frames?: { frameId: number; parentFrameId: number; url?: string }[] } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: `${SITE}/home`, active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	if (frames) fake.state.frames = frames;
	const kinds: string[] = [];
	fake.state.script = (details) => {
		const raw = details as { func: { name: string }; args: [{ kind?: string }] };
		if (raw.func.name !== "pwExtPageAction") return undefined;
		const kind = raw.args[0].kind ?? "";
		kinds.push(kind);
		return kind === "count" ? { detail: 'button matches 1 element\n1. <button> button "Jane Doe"' } : { tree: "t", text: "x" };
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
			assertCaptureAllowed: async (_session, url, pass) => {
				checked++;
				passes.push(pass);
				if (flagged.some((site) => url.startsWith(site))) throw new PhiCaptureRefusedError(new URL(url).origin);
			},
		},
	});
	let checked = 0;
	const passes: unknown[] = [];
	const run = (request: Record<string, unknown>, phiSites: string[] = []) =>
		handler({
			request: phiSites.length ? { ...request, phiSites } : request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { fake, control, run, kinds, passes, checks: () => checked };
}

const errorOf = (result: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => (result.ok ? "" : result.error);

describe("count on a PHI site", () => {
	it("is refused for a site in phi_sites and reads no page", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "count", target: "button" }, [SITE]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(h.kinds).toEqual([]);
	});

	it("is refused for a site the person flagged as PHI for the session", async () => {
		const h = harness({ flagged: [SITE] });
		await h.control.allow(SESSION, SITE);

		expect(errorOf(await h.run({ verb: "count", target: "button" }))).toContain("flagged as PHI");
		expect(h.kinds).toEqual([]);
	});

	it("still counts on a site that is not PHI", async () => {
		const h = harness();
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "count", target: "button" }, [PHI]);

		expect(result.ok).toBe(true);
		expect(h.kinds).toEqual(["count"]);
	});
});

describe("screenshot with a PHI frame", () => {
	const frames = (nested: string) => [
		{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` },
		{ frameId: 4, parentFrameId: 0, url: nested },
	];

	it("is refused when a frame is on a site in phi_sites, and nothing is captured", async () => {
		const h = harness({ frames: frames(`${PHI}/chart`) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(errorOf(result)).toContain("frame");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused when a frame is on a site the person flagged for the session", async () => {
		const h = harness({ flagged: [PHI], frames: frames(`${PHI}/chart`) });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" });

		expect(errorOf(result)).toContain("flagged as PHI");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused when a blank frame inherits a PHI parent address", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, { frameId: 4, parentFrameId: 0, url: `${PHI}/chart` }, { frameId: 5, parentFrameId: 4, url: "about:blank" }] });
		await h.control.allow(SESSION, SITE);

		expect(errorOf(await h.run({ verb: "screenshot" }, [PHI]))).toContain("phi_sites");
	});

	it("discards the image when a PHI frame appears during the capture", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		h.fake.state.duringCapture = () => {
			h.fake.state.frames = frames(`${PHI}/chart`);
		};

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(result.ok).toBe(false);
		expect(errorOf(result)).toContain("phi_sites");
		expect(result.ok === false && "image" in result).toBe(false);
	});

	it.each([
		["before the capture", "nextFrame"],
		["during the capture", undefined],
	])("discards the image when a PHI frame came and went %s", async (_name, during) => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		const pass = () => h.fake.commitFrame({ tabId: TAB, frameId: 4, url: `${PHI}/chart` });
		if (during === undefined) h.fake.state.duringCapture = pass;
		else {
			const script = h.fake.state.script;
			h.fake.state.script = (details) => {
				if ((details as { func: { name: string } }).func.name === during) pass();
				return script(details);
			};
		}

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(h.fake.frameListeners()).toBe(0);
	});

	it("discards the image when a PHI frame came and went while the last frame list was read", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		let armed = false;
		h.fake.state.duringCapture = () => {
			armed = true;
		};
		const getAllFrames = h.fake.raw.webNavigation.getAllFrames.getMockImplementation()!;
		h.fake.raw.webNavigation.getAllFrames.mockImplementation(async (details) => {
			const listed = await getAllFrames(details);
			if (armed) {
				armed = false;
				h.fake.commitFrame({ tabId: TAB, frameId: 4, url: `${PHI}/chart` });
			}
			return listed;
		});

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
	});

	it("keeps the image when frames that are not PHI come and go", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		h.fake.state.duringCapture = () => {
			h.fake.commitFrame({ tabId: TAB, frameId: 4, url: "https://other.test/x" });
			h.fake.commitFrame({ tabId: TAB, frameId: 5, url: "about:blank" });
			h.fake.commitFrame({ tabId: TAB + 1, frameId: 4, url: `${PHI}/chart` });
		};

		expect(errorOf(await h.run({ verb: "screenshot" }, [PHI]))).not.toMatch(/phi_sites|cannot be listed/);
	});

	it("drops the image when a frame's site is flagged after the last frame check", async () => {
		const flagged: string[] = [];
		const h = harness({ flagged, frames: frames(`${PHI}/chart`) });
		await h.control.allow(SESSION, SITE);
		let captured = false;
		h.fake.state.duringCapture = () => {
			captured = true;
		};
		const removeListener = h.fake.raw.webNavigation.onCommitted.removeListener;
		h.fake.raw.webNavigation.onCommitted.removeListener = (fn) => {
			flagged.push(PHI);
			return removeListener(fn);
		};

		const result = await h.run({ verb: "screenshot" });

		expect(captured).toBe(true);
		expect(errorOf(result)).toContain("The page turned PHI while the request ran");
	});

	it("drops the image when a frame is flagged during the capture and then goes away", async () => {
		const flagged: string[] = [];
		const h = harness({ flagged, frames: frames(`${PHI}/chart`) });
		await h.control.allow(SESSION, SITE);
		h.fake.state.duringCapture = () => {
			flagged.push(PHI);
			h.fake.state.frames = [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }];
		};

		expect(errorOf(await h.run({ verb: "screenshot" }))).toContain("The page turned PHI while the request ran");
	});

	it("is refused when the browser cannot report frame changes", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		(h.fake.raw.webNavigation as { onCommitted?: unknown }).onCommitted = undefined;

		expect(errorOf(await h.run({ verb: "screenshot" }, [PHI]))).toContain("cannot be listed");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("checks an origin that many frames share once in each pass", async () => {
		const frames = (count: number) => [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, ...Array.from({ length: count }, (_, n) => ({ frameId: n + 1, parentFrameId: 0, url: n % 2 ? "about:blank" : `${SITE}/f${n}` }))];
		const checksWith = async (count: number) => {
			const h = harness({ frames: frames(count) });
			await h.control.allow(SESSION, SITE);
			await h.run({ verb: "screenshot" });
			return h.checks();
		};

		expect(await checksWith(60)).toBe(await checksWith(1));
	});

	it("reads the grants once for the origins of one pass and again for the next pass", async () => {
		const origins = ["https://a.test", "https://b.test", "https://c.test"];
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, ...origins.map((origin, n) => ({ frameId: n + 1, parentFrameId: 0, url: `${origin}/f` }))] });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "screenshot" });

		const shared = h.passes.filter((pass) => pass !== undefined);
		const perPass = [...new Set(shared)].map((pass) => shared.filter((other) => other === pass).length).filter((count) => count > 1);
		expect(perPass).toEqual([4, 4, 4, 4]);
	});

	it("is refused when a PHI frame is the 17th frame of the tab", async () => {
		const many = Array.from({ length: 16 }, (_, n) => ({ frameId: n + 1, parentFrameId: 0, url: `${SITE}/f${n}` }));
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, ...many, { frameId: 40, parentFrameId: 0, url: `${PHI}/chart` }] });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("phi_sites");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused with a fixed text when the frames cannot be listed", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		h.fake.raw.webNavigation.getAllFrames.mockImplementation(async () => {
			throw new Error("The tab was closed.");
		});

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toBe("The frames of this page cannot be listed, so a screenshot cannot be checked for a PHI frame. Nothing was captured.");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused when the frame list has no top frame", async () => {
		const h = harness({ frames: [{ frameId: 4, parentFrameId: 0, url: `${SITE}/f` }] });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("cannot be listed");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("is refused when a frame address cannot be read", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, { frameId: 4, parentFrameId: 0, url: "not an address" }] });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("cannot be listed");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it.each([
		["a frame", [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }, { frameId: 4, parentFrameId: 0 }]],
		["the page", [{ frameId: 0, parentFrameId: -1 }]],
		["the page of a blank frame", [{ frameId: 0, parentFrameId: -1 }, { frameId: 4, parentFrameId: 0, url: "about:blank" }]],
	])("is refused when the browser gives no address for %s", async (_name, frames) => {
		const h = harness({ frames });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(errorOf(result)).toContain("cannot be listed");
		expect(h.fake.raw.tabs.captureVisibleTab).not.toHaveBeenCalled();
	});

	it("discards the image when the frames cannot be listed after the capture", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);
		h.fake.state.duringCapture = () => {
			h.fake.raw.webNavigation.getAllFrames.mockImplementation(async () => {
				throw new Error("The tab was closed.");
			});
		};

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(result.ok).toBe(false);
		expect(errorOf(result)).toContain("cannot be listed");
	});

	it("still captures a frame that is only not approved (product decision, kept as before)", async () => {
		const h = harness({ frames: frames("https://other.test/x") });
		await h.control.allow(SESSION, SITE);

		const result = await h.run({ verb: "screenshot" }, [PHI]);

		expect(h.fake.raw.tabs.captureVisibleTab).toHaveBeenCalled();
		expect(errorOf(result)).not.toContain("phi_sites");
	});

	it("still captures a page with no frames", async () => {
		const h = harness({ frames: [{ frameId: 0, parentFrameId: -1, url: `${SITE}/home` }] });
		await h.control.allow(SESSION, SITE);

		await h.run({ verb: "screenshot" }, [PHI]);

		expect(h.fake.raw.tabs.captureVisibleTab).toHaveBeenCalled();
	});
});

describe("tabs", () => {
	it("reads the grants once for all rows and again for the check of the reply", async () => {
		const h = harness();
		for (const id of [20, 21, 22]) h.fake.tabs.set(id, tabOf({ id, windowId: WINDOW, groupId: GROUP, url: `https://site-${id}.test/home` }));

		await h.run({ verb: "tabs" });

		expect(h.passes).not.toContain(undefined);
		expect([...new Set(h.passes)].map((pass) => h.passes.filter((other) => other === pass).length)).toEqual([4, 4]);
	});
});
