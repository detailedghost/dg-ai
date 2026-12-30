import { describe, expect, it } from "bun:test";
import type { PwExtRequest } from "@dg/common";
import type { ApprovalRequest } from "@/lib/background/approval";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import type { SessionControl } from "@/lib/background/session-control";
import { DENY_REASON_CASES, withDenyReason } from "./deny-reason-cases";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const TOP = 0;
const PANEL = 5;

const allowAllSites: SessionControl = {
	groupKey: async () => undefined,
	groupHeld: async () => false,
	phiGroupKey: async () => undefined,
	revokeMark: () => () => false,
	atRevoke: () => () => undefined,
	allowed: async () => true,
	allow: async () => undefined,
	valuesAllowed: async () => false,
	allowValues: async () => undefined,
	stopped: async () => false,
	stoppedIds: async () => [],
	endedBy: async () => "stop" as const,
	releaseGone: async () => undefined,
	stop: async () => undefined,
	forget: async () => undefined,
	parkSites: async () => undefined,
	adoptSites: async () => undefined,
	dropKeptSites: async () => undefined,
	dropSite: async () => undefined,
	dropAllSites: async () => undefined,
	onRevoked: () => undefined,
	removeSite: async () => undefined,
	captureEpoch: async () => "epoch",
	grantScoped: async () => true,
	readAllowed: async () => false,
	revokeScoped: async () => undefined,
	listScoped: async () => [],
};

type Probe = { x: number; y: number; w: number; h: number; vw: number; vh: number; label: string } | { error: string };

function harness(
	options: {
		answer?: "allow" | "deny";
		denyReason?: string;
		probe?: Probe;
		rect?: { left: number; top: number; vw: number; vh: number } | { error: string } | null;
		withFrames?: boolean;
		onAsk?: () => void;
		hit?: () => { ok: true } | { error: string };
		point?: { vw: number; vh: number; desc: string; overFrame: boolean } | ((n: number) => { vw: number; vh: number; desc: string; overFrame: boolean });
		focus?: (documentId: string | undefined, n: number) => { inner: number | null } | { error: string };
		iframeHit?: () => { ok: true } | { error: string };
		iframes?: { current: { src: string; w: number; h: number }[] };
		controller?: AbortController;
	} = {},
) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: "https://vault.example.test/vault", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	if (options.withFrames)
		fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault", documentId: "D0" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/add", documentId: "D5" },
		];
	const asked: ApprovalRequest[] = [];
	const injected: { func: string; target: unknown; args: unknown[] }[] = [];
	fake.state.script = (details) => {
		const call = details as { func: { name: string }; target: unknown; args: unknown[] };
		injected.push({ func: call.func.name, target: call.target, args: call.args });
		if (call.func.name === "pwExtTrustedProbe") return options.probe ?? { x: 100, y: 50, w: 40, h: 20, vw: 800, vh: 600, label: "<button>" };
		if (call.func.name === "pwExtFrameProbe") return { w: 800, h: 600, iframes: [] };
		if (call.func.name === "pwExtPointInfo") {
			const n = injected.filter((entry) => entry.func === "pwExtPointInfo").length;
			const point = typeof options.point === "function" ? options.point(n) : options.point;
			return point ?? { vw: 800, vh: 600, desc: "div#addMenuButtonCustom", overFrame: false };
		}
		if (call.func.name === "pwExtFocusedFrame") {
			const documentId = (call.target as { documentIds?: string[] }).documentIds?.[0];
			const n = injected.filter((entry) => entry.func === "pwExtFocusedFrame" && JSON.stringify(entry.target) === JSON.stringify(call.target)).length;
			return options.focus ? options.focus(documentId, n) : { inner: null };
		}
		if (call.func.name === "pwExtHitTestIframe") return options.iframeHit ? options.iframeHit() : { ok: true };
		if (call.func.name === "pwExtHitTest") return options.hit ? options.hit() : { ok: true };
		if (call.func.name === "pwExtIframeRect") return options.rect === undefined ? { left: 200, top: 120, vw: 800, vh: 600 } : options.rect;
		if (call.func.name === "pwExtPageAction") {
			const [action] = call.args as [{ kind: string }];
			if (action.kind === "snapshot") return { tree: '- iframe "Panel" [frame=0]', text: "text" };
			if (action.kind === "pick" && (action as { handOff?: boolean }).handOff) return { pickRef: "e57" };
			return { detail: `${action.kind}` };
		}
		return undefined;
	};
	const lock = createLock();
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		approvals: {
			ask: async (request) => {
				asked.push(request);
				options.onAsk?.();
				return { answer: options.answer ?? "allow", remember: false, ...(options.denyReason === undefined ? {} : { reason: options.denyReason }) };
			},
		},
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control: allowAllSites,
	});
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: (options.controller ?? new AbortController()).signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	if (options.withFrames)
		fake.state.script = ((original) => (details: unknown) => {
			const call = details as { func: { name: string } };
			if (call.func.name === "pwExtFrameProbe") {
				return (details as { target: { documentIds?: string[] } }).target.documentIds?.[0] === "D5"
					? { w: 300, h: 400, iframes: [] }
					: { w: 800, h: 600, iframes: options.iframes?.current ?? [{ src: "https://panel.example.test/add", w: 300, h: 400 }] };
			}
			return original(details);
		})(fake.state.script);
	return { run, fake, asked, injected, log: () => fake.state.debuggerLog, methods: () => fake.state.debuggerLog.map((entry) => entry.method ?? entry.call) };
}

