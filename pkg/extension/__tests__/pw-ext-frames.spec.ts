import { describe, expect, it } from "bun:test";
import type { PwExtRequest } from "@dg/common";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import type { SessionControl } from "@/lib/background/session-control";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const TOP = 0;
const PANEL = 5;
const NESTED = 9;

const allowAllSites: SessionControl = {
	allowed: async () => true,
	allow: async () => undefined,
	valuesAllowed: async () => false,
	allowValues: async () => undefined,
	stopped: async () => false,
	stoppedIds: async () => [],
	releaseGone: async () => undefined,
	stop: async () => undefined,
	forget: async () => undefined,
};

type Call = { frameId: number | undefined; action: { kind: string; target?: string; refPrefix?: string }; expectUrl: unknown };

const TREES: Record<number, string> = {
	[TOP]: '- button "Top" [ref=e1]\n- iframe "Panel" [frame=0]',
	[PANEL]: '- textbox "Name" [ref=f1e1]\n- iframe [frame=0]',
	[NESTED]: '- button "Save" [ref=f2e1]',
};

type Probes = Record<number, { w: number; h: number; iframes: { src: string; w: number; h: number }[] }>;

function harness(
	options: {
		frames?: boolean;
		answer?: "allow" | "deny";
		trees?: Record<number, string>;
		probes?: Probes;
		allowed?: (siteKey: string) => boolean;
	} = {},
) {
	const asked: { title: string; origin: string; lines: string[] }[] = [];
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: "https://vault.example.test/vault", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	if (options.frames !== false)
		fake.state.frames = [
			{ frameId: NESTED, parentFrameId: PANEL, url: "https://nested.other.test/" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/" },
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		];
	const calls: Call[] = [];
	const seen: { frameId: number | undefined; unmasked: unknown; kind: string; until?: unknown }[] = [];
	fake.state.script = (details) => {
		const { target, args, func } = details as { target: { frameIds?: number[] }; args: [Call["action"], unknown]; func: { name: string } };
		if (func.name === "pwExtFrameProbe") return options.probes?.[target.frameIds?.[0] ?? TOP];
		if (func.name !== "pwExtPageAction") {
			if (func.name === "pwExtPointerAction" || func.name === "pwExtInputAction") {
				const [{ target: ref }] = args as unknown as [{ target?: string }];
				calls.push({ frameId: target.frameIds?.[0], action: { kind: func.name, target: ref }, expectUrl: args[1] });
				return { detail: "done" };
			}
			return undefined;
		}
		const frameId = target.frameIds?.[0];
		const [action, expectUrl] = args;
		calls.push({ frameId, action, expectUrl });
		seen.push({ frameId, unmasked: (args as unknown[])[2], kind: action.kind, until: (action as { until?: unknown }).until });
		if (action.kind === "snapshot") return { tree: (options.trees ?? TREES)[frameId ?? TOP], text: `text of ${frameId ?? TOP}` };
		if (action.kind === "fill" && (action as { secret?: boolean }).secret) {
			return (args as unknown[])[2] ? { detail: "filled" } : { error: "needs unmask" };
		}
		if (action.kind === "fill" || action.kind === "click") return { detail: `${action.kind} ${action.target}` };
		if (action.kind === "count") return { detail: `${action.target} matches 1 element` };
		return { error: "unexpected" };
	};
	const lock = createLock();
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		approvals: {
			request: async (request: { title: string; origin: string; lines: string[] }) => {
				asked.push(request);
				return options.answer ?? "allow";
			},
			ask: async () => ({ answer: "allow", remember: false }),
		},
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control: { ...allowAllSites, allowed: async (_id: string, key: string) => options.allowed?.(key) ?? true },
	});
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { run, calls, fake, asked, seen };
}

