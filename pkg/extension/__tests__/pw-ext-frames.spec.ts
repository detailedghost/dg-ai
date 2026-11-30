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

function harness(options: { frames?: boolean } = {}) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: "https://vault.example.test/vault", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	if (options.frames !== false)
		fake.state.frames = [
			{ frameId: NESTED, parentFrameId: PANEL, url: "https://nested.example.test/" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/" },
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		];
	const calls: Call[] = [];
	fake.state.script = (details) => {
		const { target, args, func } = details as { target: { frameIds?: number[] }; args: [Call["action"], unknown]; func: { name: string } };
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
		if (action.kind === "snapshot") return { tree: TREES[frameId ?? TOP], text: `text of ${frameId ?? TOP}` };
		if (action.kind === "fill" || action.kind === "click") return { detail: `${action.kind} ${action.target}` };
		if (action.kind === "count") return { detail: `${action.target} matches 1 element` };
		return { error: "unexpected" };
	};
	const lock = createLock();
	const handler = createPwExtHandler({
		browserApi: fake.api,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		approvals: { request: async () => "allow", ask: async () => ({ answer: "allow", remember: false }) },
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control: allowAllSites,
	});
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: new AbortController().signal,
			progress: () => undefined,
			context: { sessionId: SESSION, agentIdentity: "claude" },
		} as never);
	return { run, calls, fake };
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
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ kind: "fill", target: "e1" }), expectUrl: undefined }]);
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
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ target: "e1" }), expectUrl: undefined }]);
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