const textOf = (answer: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => {
	if (!answer.ok) throw new Error(answer.error);
	return answer.data.text as string;
};

const CLICK = { verb: "click", target: "e1", trusted: true } as const;

describe("pw --ext trusted input at a position", () => {
	it("sends the exact click sequence at the point and names what is there", async () => {
		const h = harness();

		const text = textOf(await h.run({ verb: "click", at: [371, 122], trusted: true } as PwExtRequest));

		expect(text).toContain("clicked at 371,122 (div#addMenuButtonCustom in the top page) with real input");
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string; x: number; y: number }))).toMatchObject([
			{ type: "mouseMoved", x: 371, y: 122 },
			{ type: "mousePressed", x: 371, y: 122 },
			{ type: "mouseReleased", x: 371, y: 122 },
		]);
		expect(h.asked.map((entry) => entry.title)).toEqual(["Allow real MOUSE input on https://vault.example.test?"]);
	});

	it("covers hover, double click and the wheel at a point under the same mouse approval", async () => {
		const h = harness();

		await h.run({ verb: "hover", at: [10, 20], trusted: true } as PwExtRequest);
		await h.run({ verb: "dblclick", at: [10, 20], trusted: true } as PwExtRequest);
		await h.run({ verb: "mousewheel", dx: 0, dy: 90, at: [10, 20], trusted: true } as PwExtRequest);

		expect(h.asked).toHaveLength(1);
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toContain("mouseWheel");
	});

	it.each([[[900, 10]], [[10, 700]], [[800, 600]]])("refuses a point outside the top viewport %j and sends nothing", async (at) => {
		const h = harness();

		const answer = await h.run({ verb: "click", at, trusted: true } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("outside the top viewport");
		expect(h.log()).toEqual([]);
	});

	it("refuses a point over an iframe", async () => {
		const h = harness({ point: { vw: 800, vh: 600, desc: "iframe#f", overFrame: true } });

		const answer = await h.run({ verb: "click", at: [10, 10], trusted: true } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("over an iframe");
		expect(h.log()).toEqual([]);
	});

	it("stops when the tab leaves the group, as every trusted action does", async () => {
		const h = harness();
		h.fake.state.onDebugger = (entry) => {
			if (entry.call === "attach") (h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
		};

		const answer = await h.run({ verb: "click", at: [10, 10], trusted: true } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(h.log().map((entry) => entry.call)).toEqual(["attach", "detach"]);
	});
});

describe("pw --ext trusted input at a position on a PHI site", () => {
	it("is refused before the page names the element under the point", async () => {
		const h = harness();

		const answer = await h.run({ verb: "click", at: [371, 122], trusted: true, phiSites: ["https://vault.example.test"] } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(h.injected.filter((entry) => entry.func === "pwExtPointInfo")).toEqual([]);
	});
});

describe("pw --ext pick with real input", () => {
	it("opens the list with the page, then clicks the option with real input after the mouse approval", async () => {
		const h = harness();

		const answer = await h.run({ verb: "pick", target: "e4", value: "Shared-Dev-IT", trusted: true });

		expect(answer.ok ? "" : answer.error).toBe("");
		expect(h.asked.map((entry) => entry.title)).toEqual(["Allow real MOUSE input on https://vault.example.test?"]);
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
		expect(h.injected.find((entry) => entry.func === "pwExtTrustedProbe")?.args[0]).toBe("e57");
	});

	it("aims the real click at the option in the same iframe", async () => {
		const h = harness({ withFrames: true });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "pick", target: "f1e4", value: "Shared-Dev-IT", trusted: true });

		expect(answer.ok).toBe(true);
		expect(h.injected.find((entry) => entry.func === "pwExtTrustedProbe")?.args[0]).toBe("e57");
		expect(h.asked.at(-1)?.title).toBe("Allow real MOUSE input on https://panel.example.test?");
	});

	it.each(DENY_REASON_CASES)("ends the refusal for $name", async ({ reason, suffix }) => {
		const h = harness({ answer: "deny", ...withDenyReason(reason) });
		const base =
			"Real mouse input on https://vault.example.test was not allowed; nothing was sent. Ask the person, then run the command again.";

		const answer = await h.run({ verb: "pick", target: "e4", value: "Work", trusted: true });

		expect(JSON.stringify(answer)).toContain(`${JSON.stringify(`${base}${suffix}`).slice(1, -1)}"`);
		expect(h.asked[0]?.denyText).toBe(base);
	});

	it("sends nothing when the person denies", async () => {
		const h = harness({ answer: "deny" });

		const answer = await h.run({ verb: "pick", target: "e4", value: "Work", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.log()).toEqual([]);
	});
});

describe("pw --ext trusted input", () => {
	it("uses no debugger without the flag", async () => {
		const h = harness();

		expect((await h.run({ verb: "click", target: "e1" })).ok).toBe(true);

		expect(h.log()).toEqual([]);
		expect(h.asked).toEqual([]);
	});

	it("asks first, and a denial attaches nothing and sends nothing", async () => {
		const h = harness({ answer: "deny" });

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toBe(
			"Real mouse input on https://vault.example.test was not allowed; nothing was sent. Ask the person, then run the command again.",
		);
		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.title).toBe("Allow real MOUSE input on https://vault.example.test?");
		expect(h.asked[0]?.lines.join("\n")).toContain("Session: session-1");
		expect(h.asked[0]?.lines.join("\n")).toContain("Tab group:");
		expect(h.asked[0]?.lines.join("\n")).toContain("debugger is attached");
		expect(h.log()).toEqual([]);
		expect(h.injected.some((entry) => entry.func === "pwExtTrustedProbe")).toBe(false);
	});

	it("after an allow, attaches, sends the exact click sequence at the element center, and detaches", async () => {
		const h = harness();

		const text = textOf(await h.run(CLICK));

		expect(text).toContain("clicked <button> with real input");
		expect(h.log().map((entry) => entry.call)).toEqual(["attach", "sendCommand", "sendCommand", "sendCommand", "detach"]);
		expect(h.log().slice(1, 4).map((entry) => [entry.method, (entry.params as { type: string; x: number; y: number }).type, (entry.params as { x: number }).x, (entry.params as { y: number }).y])).toEqual([
			["Input.dispatchMouseEvent", "mouseMoved", 100, 50],
			["Input.dispatchMouseEvent", "mousePressed", 100, 50],
			["Input.dispatchMouseEvent", "mouseReleased", 100, 50],
		]);
		expect((h.log()[2]?.params as { clickCount: number }).clickCount).toBe(1);
	});

	it("asks once per site and session, then not again; trusted --off makes it ask again", async () => {
		const h = harness();

		await h.run(CLICK);
		await h.run(CLICK);
		expect(h.asked).toHaveLength(1);

		expect((await h.run({ verb: "trusted", off: true })).ok).toBe(true);
		await h.run(CLICK);
		expect(h.asked).toHaveLength(2);
	});

	it("unmask --off ends the trusted approvals of the group too", async () => {
		const h = harness();
		await h.run(CLICK);
		await h.run({ verb: "unmask", off: true });

		await h.run(CLICK);

		expect(h.asked.filter((entry) => entry.title.startsWith("Allow real MOUSE"))).toHaveLength(2);
	});

	it("one mouse approval covers click, double click, hover and wheel", async () => {
		const h = harness();

		await h.run(CLICK);
		await h.run({ verb: "dblclick", target: "e1", trusted: true });
		await h.run({ verb: "hover", target: "e1", trusted: true });
		await h.run({ verb: "mousewheel", dx: 0, dy: 120, trusted: true });

		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.title).toBe("Allow real MOUSE input on https://vault.example.test?");
	});

	it("keyboard input asks separately, once for type and press together", async () => {
		const h = harness();

		await h.run(CLICK);
		await h.run({ verb: "type", text: "hi", trusted: true });
		await h.run({ verb: "press", key: "Enter", trusted: true });
		await h.run({ verb: "type", text: "again", trusted: true });

		expect(h.asked.map((entry) => entry.title)).toEqual([
			"Allow real MOUSE input on https://vault.example.test?",
			"Allow real KEYBOARD input on https://vault.example.test?",
		]);
	});

	it("names the keyboard when a keyboard approval is denied", async () => {
		const h = harness({ answer: "deny" });

		const answer = await h.run({ verb: "press", key: "Enter", trusted: true });

		expect(answer.ok === false && answer.error).toBe(
			"Real keyboard input on https://vault.example.test was not allowed; nothing was sent. Ask the person, then run the command again.",
		);
		expect(h.log()).toEqual([]);
	});

	it("trusted --off ends both kinds", async () => {
		const h = harness();
		await h.run(CLICK);
		await h.run({ verb: "press", key: "Enter", trusted: true });
		expect(h.asked).toHaveLength(2);

		await h.run({ verb: "trusted", off: true });
		await h.run(CLICK);
		await h.run({ verb: "press", key: "Enter", trusted: true });

		expect(h.asked).toHaveLength(4);
	});

	it("sends a real wheel at the viewport center, or at the element it is aimed at", async () => {
		const h = harness();

		await h.run({ verb: "mousewheel", dx: 0, dy: 240, trusted: true });
		const centered = h.log().filter((entry) => entry.method).map((entry) => entry.params as Record<string, unknown>);
		expect(centered).toMatchObject([
			{ type: "mouseMoved", x: 400, y: 300 },
			{ type: "mouseWheel", x: 400, y: 300, deltaX: 0, deltaY: 240 },
		]);
		h.fake.state.debuggerLog.length = 0;

		await h.run({ verb: "mousewheel", dx: 10, dy: -60, target: "e1", trusted: true });
		const aimed = h.log().filter((entry) => entry.method).map((entry) => entry.params as Record<string, unknown>);
		expect(aimed).toMatchObject([
			{ type: "mouseMoved", x: 100, y: 50 },
			{ type: "mouseWheel", x: 100, y: 50, deltaX: 10, deltaY: -60 },
		]);
	});

	it("refuses a wheel aimed at an element that something covers", async () => {
		const h = harness({ hit: () => ({ error: "something covers the target; nothing was sent." }) });

		const answer = await h.run({ verb: "mousewheel", dx: 0, dy: 1, target: "e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.log()).toEqual([]);
	});

	it("sends a double click, a hover, typed text and a key", async () => {
		const h = harness();

		await h.run({ verb: "dblclick", target: "e1", trusted: true });
		expect(h.methods().filter((m) => m === "Input.dispatchMouseEvent")).toHaveLength(5);
		h.fake.state.debuggerLog.length = 0;

		await h.run({ verb: "hover", target: "e1", trusted: true });
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toEqual(["mouseMoved"]);
		h.fake.state.debuggerLog.length = 0;

		await h.run({ verb: "type", text: "hello", trusted: true });
		expect(h.log().filter((entry) => entry.method)).toEqual([{ call: "sendCommand", method: "Input.insertText", params: { text: "hello" } }]);
		h.fake.state.debuggerLog.length = 0;

		await h.run({ verb: "press", key: "Enter", trusted: true });
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toEqual(["keyDown", "keyUp"]);
	});

	it("refuses an element that is not visible in the viewport and never attaches", async () => {
		const h = harness({ probe: { error: "<button> is not visible in the viewport after scrolling; nothing was sent." } });

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(h.log()).toEqual([]);
	});

	it("refuses a point outside the top viewport even when the frame says it is visible", async () => {
		const h = harness({ withFrames: true, rect: { left: 790, top: 0, vw: 800, vh: 600 } });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.log().some((entry) => entry.call === "attach")).toBe(false);
	});

	it("adds the iframe's offset in the parent, border included, to the element's point", async () => {
		const h = harness({ withFrames: true, probe: { x: 30, y: 40, w: 20, h: 20, vw: 300, vh: 400, label: "<input>" }, rect: { left: 202, top: 123, vw: 800, vh: 600 } });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok ? "" : answer.error).toBe("");
		expect((h.log()[1]?.params as { x: number; y: number })).toMatchObject({ x: 232, y: 163 });
		expect(h.asked.at(-1)?.title).toBe("Allow real MOUSE input on https://panel.example.test?");
	});

	it("refuses when the iframe was re-paired to another element since the snapshot", async () => {
		const iframes = { current: [{ src: "https://panel.example.test/add", w: 300, h: 400 }] };
		const h = harness({ withFrames: true, iframes });
		await h.run({ verb: "snapshot" });
		iframes.current = [{ src: "https://ads.example.test/", w: 300, h: 250 }, { src: "https://panel.example.test/add", w: 300, h: 400 }];
		h.asked.length = 0;

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("moved");
		expect(h.log().some((entry) => entry.call === "attach")).toBe(false);
	});

	it("refuses when something covers the iframe in its parent document, before the debugger attaches", async () => {
		const h = harness({ withFrames: true, iframeHit: () => ({ error: "something covers the target; nothing was sent." }) });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("something covers the target");
		expect(h.log()).toEqual([]);
		const call = h.injected.find((entry) => entry.func === "pwExtHitTestIframe");
		expect(call?.args[0]).toBe(0);
		expect(typeof call?.args[1]).toBe("number");
		expect(typeof call?.args[2]).toBe("number");
	});

	it("refuses a transformed iframe and sends nothing", async () => {
		const h = harness({ withFrames: true, rect: { error: "The iframe is scaled by a CSS transform." } });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.log()).toEqual([]);
	});

	it("sends nothing when something covers the target, before the debugger attaches", async () => {
		const h = harness({ hit: () => ({ error: "something covers the target; nothing was sent." }) });

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("something covers the target");
		expect(h.log()).toEqual([]);
	});

	it("does not press when a cover appears after the move, and detaches", async () => {
		let tests = 0;
		const h = harness({ hit: () => (++tests <= 2 ? { ok: true } : { error: "something covers the target; nothing was sent." }) });

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(h.methods()).toEqual(["attach", "Input.dispatchMouseEvent", "detach"]);
		expect((h.log()[1]?.params as { type: string }).type).toBe("mouseMoved");
	});

	it("keeps frame approvals apart from page approvals", async () => {
		const h = harness({ withFrames: true });
		await h.run({ verb: "snapshot" });

		await h.run(CLICK);
		await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(h.asked.map((entry) => entry.origin)).toEqual(["https://vault.example.test", "https://panel.example.test"]);
	});

	it("refuses a frame on a protected site, with no attach", async () => {
		const h = harness({ withFrames: true });
		await h.run({ verb: "snapshot" });
		h.asked.length = 0;

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true, phiSites: ["https://panel.example.test"] } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("protected site");
		expect(h.log()).toEqual([]);
	});

	it("stops, and detaches, when the tab leaves the group between the approval and a dispatch", async () => {
		const h = harness();
		h.fake.state.onDebugger = (entry) => {
			if (entry.call === "attach") (h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
		};

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(h.log().map((entry) => entry.call)).toEqual(["attach", "detach"]);
	});

	it("does not dispatch after a cancel, and detaches", async () => {
		const controller = new AbortController();
		const h = harness({ controller });
		h.fake.state.onDebugger = (entry) => {
			if (entry.call === "attach") controller.abort();
		};

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(h.log().map((entry) => entry.call)).toEqual(["attach", "detach"]);
	});

	it("detaches when the browser refuses a command", async () => {
		const h = harness();
		h.fake.raw.debugger.sendCommand.mockImplementationOnce(async () => {
			throw new Error("Cannot access a chrome:// URL");
		});

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(h.log().at(-1)?.call).toBe("detach");
	});

	it.each([
		"Cannot access a chrome-extension:// URL of different extension",
		"Cannot attach to this target: different extension",
	])("explains plainly that another extension's frame blocks the attach (%s), and leaves no state", async (message) => {
		const h = harness();
		h.fake.raw.debugger.attach.mockImplementationOnce(async () => {
			throw new Error(message);
		});

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toBe(
			"Another extension shows a frame on this page (for example a password manager's save prompt). Chrome blocks real input while it is open. Close it in the browser, then run the command again. Nothing was sent.",
		);
		expect(h.log().filter((entry) => entry.method)).toEqual([]);
		expect(h.log().at(-1)?.call).toBe("detach");
	});

	it("says so plainly when the browser offers no debugger", async () => {
		const h = harness();
		delete (h.fake.api as { debugger?: unknown }).debugger;

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("debugger API");
	});
});