const textOf = (answer: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => {
	if (!answer.ok) throw new Error(answer.error);
	return answer.data.text as string;
};

describe("pw --ext iframes", () => {
	it("lists nested iframe content under its frame with f<N>e<M> refs", async () => {
		const h = harness();
		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain(
			[
				'- button "Top" [ref=e1]',
				'- iframe "Panel":',
				'  - textbox "Name" [ref=f1e1]',
				"  - iframe:",
				'    - button "Save" [ref=f2e1]',
			].join("\n"),
		);
		expect(text).not.toContain("[frame=");
		expect(h.calls.map((call) => [call.frameId, call.action.refPrefix])).toEqual([
			[undefined, undefined],
			[PANEL, "f1"],
			[NESTED, "f2"],
		]);
	});

	it("fills an element in an iframe through its frame ref", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "fill", target: "f1e1", value: "Mail" });

		expect(answer.ok).toBe(true);
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ kind: "fill", target: "e1" }), expectUrl: null }]);
	});

	it("clicks and counts in a nested iframe through its frame ref", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		expect((await h.run({ verb: "click", target: "f2e1" })).ok).toBe(true);
		expect((await h.run({ verb: "count", target: "f2e1" })).ok).toBe(true);
		expect(h.calls.map((call) => [call.frameId, call.action.kind, call.action.target])).toEqual([
			[NESTED, "click", "e1"],
			[NESTED, "count", "e1"],
		]);
	});

	it("keeps the top-document ref on the top frame", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		await h.run({ verb: "click", target: "e1" });

		expect(h.fake.raw.scripting.executeScript.mock.calls.at(-1)?.[0]).toMatchObject({ target: { tabId: TAB } });
		expect(h.calls).toEqual([{ frameId: undefined, action: expect.objectContaining({ kind: "click", target: "e1" }), expectUrl: "https://vault.example.test/vault" }]);
	});

	it("refuses a frame ref that no snapshot produced", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "click", target: "f7e1" });

		expect(answer).toEqual({ ok: false, error: "Ref f7e1 not found. Run dg pw --ext snapshot again." });
		expect(h.calls).toEqual([]);
	});

	it("reports the frame ref when the frame is gone", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.fake.raw.scripting.executeScript.mockImplementationOnce(async () => {
			throw new Error("Frame with ID 5 was removed.");
		});

		const answer = await h.run({ verb: "click", target: "f1e1" });

		expect(answer).toEqual({ ok: false, error: "Ref f1e1 not found. Run dg pw --ext snapshot again." });
	});

	it("snapshots only the top frame when the browser lists no frames", async () => {
		const h = harness({ frames: false });
		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(h.calls).toHaveLength(1);
		expect(text).toContain('- iframe "Panel"');
		expect(text).not.toContain("[frame=");
	});
});

describe("pw --ext pointer and input verbs in an iframe", () => {
	it.each(["hover", "dblclick", "check", "uncheck"] as const)("sends %s to the frame of its ref", async (verb) => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb, target: "f1e1" });

		expect(answer.ok).toBe(true);
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ target: "e1" }), expectUrl: null }]);
	});

	it("refuses a frame ref no snapshot produced", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });

		expect(await h.run({ verb: "hover", target: "f4e1" })).toEqual({
			ok: false,
			error: "Ref f4e1 not found. Run dg pw --ext snapshot again.",
		});
	});

	it("refuses to drag across frames", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });

		expect(await h.run({ verb: "drag", target: "f1e1", to: "e1" })).toEqual({
			ok: false,
			error: "pw --ext drag does not take refs inside an iframe.",
		});
	});
});

describe("pw --ext eval", () => {
	it("runs an expression in the agent tab", async () => {
		const h = harness();
		h.fake.state.script = () => ({ ok: true, text: "2" });

		expect(textOf(await h.run({ verb: "eval", expression: "1 + 1" }))).toContain("2");
	});
});

const PASSWORD = { verb: "fill", target: "f1e1", value: "hunter2-secret", secret: true } as const;