describe("pw --ext trusted keys follow the focus", () => {
	const intoPanel = (documentId: string | undefined) => (documentId === "D5" ? { inner: null } : { inner: 0 });

	it("asks for the iframe that holds the focus, not the top page, before typing", async () => {
		const h = harness({ withFrames: true, focus: intoPanel });

		const answer = await h.run({ verb: "type", text: "hi", trusted: true });

		expect(answer.ok ? "" : answer.error).toBe("");
		expect(h.asked.map((entry) => entry.title)).toEqual(["Allow real KEYBOARD input on https://panel.example.test?"]);
		expect(h.methods()).toEqual(["attach", "Input.insertText", "detach"]);
	});

	it("refuses to press a key when the focused iframe is on a protected site", async () => {
		const h = harness({ withFrames: true, focus: intoPanel });

		const answer = await h.run({ verb: "press", key: "Enter", trusted: true, phiSites: ["https://panel.example.test"] } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("protected site");
		expect(h.log()).toEqual([]);
		expect(h.asked).toEqual([]);
	});

	it("refuses when the focused frame cannot be resolved", async () => {
		const h = harness({ withFrames: true, focus: () => ({ error: "The focus is in an object or embed element, so pw --ext cannot tell which page gets the keys; nothing was sent." }) });

		const answer = await h.run({ verb: "type", text: "hi", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("object or embed");
		expect(h.log()).toEqual([]);
	});

	it("stops the second key step when the focus moves into an iframe after the first", async () => {
		const h = harness({ withFrames: true, focus: (documentId, n) => (documentId === undefined && n >= 4 ? { inner: 0 } : { inner: null }) });

		const answer = await h.run({ verb: "type", text: "hi", submit: true, trusted: true } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(h.methods()).toEqual(["attach", "Input.insertText", "detach"]);
	});
});

describe("pw --ext trusted pointer input and embedded documents", () => {
	it("refuses an untargeted wheel whose point is over an iframe", async () => {
		const h = harness({ point: { vw: 800, vh: 600, desc: "iframe#f", overFrame: true } });

		const answer = await h.run({ verb: "mousewheel", dx: 0, dy: 100, trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("over an iframe");
		expect(h.log()).toEqual([]);
	});

	it("stops --at hover when an iframe appears under the point after the first check", async () => {
		const h = harness({ point: (n) => ({ vw: 800, vh: 600, desc: n > 3 ? "iframe#late" : "div#menu", overFrame: n > 3 }) });

		const answer = await h.run({ verb: "mousewheel", dx: 0, dy: 50, at: [10, 10], trusted: true } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(h.methods()).toEqual(["attach", "Input.dispatchMouseEvent", "detach"]);
	});

	it("does not send the second press of a double click when a cover appears after the first", async () => {
		let tests = 0;
		const h = harness({ hit: () => (++tests <= 3 ? { ok: true } : { error: "something covers the target; nothing was sent." }) });

		const answer = await h.run({ verb: "dblclick", target: "e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string; clickCount?: number }).type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
		expect(h.log().at(-1)?.call).toBe("detach");
	});
});

describe("pw --ext trusted input into frames that redirected", () => {
	it("refuses a frame whose pairing a redirect could swap with an equal-sized sibling", async () => {
		const h = harness({ withFrames: true });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault", documentId: "D0" },
			{ frameId: 5, parentFrameId: TOP, url: "https://b.example.test/", documentId: "D5" },
			{ frameId: 6, parentFrameId: TOP, url: "https://a.example.test/", documentId: "D6" },
		];
		const inner = h.fake.state.script;
		h.fake.state.script = (details: unknown) => {
			const call = details as { func: { name: string } };
			if (call.func.name !== "pwExtFrameProbe") return inner(details);
			const documentId = (details as { target: { documentIds?: string[] } }).target.documentIds?.[0];
			return documentId === undefined || documentId === "D0"
				? { w: 800, h: 600, iframes: [{ src: "https://a.example.test/", w: 300, h: 250 }, { src: "https://b.example.test/", w: 300, h: 250 }] }
				: { w: 300, h: 250, iframes: [] };
		};
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("cannot be told apart");
		expect(h.log().some((entry) => entry.call === "attach")).toBe(false);
	});
});

describe("pw --ext trusted input checks late and never leaves a press open", () => {
	const intoPanel = (documentId: string | undefined) => (documentId === "D5" ? { inner: null } : { inner: 0 });

	it("checks the focus after the debugger attached and before the first command", async () => {
		let order: (string | undefined)[] = [];
		const logged: { current: () => (string | undefined)[] } = { current: () => [] };
		const h = harness({
			focus: (documentId) => {
				if (documentId === undefined) order = logged.current();
				return { inner: null };
			},
		});
		logged.current = () => h.log().map((entry) => entry.call);

		await h.run({ verb: "type", text: "hi", trusted: true });

		expect(order).toEqual(["attach"]);
	});

	it("releases a pressed button when the tab leaves the group after the press, and says part was sent", async () => {
		const h = harness();
		h.fake.state.onDebugger = () => {
			if ((h.log().at(-1)?.params as { type?: string } | undefined)?.type === "mousePressed") (h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
		};

		const answer = await h.run(CLICK);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).not.toContain("nothing was sent");
		expect(answer.ok === false && answer.error).toContain("released");
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
		expect(h.log().at(-1)?.call).toBe("detach");
	});

	it("does not stop between a press and its release when a cover appears", async () => {
		let tests = 0;
		const h = harness({ hit: () => (++tests <= 2 ? { ok: true } : { error: "something covers the target; nothing was sent." }) });

		await h.run(CLICK);

		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string }).type)).toEqual(["mouseMoved"]);
	});

	it("releases a held modifier when the focus moves before the key", async () => {
		const h = harness({ withFrames: true, focus: (documentId, n) => (documentId === undefined && n >= 4 ? { inner: 0 } : { inner: null }) });

		const answer = await h.run({ verb: "press", key: "Control+a", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).not.toContain("nothing was sent");
		expect(h.log().filter((entry) => entry.method).map((entry) => (entry.params as { type: string; key: string }).type + ":" + (entry.params as { key: string }).key)).toEqual([
			"keyDown:Control",
			"keyUp:Control",
		]);
	});

	it("refuses keys when the frame list is shorter than the iframe elements the parent reports", async () => {
		const iframes = { current: [{ src: "https://panel.example.test/add", w: 300, h: 400 }, { src: "https://hidden.example.test/", w: 300, h: 400 }] };
		const h = harness({ withFrames: true, iframes, focus: intoPanel });

		const answer = await h.run({ verb: "type", text: "hi", trusted: true });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("incomplete");
		expect(h.log()).toEqual([]);
	});

	it("does not inject into a protected ancestor while following the focus", async () => {
		const h = harness({ withFrames: true, focus: (documentId) => (documentId === "D9" ? { inner: null } : { inner: 0 }) });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault", documentId: "D0" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/add", documentId: "D5" },
			{ frameId: 9, parentFrameId: PANEL, url: "https://nested.other.test/", documentId: "D9" },
		];
		const inner = h.fake.state.script;
		h.fake.state.script = (details: unknown) => {
			const call = details as { func: { name: string }; target: { documentIds?: string[] } };
			if (call.func.name === "pwExtFrameProbe" && call.target.documentIds?.[0] === "D5") return { w: 300, h: 400, iframes: [{ src: "https://nested.other.test/", w: 100, h: 100 }] };
			if (call.func.name === "pwExtFrameProbe" && call.target.documentIds?.[0] === "D9") return { w: 100, h: 100, iframes: [] };
			return inner(details);
		};

		const answer = await h.run({ verb: "type", text: "hi", trusted: true, phiSites: ["https://panel.example.test"] } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(h.log()).toEqual([]);
		expect(h.injected.filter((entry) => (entry.target as { documentIds?: string[] }).documentIds?.[0] === "D5")).toEqual([]);
	});

	it("sends nothing when the tab leaves the group while the last focus check runs", async () => {
		const h = harness({
			focus: (documentId, n) => {
				if (documentId === undefined && n >= 3) (h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
				return { inner: null };
			},
		});

		const answer = await h.run({ verb: "type", text: "hi", trusted: true });

		expect(answer.ok).toBe(false);
		expect(h.methods()).toEqual(["attach", "detach"]);
	});
});