describe("pw --ext frame trust", () => {
	it("does not read a frame on a protected site and marks it", async () => {
		const h = harness();
		const text = textOf(await h.run({ verb: "snapshot", phiSites: ["https://panel.example.test"] } as PwExtRequest));

		expect(h.calls.filter((call) => call.frameId === PANEL || call.frameId === NESTED)).toEqual([]);
		expect(text).toContain('- iframe "Panel" [not read: protected site]');
		expect(text).not.toContain("text of 5");
		expect(text).not.toContain("Name");
	});

	it("does not read a frame whose site this session has not allowed", async () => {
		const h = harness({ allowed: (key) => !key.includes("other.test") });
		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(h.calls.some((call) => call.frameId === NESTED)).toBe(false);
		expect(text).toContain("[not read: site not allowed for this session]");
		expect(text).toContain('- textbox "Name" [ref=f1e1]');
	});

	it("keeps text of frames whose iframe the parent hid out of the answer", async () => {
		const h = harness({ trees: { ...TREES, [TOP]: '- button "Top" [ref=e1]' } });
		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain("text of 0");
		expect(text).not.toContain("text of 5");
		expect(text).not.toContain("text of 9");
	});

	it("pairs reordered sibling frames with their iframe elements by url and size", async () => {
		const h = harness({
			trees: {
				[TOP]: '- iframe "A" [frame=0]\n- iframe "B" [frame=1]',
				6: '- button "In b" [ref=f1e1]',
				7: '- button "In a" [ref=f2e1]',
			},
			probes: {
				[TOP]: {
					w: 1000,
					h: 800,
					iframes: [
						{ src: "https://a.example.test/x", w: 300, h: 200 },
						{ src: "https://b.example.test/y", w: 400, h: 100 },
					],
				},
				6: { w: 400, h: 100, iframes: [] },
				7: { w: 300, h: 200, iframes: [] },
			},
		});
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: 6, parentFrameId: TOP, url: "https://b.example.test/y?q=1" },
			{ frameId: 7, parentFrameId: TOP, url: "https://a.example.test/x" },
		];
		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain(['- iframe "A":', '  - button "In a" [ref=f2e1]', '- iframe "B":', '  - button "In b" [ref=f1e1]'].join("\n"));
	});

	it("asks for the frame origin before a password fill and does not fill when denied", async () => {
		const h = harness({ answer: "deny" });
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run(PASSWORD);

		expect(answer.ok).toBe(false);
		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.origin).toBe("https://panel.example.test");
		expect(h.asked[0]?.lines.join("\n")).toContain("Iframe: https://panel.example.test");
		expect(h.asked[0]?.lines.join("\n")).toContain("Top page: https://vault.example.test");
		expect(h.calls).toEqual([]);
		expect(JSON.stringify([answer, h.asked])).not.toContain("hunter2");
	});

	it("fills after the person allows the frame origin, then needs no new ask", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;

		expect((await h.run(PASSWORD)).ok).toBe(true);
		expect((await h.run(PASSWORD)).ok).toBe(true);

		expect(h.asked).toHaveLength(1);
		const fills = h.seen.filter((entry) => entry.kind === "fill");
		expect(fills).toEqual([
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number) },
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number) },
		]);
	});

	it("does not let a top-page grant unmask the iframe, nor the frame grant the top page", async () => {
		const h = harness();
		expect((await h.run({ verb: "unmask", minutes: 15 })).ok).toBe(true);
		expect(h.asked.map((entry) => entry.origin)).toEqual(["https://vault.example.test"]);
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;

		expect((await h.run(PASSWORD)).ok).toBe(true);

		expect(h.asked.map((entry) => entry.origin)).toEqual(["https://vault.example.test", "https://panel.example.test"]);
		const h2 = harness();
		await h2.run({ verb: "snapshot" });
		await h2.run(PASSWORD);
		h2.seen.length = 0;
		await h2.run({ verb: "fill", target: "e1", value: "hunter2-secret", secret: true });
		expect(h2.seen.find((entry) => entry.kind === "fill")).toMatchObject({ frameId: undefined, unmasked: false });
	});
});

describe("fake scripting API", () => {
	it("rejects arguments Chromium cannot serialize", async () => {
		const h = harness();
		const run = (args: unknown[]) => h.fake.api.scripting.executeScript({ target: { tabId: TAB }, func: (() => 1) as never, args } as never);

		await expect(run([undefined])).rejects.toThrow("unserializable");
		await expect(run([() => 1])).rejects.toThrow("unserializable");
		await expect(run([null, "x", 1, [null]])).resolves.toBeDefined();
	});
});
