import { describe, expect, it } from "bun:test";
import type { PwExtRequest } from "@dg/common";
import type { ApprovalRequest } from "@/lib/background/approval";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { matchIframes } from "@/lib/background/frames";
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
const NESTED = 9;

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
		denyReason?: string;
		trees?: Record<number, string>;
		probes?: Probes;
		allowed?: (siteKey: string) => boolean;
		controller?: AbortController;
		onAsk?: () => void;
		credentials?: Record<string, string>;
		fillSites?: Record<string, string[]>;
		tabUrl?: string;
		countDetail?: string;
		topSnapshotError?: { on: boolean };
		afterFrameSnapshot?: () => void;
		clock?: { now: number };
		countError?: { error: string; after?: () => void };
		onRead?: () => Promise<void>;
		onFetch?: () => void;
		onProbe?: () => Promise<void>;
		phiMarked?: (url: string) => boolean;
		pageEcho?: boolean;
		frameList?: { frameId: number; parentFrameId: number; url?: string; documentId?: string }[];
		onPhiCheck?: (url: string, pass: unknown) => void;
	} = {},
) {
	const asked: ApprovalRequest[] = [];
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: options.tabUrl ?? "https://vault.example.test/vault", active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	const fetchedAssets: string[] = [];
	const reads: string[] = [];
	const probeCalls: { frameId: number | undefined; args: unknown[] }[] = [];
	const checks: string[] = [];
	if (options.frameList) fake.state.frames = options.frameList;
	else if (options.frames !== false)
		fake.state.frames = [
			{ frameId: NESTED, parentFrameId: PANEL, url: "https://nested.other.test/" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/" },
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		];
	const calls: Call[] = [];
	const seen: { frameId: number | undefined; unmasked: unknown; kind: string; until?: unknown; value?: unknown }[] = [];
	fake.state.script = (details) => {
		const raw = details as { target: { frameIds?: number[]; documentIds?: string[] }; args: [Call["action"], unknown]; func: { name: string } };
		const { args, func } = raw;
		const byDocument = fake.state.frames?.find((entry) => entry.documentId !== undefined && entry.documentId === raw.target.documentIds?.[0]);
		const target = { frameIds: raw.target.frameIds ?? (byDocument ? [byDocument.frameId] : undefined) };
		if (func.name === "pwExtFrameProbe") {
			probeCalls.push({ frameId: target.frameIds?.[0], args });
			return Promise.resolve(options.onProbe?.()).then(() => options.probes?.[target.frameIds?.[0] ?? TOP]);
		}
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
		seen.push({ frameId, unmasked: (args as unknown[])[2], kind: action.kind, until: (action as { until?: unknown }).until, value: (action as { value?: unknown }).value });
		if (action.kind === "snapshot" && frameId === undefined && options.topSnapshotError?.on) return { error: "boom" };
		if (action.kind === "snapshot" && frameId !== undefined) options.afterFrameSnapshot?.();
		if (action.kind === "snapshot") return { tree: (options.trees ?? TREES)[frameId ?? TOP], text: `text of ${frameId ?? TOP}` };
		if (action.kind === "fill" && (action as { secret?: boolean }).secret) {
			if (options.pageEcho) return { error: `page refused ${(action as { value?: string }).value}` };
			return (args as unknown[])[2] ? { detail: "filled" } : { error: "needs unmask" };
		}
		if (action.kind === "fill" || action.kind === "click" || action.kind === "pick") return { detail: `${action.kind} ${action.target}` };
		if (action.kind === "count" && options.countError) {
			options.countError.after?.();
			return { error: options.countError.error };
		}
		if (action.kind === "count") return { detail: options.countDetail ?? `${action.target} matches 1 element` };
		return { error: "unexpected" };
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
		now: () => options.clock?.now ?? Date.UTC(2026, 10, 9, 15, 0),
		runningThirdParty: async () => [],
		lock,
		control: { ...allowAllSites, allowed: async (_id: string, key: string) => options.allowed?.(key) ?? true },
		siteAllow: {
			requestSiteAllow: async () => ({ answer: "allow" }),
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, url, pass) => options.onPhiCheck?.(url, pass),
		},
	});
	const run = (request: PwExtRequest) =>
		handler({
			request,
			timeoutMs: 60_000,
			signal: (options.controller ?? new AbortController()).signal,
			progress: () => undefined,
			context: {
				sessionId: SESSION,
				agentIdentity: "claude",
				fetchAsset: async (id: string) => {
					fetchedAssets.push(id);
					options.onFetch?.();
					return new Blob(["x"]);
				},
				deleteAsset: async () => undefined,
				readCredential: async (request: { name: string; site: string; check?: true }) => {
					const { name, site } = request;
					const value = options.credentials?.[name];
					if (value === undefined) throw new Error(`No stored credential named ${name}.`);
					const bound = name.split("/")[1] as string;
					if (site !== bound && !(options.fillSites?.[name] ?? []).includes(site))
						throw new Error(`${name} is for ${bound} and may not be filled into ${site}.`);
					if (request.check) {
						checks.push(name);
						return undefined;
					}
					reads.push(name);
					await options.onRead?.();
					return value;
				},

			},
		} as never);
	return { run, calls, fake, asked, seen, fetchedAssets, reads, checks, probeCalls };
}

const textOf = (answer: Awaited<ReturnType<ReturnType<typeof harness>["run"]>>) => {
	if (!answer.ok) throw new Error(answer.error);
	return answer.data.text as string;
};

describe("pw --ext iframes", () => {
	it("does not read a frame whose address the browser does not give, nor a blank frame inside it", async () => {
		const h = harness({
			frameList: [
				{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
				{ frameId: PANEL, parentFrameId: TOP },
				{ frameId: NESTED, parentFrameId: PANEL, url: "about:blank" },
			],
		});

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain("[not read: frame address unknown]");
		expect(h.calls.map((call) => call.frameId)).toEqual([undefined]);
	});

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

	it("checks all frames of a snapshot in one PHI pass", async () => {
		const passes: unknown[] = [];
		const h = harness({
			frameList: [
				{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
				...[1, 2, 3, 4].map((frameId) => ({ frameId, parentFrameId: TOP, url: `https://f${frameId}.test/` })),
			],
			onPhiCheck: (url, pass) => void (url.startsWith("https://f") && passes.push(pass)),
		});

		await h.run({ verb: "snapshot" });

		expect(passes[0]).toBeDefined();
		expect(new Set(passes.slice(0, 4)).size).toBe(1);
	});

	it("fills an element in an iframe through its frame ref", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "fill", target: "f1e1", value: "Mail" });

		expect(answer.ok).toBe(true);
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ kind: "fill", target: "e1" }), expectUrl: "https://panel.example.test/" }]);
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
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ target: "e1" }), expectUrl: "https://panel.example.test/" }]);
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

	it.each(DENY_REASON_CASES)("ends the iframe password fill refusal for $name", async ({ reason, suffix }) => {
		const h = harness({ answer: "deny", ...withDenyReason(reason) });
		await h.run({ verb: "snapshot" });

		const answer = await h.run(PASSWORD);

		expect(answer.ok).toBe(false);
		expect(JSON.stringify(answer)).toContain(`${JSON.stringify(`The person did not allow a password fill in this iframe; nothing was filled.${suffix}`).slice(1, -1)}"`);
		expect(h.asked[0]?.denyText).toBe("The person did not allow a password fill in this iframe; nothing was filled.");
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
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number), value: "hunter2-secret" },
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number), value: "hunter2-secret" },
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

const SAME_ORIGIN_FRAMES = [
	{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
	{ frameId: PANEL, parentFrameId: TOP, url: "https://vault.example.test/panel" },
];

describe("pw --ext frame document binding and cancellation", () => {
	it("injects into the validated document and guards on its URL", async () => {
		const h = harness({
			frameList: [
				{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault", documentId: "D0" },
				{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/", documentId: "D5" },
			],
		});
		await h.run({ verb: "snapshot" });
		await h.run({ verb: "click", target: "f1e1" });
		await h.run({ verb: "hover", target: "f1e1" });

		const targets = h.fake.raw.scripting.executeScript.mock.calls.map(([details]) => details as { target: unknown; args: unknown[]; func: { name: string } });
		const frameCalls = targets.filter((call) => JSON.stringify(call.target).includes("D5"));
		expect(frameCalls.length).toBeGreaterThanOrEqual(3);
		for (const call of frameCalls) {
			expect(call.target).toEqual({ tabId: TAB, documentIds: ["D5"] });
			if (call.func.name !== "pwExtFrameProbe") expect(call.args[1]).toBe("https://panel.example.test/");
		}
	});

	it("does not inject a snapshot after the request was canceled while frames were listed", async () => {
		const controller = new AbortController();
		const h = harness({ controller });
		h.fake.raw.webNavigation.getAllFrames.mockImplementationOnce(async () => {
			controller.abort();
			return h.fake.state.frames;
		});

		await h.run({ verb: "snapshot" });

		expect(h.calls).toEqual([]);
	});

	it("does not fill when the site grant is revoked during the approval prompt", async () => {
		const site = { allowed: true };
		const h = harness({ allowed: () => site.allowed, onAsk: () => void (site.allowed = false) });
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run(PASSWORD);

		expect(h.asked).toHaveLength(1);
		expect(answer.ok === false && answer.error).toContain("no longer allowed");
		expect(h.calls.filter((call) => call.action.kind === "fill")).toEqual([]);
	});

	it("does not fill after the request was canceled during the approval prompt", async () => {
		const controller = new AbortController();
		const h = harness({ controller, onAsk: () => controller.abort() });
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run(PASSWORD);

		expect(answer.ok).toBe(false);
		expect(h.calls.filter((call) => call.action.kind === "fill")).toEqual([]);
	});
});

describe("pw --ext frame grants stay apart from the top page", () => {
	it("asks for a same-origin iframe even when the top page holds a grant", async () => {
		const h = harness({ frameList: SAME_ORIGIN_FRAMES });
		await h.run({ verb: "unmask", minutes: 15 });
		await h.run({ verb: "snapshot" });

		await h.run(PASSWORD);

		expect(h.asked.map((entry) => entry.title)).toEqual(["Let the agent see personal data?", "Let the agent fill a password in an iframe?"]);
	});

	it("keeps a same-origin iframe approval from unmasking the top page", async () => {
		const h = harness({ frameList: SAME_ORIGIN_FRAMES });
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);
		h.seen.length = 0;

		await h.run({ verb: "fill", target: "e1", value: "hunter2-secret", secret: true });

		expect(h.seen.find((entry) => entry.kind === "fill")).toMatchObject({ frameId: undefined, unmasked: false });
	});

	it("ends the page grant and every iframe grant on unmask --off", async () => {
		const h = harness();
		await h.run({ verb: "unmask", minutes: 15 });
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);
		expect(h.asked).toHaveLength(2);

		const off = await h.run({ verb: "unmask", off: true });
		expect(off.ok).toBe(true);
		await h.run(PASSWORD);

		expect(h.asked).toHaveLength(3);
	});
});

describe("pw --ext snapshot masking per frame", () => {
	const mail = { ...TREES, [TOP]: '- link "bob@top.test" [ref=e1]\n- iframe "Panel" [frame=0]', [PANEL]: '- link "ada@clinic.test" [ref=f1e1]' };

	it("keeps an approved iframe's addresses visible while the top page stays masked", async () => {
		const h = harness({ trees: mail });
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain("ada@clinic.test");
		expect(text).not.toContain("bob@top.test");
	});

	it("masks an iframe's addresses when only the top page holds a grant", async () => {
		const h = harness({ trees: mail });
		await h.run({ verb: "unmask", minutes: 15 });

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain("bob@top.test");
		expect(text).not.toContain("ada@clinic.test");
	});
});

describe("pw --ext upload into a frame", () => {
	it("refuses an http iframe before it reads the file", async () => {
		const h = harness({
			frameList: [
				{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
				{ frameId: PANEL, parentFrameId: TOP, url: "http://plain.example.test/" },
			],
		});
		await h.run({ verb: "snapshot" });

		const answer = await h.run({
			verb: "upload",
			target: "f1e1",
			assetId: "123e4567-e89b-42d3-a456-426614174000",
			fileName: "a.txt",
			fileSize: 1,
			fileType: "text/plain",
			filePath: "~/a.txt",
		} as PwExtRequest);

		expect(answer).toEqual({ ok: false, error: "pw --ext uploads files only to https pages." });
		expect(h.fetchedAssets).toEqual([]);
	});
});

const SECRET = "correct-horse-battery";
const CREDENTIAL = "pw/example.test/login";
const BY_NAME = { [CREDENTIAL]: SECRET };
const FILL_BY_NAME = { verb: "fill", target: "f1e1", credential: CREDENTIAL } as const;
const everything = (h: ReturnType<typeof harness>, answer: unknown) => JSON.stringify([answer, h.asked]);

describe("pw --ext fill from a stored credential", () => {
	it("asks for the iframe origin, reads the value after the approval, and fills only from the page side", async () => {
		const h = harness({ credentials: BY_NAME, frameList: undefined });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
		];
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;

		const answer = await h.run(FILL_BY_NAME);

		expect(answer.ok).toBe(true);
		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.origin).toBe("https://login.example.test");
		expect(h.asked[0]?.lines.join("\n")).toContain("Top page: https://vault.example.test");
		expect(h.reads).toEqual([CREDENTIAL]);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number), value: SECRET },
		]);
		expect(everything(h, answer)).not.toContain(SECRET);
		expect(JSON.stringify(answer)).toContain("filled");
	});

	it("does not read the value when the person denies the iframe", async () => {
		const h = harness({ credentials: BY_NAME, answer: "deny" });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
		];
		await h.run({ verb: "snapshot" });

		const answer = await h.run(FILL_BY_NAME);

		expect(answer.ok).toBe(false);
		expect(h.reads).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("refuses a credential bound to another site and names both, before any ask or read", async () => {
		const h = harness({ credentials: { "pw/other.test/login": SECRET } });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "fill", target: "f1e1", credential: "pw/other.test/login" });

		expect(answer).toEqual({
			ok: false,
			error: expect.stringContaining("other.test"),
		});
		expect(answer.ok === false && answer.error).toContain("https://panel.example.test");
		expect(h.checks).toEqual([]);
		expect(h.asked).toEqual([]);
		expect(h.reads).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("refuses a top-page fill without a grant and points at unmask, with no read", async () => {
		const h = harness({ credentials: { "pw/example.test/login": SECRET } });
		h.fake.state.frames = SAME_ORIGIN_FRAMES;
		const answer = await h.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("pw --ext unmask");
		expect(h.reads).toEqual([]);
	});

	it("fills the top page once the page grant holds", async () => {
		const h = harness({ credentials: { "pw/example.test/login": SECRET } });
		await h.run({ verb: "unmask", minutes: 15 });
		h.seen.length = 0;

		const answer = await h.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });

		expect(answer.ok).toBe(true);
		expect(h.reads).toEqual(["pw/example.test/login"]);
		expect(h.seen.find((entry) => entry.kind === "fill")).toMatchObject({ frameId: undefined, unmasked: true, value: SECRET });
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("refuses to fill a stored credential into a plain http page, with no ask and no read", async () => {
		const h = harness({ credentials: { "pw/example.test/login": SECRET }, tabUrl: "http://example.test/login", frames: false });
		await h.run({ verb: "unmask", minutes: 15 });
		h.asked.length = 0;

		const answer = await h.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("https");
		expect(h.reads).toEqual([]);
		expect(h.checks).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it.each(["http://localhost:3000/login", "http://127.0.0.1:3000/login"])("still fills a stored credential into the loopback page %s", async (tabUrl) => {
		const name = `pw/${new URL(tabUrl).hostname}/login`;
		const h = harness({ credentials: { [name]: SECRET }, tabUrl, frames: false });
		await h.run({ verb: "unmask", minutes: 15 });

		const answer = await h.run({ verb: "fill", target: "e1", credential: name });

		expect(answer.ok ? "" : answer.error).toBe("");
		expect(h.reads).toEqual([name]);
	});

	it("masks the value in a page error and in a read failure", async () => {
		const echoing = harness({ credentials: BY_NAME, pageEcho: true });
		await echoing.run({ verb: "snapshot" });
		await echoing.run({ verb: "unmask", minutes: 15 });
		const echoed = await echoing.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });
		expect(echoed.ok).toBe(false);
		expect(everything(echoing, echoed)).not.toContain(SECRET);

		const missing = harness({ credentials: {} });
		await missing.run({ verb: "unmask", minutes: 15 });
		const refused = await missing.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });
		expect(refused.ok).toBe(false);
		expect(refused.ok === false && refused.error).toContain("No stored credential");
	});

	it("does not read the value after the request was canceled during the approval", async () => {
		const controller = new AbortController();
		const h = harness({ credentials: BY_NAME, controller, onAsk: () => controller.abort() });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
		];
		await h.run({ verb: "snapshot" });

		const answer = await h.run(FILL_BY_NAME);

		expect(answer.ok).toBe(false);
		expect(h.reads).toEqual([]);
	});
});

describe("pw --ext round 3", () => {
	const FRAMES = [
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
	];

	it.each(["hover", "dblclick", "check", "uncheck"] as const)("refuses %s in a frame on a phiSites site", async (verb) => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb, target: "f1e1", phiSites: ["https://panel.example.test"] } as PwExtRequest);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("protected site");
		expect(h.calls).toEqual([]);
	});

	it("refuses a click in a frame on a phiSites site of a page that is not PHI, and names nothing", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "click", target: "f1e1", phiSites: ["https://panel.example.test"] } as PwExtRequest);

		expect(answer.ok === false && answer.error).toBe("f1e1 is in a frame pw --ext may not use (protected site). Nothing ran.");
		expect(h.calls).toEqual([]);
	});

	it("tells the page of a frame that is not PHI to hide names when the top page is PHI", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		const executeScript = h.fake.raw.scripting.executeScript as unknown as { mock: { calls: [{ args: unknown[] }][] } };
		executeScript.mock.calls.length = 0;

		await h.run({ verb: "click", target: "f1e1", phiSites: ["https://vault.example.test"] } as PwExtRequest);

		const sent = executeScript.mock.calls.map(([details]) => details.args).filter((args) => (args[0] as { kind?: string }).kind === "click");
		expect(sent.map((args) => args[5])).toEqual(["hidden: PHI site"]);
	});

	it("does not fill after the grant ended while the credential was being read", async () => {
		const h = harness({ credentials: BY_NAME });
		h.fake.state.frames = FRAMES;
		await h.run({ verb: "snapshot" });
		const withRevoke = harness({
			credentials: BY_NAME,
			onRead: async () => void (await withRevoke.run({ verb: "unmask", off: true })),
		});
		withRevoke.fake.state.frames = FRAMES;
		await withRevoke.run({ verb: "snapshot" });
		withRevoke.seen.length = 0;

		const answer = await withRevoke.run(FILL_BY_NAME);

		expect(answer.ok).toBe(false);
		expect(withRevoke.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
		expect(everything(withRevoke, answer)).not.toContain(SECRET);
	});

	it("does not fill the top page after its grant ended while the credential was being read", async () => {
		const h = harness({
			credentials: { "pw/example.test/login": SECRET },
			onRead: async () => void (await h.run({ verb: "unmask", off: true })),
		});
		await h.run({ verb: "unmask", minutes: 15 });
		h.seen.length = 0;

		const answer = await h.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });

		expect(answer.ok).toBe(false);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
	});

	it("masks an iframe's addresses when its grant ended while the snapshot was pending", async () => {
		const mail = { ...TREES, [PANEL]: '- link "ada@clinic.test" [ref=f1e1]' };
		const h = harness({
			trees: mail,
			onProbe: async () => void (await h.run({ verb: "unmask", off: true })),
		});
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);
		h.calls.length = 0;

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain('- iframe "Panel":');
		expect(text).not.toContain("ada@clinic.test");
	});
});

describe("pw --ext fill into an extra site the person listed", () => {
	const VAULT = "pw/example.test/vault";
	const LASTPASS_FRAMES = [
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.lastpass.com/vault" },
		{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.lastpass.com/add" },
	];
	const into = { verb: "fill", target: "f1e1", credential: VAULT } as const;
	const listed = () => harness({ credentials: { [VAULT]: SECRET }, fillSites: { [VAULT]: ["lastpass.com"] } });

	it("checks the site, asks naming both sites, then reads and fills", async () => {
		const h = listed();
		h.fake.state.frames = LASTPASS_FRAMES;
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;

		const answer = await h.run(into);

		expect(answer.ok).toBe(true);
		expect(h.checks).toEqual([VAULT]);
		expect(h.reads).toEqual([VAULT]);
		expect(h.asked).toHaveLength(1);
		expect(h.asked[0]?.title).toBe("Fill the password for example.test into lastpass.com?");
		expect(h.asked[0]?.lines.join("\n")).toContain("Password for: example.test");
		expect(h.asked[0]?.lines.join("\n")).toContain("Fill into: lastpass.com");
		expect(h.asked[0]?.lines.join("\n")).toContain("Iframe: https://panel.lastpass.com");
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([
			{ frameId: PANEL, unmasked: true, kind: "fill", until: expect.any(Number), value: SECRET },
		]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("asks again for each fill even while a frame grant holds", async () => {
		const h = listed();
		h.fake.state.frames = LASTPASS_FRAMES;
		await h.run({ verb: "snapshot" });

		await h.run(into);
		await h.run(into);

		expect(h.asked).toHaveLength(2);
	});

	it("does not fill when the person denies", async () => {
		const h = harness({ credentials: { [VAULT]: SECRET }, fillSites: { [VAULT]: ["lastpass.com"] }, answer: "deny" });
		h.fake.state.frames = LASTPASS_FRAMES;
		await h.run({ verb: "snapshot" });

		const answer = await h.run(into);

		expect(answer.ok).toBe(false);
		expect(h.reads).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("refuses a site that is not listed before any ask or value read", async () => {
		const h = harness({ credentials: { [VAULT]: SECRET }, fillSites: { [VAULT]: ["other.org"] } });
		h.fake.state.frames = LASTPASS_FRAMES;
		await h.run({ verb: "snapshot" });

		const answer = await h.run(into);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("lastpass.com");
		expect(h.asked).toEqual([]);
		expect(h.reads).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	const TOP_URL = "https://vault.lastpass.com/vault";
	const topPage = (extra: { harness?: Parameters<typeof harness>[0] } = {}) =>
		harness({ credentials: { [VAULT]: SECRET }, fillSites: { [VAULT]: ["lastpass.com"] }, tabUrl: TOP_URL, ...extra.harness });
	const intoTop = { verb: "fill", target: "e1", credential: VAULT } as const;

	it("fills a top page on a listed extra site after an approval that names both sites, and asks every time", async () => {
		const h = topPage();
		h.fake.state.frames = [{ frameId: TOP, parentFrameId: -1, url: TOP_URL }];
		h.seen.length = 0;

		const first = await h.run(intoTop);
		const second = await h.run(intoTop);

		expect(first.ok && second.ok).toBe(true);
		expect(h.checks).toEqual([VAULT, VAULT]);
		expect(h.reads).toEqual([VAULT, VAULT]);
		expect(h.asked).toHaveLength(2);
		expect(h.asked[0]?.title).toBe("Fill the password for example.test into lastpass.com?");
		expect(h.asked[0]?.lines.join("\n")).toContain("Password for: example.test");
		expect(h.asked[0]?.lines.join("\n")).toContain("Fill into: lastpass.com");
		expect(h.asked[0]?.lines.join("\n")).toContain("Page: https://vault.lastpass.com");
		expect(h.seen.filter((entry) => entry.kind === "fill")[0]).toMatchObject({ frameId: undefined, unmasked: true, value: SECRET });
		expect(everything(h, first)).not.toContain(SECRET);
	});

	it("reads and fills nothing when the site grant is revoked during the extra site approval", async () => {
		const site = { allowed: true };
		const h = topPage({ harness: { allowed: () => site.allowed, onAsk: () => void (site.allowed = false) } });
		h.fake.state.frames = [{ frameId: TOP, parentFrameId: -1, url: TOP_URL }];

		const answer = await h.run(intoTop);

		expect(h.asked).toHaveLength(1);
		expect(answer.ok === false && answer.error).toContain("no longer allowed");
		expect(h.reads).toEqual([]);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
	});

	it("asks even when the page unmask grant holds, and the approval stores no grant", async () => {
		const h = topPage();
		await h.run({ verb: "unmask", minutes: 15 });
		h.asked.length = 0;

		await h.run(intoTop);

		expect(h.asked.map((entry) => entry.title)).toEqual(["Fill the password for example.test into lastpass.com?"]);
		h.asked.length = 0;
		const plain = await h.run({ verb: "fill", target: "e1", value: "hunter2-secret", secret: true });
		expect(plain.ok).toBe(true);
		expect(h.asked).toEqual([]);
	});

	it.each(DENY_REASON_CASES)("ends the extra site fill refusal for $name", async ({ reason, suffix }) => {
		const h = topPage({ harness: { answer: "deny", ...withDenyReason(reason) } });
		h.fake.state.frames = [{ frameId: TOP, parentFrameId: -1, url: TOP_URL }];

		const answer = await h.run(intoTop);

		expect(answer.ok).toBe(false);
		expect(JSON.stringify(answer)).toContain(`${JSON.stringify(`The person did not allow this password fill; nothing was filled.${suffix}`).slice(1, -1)}"`);
		expect(h.asked[0]?.denyText).toBe("The person did not allow this password fill; nothing was filled.");
	});

	it("reads nothing when the person denies a top-page fill on an extra site", async () => {
		const h = topPage({ harness: { answer: "deny" } });
		h.fake.state.frames = [{ frameId: TOP, parentFrameId: -1, url: TOP_URL }];

		const answer = await h.run(intoTop);

		expect(answer.ok).toBe(false);
		expect(h.reads).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("refuses a top page on an unlisted site with no ask and no value read", async () => {
		const h = harness({ credentials: { [VAULT]: SECRET }, fillSites: { [VAULT]: ["other.org"] }, tabUrl: TOP_URL });
		h.fake.state.frames = [{ frameId: TOP, parentFrameId: -1, url: TOP_URL }];

		const answer = await h.run(intoTop);

		expect(answer.ok).toBe(false);
		expect(h.asked).toEqual([]);
		expect(h.reads).toEqual([]);
	});
});

describe("pw --ext round 4", () => {
	const FRAMES = [
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
	];

	it("does not fill an iframe after the tab left the agent's group during the credential read", async () => {
		const h = harness({
			credentials: BY_NAME,
			onRead: async () => {
				(h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
			},
		});
		h.fake.state.frames = FRAMES;
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;

		const answer = await h.run(FILL_BY_NAME);

		expect(answer.ok).toBe(false);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});

	it("uploads into the document that was validated, not a replacement that loaded during the file fetch", async () => {
		const h = harness({
			onFetch: () => {
				h.fake.state.frames = [
					FRAMES[0] as never,
					{ frameId: PANEL, parentFrameId: TOP, url: "http://plain.example.test/", documentId: "D6" },
				];
			},
		});
		h.fake.state.frames = [
			FRAMES[0] as never,
			{ frameId: PANEL, parentFrameId: TOP, url: "https://panel.example.test/", documentId: "D5" },
		];
		await h.run({ verb: "snapshot" });
		h.fake.raw.scripting.executeScript.mockClear();

		await h.run({
			verb: "upload",
			target: "f1e1",
			assetId: "123e4567-e89b-42d3-a456-426614174000",
			fileName: "a.txt",
			fileSize: 1,
			fileType: "text/plain",
			filePath: "~/a.txt",
		} as PwExtRequest);

		const calls = h.fake.raw.scripting.executeScript.mock.calls.map(([details]) => details as { target: { documentIds?: string[] }; args: unknown[] });
		expect(calls.some((call) => call.target.documentIds?.includes("D6"))).toBe(false);
		for (const call of calls.filter((entry) => entry.target.documentIds)) {
			expect(call.target.documentIds).toEqual(["D5"]);
			expect(call.args[1]).toBe("https://panel.example.test/");
		}
	});

	it("pairs reordered siblings by url when a resize pushed their sizes past the tolerance", async () => {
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
				6: { w: 900, h: 700, iframes: [] },
				7: { w: 880, h: 690, iframes: [] },
			},
		});
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: 6, parentFrameId: TOP, url: "https://b.example.test/y" },
			{ frameId: 7, parentFrameId: TOP, url: "https://a.example.test/x" },
		];

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain(['- iframe "A":', '  - button "In a" [ref=f2e1]', '- iframe "B":', '  - button "In b" [ref=f1e1]'].join("\n"));
	});
});

describe("pw --ext last check before the injection", () => {
	const FRAMES = [
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		{ frameId: PANEL, parentFrameId: TOP, url: "https://login.example.test/panel" },
	];

	it("does not fill when the tab leaves the group while the secret is being reserved, and drops the reservation", async () => {
		const h = harness({ credentials: BY_NAME });
		h.fake.state.frames = FRAMES;
		await h.run({ verb: "snapshot" });
		h.seen.length = 0;
		const storage = h.fake.raw.storage.session;
		const set = storage.set.getMockImplementation() as (items: Record<string, unknown>) => Promise<void>;
		storage.set.mockImplementation(async (items: Record<string, unknown>) => {
			await set(items);
			if (Object.keys(items).some((key) => key.startsWith("pwExtSecrets:")))
				(h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
		});

		const answer = await h.run(FILL_BY_NAME);

		expect(answer.ok).toBe(false);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
		const held = [...h.fake.session.entries()].filter(([key]) => key.startsWith("pwExtSecrets:"));
		expect(JSON.stringify(held)).not.toContain(SECRET);
	});
});

describe("pw --ext frame action replies keep the frame's masking", () => {
	const countDetail = "f1e1 matches 1 element\n1. link ada@clinic.test";
	const COUNT = { verb: "count", target: "f1e1" } as const;

	it("shows an approved iframe's addresses while the top page stays masked", async () => {
		const h = harness({ countDetail });
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);

		const text = textOf(await h.run(COUNT));

		expect(text).toContain("ada@clinic.test");
	});

	it("masks an iframe's addresses when only the top page holds a grant", async () => {
		const h = harness({ countDetail });
		await h.run({ verb: "unmask", minutes: 15 });
		await h.run({ verb: "snapshot" });

		const text = textOf(await h.run(COUNT));

		expect(text).not.toContain("ada@clinic.test");
	});
});

describe("pw --ext round 5", () => {
	it("masks an iframe error reply when the frame grant ended during the action while the page grant holds", async () => {
		const clock = { now: Date.UTC(2026, 10, 9, 15, 0) };
		const h = harness({
			clock,
			countError: { error: "no link for ada@clinic.test", after: () => void (clock.now += 20 * 60_000) },
		});
		await h.run({ verb: "unmask", minutes: 60 });
		await h.run({ verb: "snapshot" });
		await h.run(PASSWORD);

		const answer = await h.run({ verb: "count", target: "f1e1" });

		expect(answer.ok).toBe(false);
		expect(JSON.stringify(answer)).not.toContain("ada@clinic.test");
	});

	const FORM_TREES = {
		[TOP]: '- iframe "A" [frame=0]\n- iframe "B" [frame=1]',
		6: '- textbox "Account" [ref=f1e1]',
		7: '- textbox "Account" [ref=f2e1]',
	};
	const SAME_SIZE = { w: 400, h: 300, iframes: [] };
	const formHarness = (second: { url: string }) => {
		const h = harness({
			trees: FORM_TREES,
			probes: {
				[TOP]: {
					w: 1000,
					h: 800,
					iframes: [
						{ src: "https://forms.example.test/form?account=A", w: 400, h: 300 },
						{ src: "https://forms.example.test/form?account=B", w: 400, h: 300 },
					],
				},
				6: SAME_SIZE,
				7: SAME_SIZE,
			},
		});
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: 6, parentFrameId: TOP, url: "https://forms.example.test/form?account=B" },
			{ frameId: 7, parentFrameId: TOP, url: second.url },
		];
		return h;
	};

	it("pairs same-size siblings that differ only in the query by their full URL, and keeps them read only", async () => {
		const h = formHarness({ url: "https://forms.example.test/form?account=A" });

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain(['- iframe "A" [ambiguous frame: read only]:', '  - textbox "Account" [ref=f2e1]', '- iframe "B" [ambiguous frame: read only]:', '  - textbox "Account" [ref=f1e1]'].join("\n"));
	});

	it("refuses an ordinary click in equal-sized frames whose sources redirect to each other", async () => {
		const h = harness({
			frameList: [
				{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
				{ frameId: 5, parentFrameId: TOP, url: "https://b.example.test/" },
				{ frameId: 6, parentFrameId: TOP, url: "https://a.example.test/" },
			],
			trees: { [TOP]: '- iframe "A" [frame=0]\n- iframe "B" [frame=1]', 5: '- button "Go" [ref=f1e1]', 6: '- button "Go" [ref=f2e1]' },
			probes: {
				[TOP]: { w: 800, h: 600, iframes: [{ src: "https://a.example.test/", w: 300, h: 250 }, { src: "https://b.example.test/", w: 300, h: 250 }] },
				5: { w: 300, h: 250, iframes: [] },
				6: { w: 300, h: 250, iframes: [] },
			},
		});
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "click", target: "f1e1" });

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toContain("cannot be told apart");
	});

	it("will not write into frames it cannot tell apart, but reads them", async () => {
		const h = formHarness({ url: "https://forms.example.test/form?account=B" });
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: 6, parentFrameId: TOP, url: "https://forms.example.test/form" },
			{ frameId: 7, parentFrameId: TOP, url: "https://forms.example.test/form" },
		];
		const text = textOf(await h.run({ verb: "snapshot" }));
		expect(text).toContain("[ambiguous frame: read only]");
		h.calls.length = 0;

		for (const request of [
			{ verb: "click", target: "f1e1" },
			{ verb: "fill", target: "f1e1", value: "x" },
			{ verb: "fill", target: "f2e1", credential: "pw/example.test/login" },
			{ verb: "hover", target: "f1e1" },
		] as PwExtRequest[]) {
			const answer = await h.run(request);
			expect(answer.ok).toBe(false);
			expect(answer.ok === false && answer.error).toContain("cannot be told apart");
		}
		expect((await h.run({ verb: "count", target: "f1e1" })).ok).toBe(true);
		expect(h.calls.map((call) => call.action.kind)).toEqual(["count"]);
	});
});

describe("pw --ext round 6", () => {
	const TIED = [
		{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
		{ frameId: 6, parentFrameId: TOP, url: "https://forms.example.test/form" },
		{ frameId: 7, parentFrameId: TOP, url: "https://forms.example.test/form" },
	];
	const tiedTrees = { [TOP]: '- iframe "A" [frame=0]\n- iframe "B" [frame=1]', 6: '- textbox "Account" [ref=f1e1]', 7: '- textbox "Account" [ref=f2e1]' };
	const probes = {
		[TOP]: {
			w: 1000,
			h: 800,
			iframes: [
				{ src: "https://forms.example.test/form", w: 400, h: 300 },
				{ src: "https://forms.example.test/form", w: 400, h: 300 },
			],
		},
		6: { w: 400, h: 300, iframes: [] },
		7: { w: 400, h: 300, iframes: [] },
	};
	const FILL = { verb: "fill", target: "f1e1", value: "x" } as const;

	it("keeps refusing a write into tied frames while a snapshot refresh is probing", async () => {
		const held: { during?: { ok: boolean } } = {};
		const h = harness({
			trees: tiedTrees,
			probes,
			onProbe: async () => {
				held.during ??= await h.run(FILL);
			},
		});
		h.fake.state.frames = TIED;
		await h.run({ verb: "snapshot" });
		delete held.during;
		await h.run({ verb: "snapshot" });

		expect((held as { during?: { ok: boolean } }).during?.ok).toBe(false);
		expect(h.calls.filter((call) => call.action.kind === "fill")).toEqual([]);
	});

	it("keeps the protection after a snapshot that failed", async () => {
		const failing = { on: false };
		const h = harness({ trees: tiedTrees, probes, topSnapshotError: failing });
		h.fake.state.frames = TIED;
		await h.run({ verb: "snapshot" });
		failing.on = true;
		expect((await h.run({ verb: "snapshot" })).ok).toBe(false);

		const answer = await h.run(FILL);

		expect(answer.ok).toBe(false);
		expect(answer.ok === false && answer.error).toMatch(/cannot be told apart|refreshed/);
		expect(h.calls.filter((call) => call.action.kind === "fill")).toEqual([]);
	});

	it("does not probe frames after the tab left the agent's group", async () => {
		const h = harness({
			afterFrameSnapshot: () => void ((h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1),
		});

		await h.run({ verb: "snapshot" });

		expect(h.probeCalls).toEqual([]);
	});

	it("binds the probes to the validated page: the top probe carries the page URL", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });

		expect(h.probeCalls.length).toBeGreaterThan(0);
		const top = h.probeCalls.find((call) => call.frameId === undefined);
		expect(top?.args).toEqual(["https://vault.example.test/vault"]);
	});
});

describe("pw --ext script-written and about:blank iframes", () => {
	const BLANK_FRAMES = (childUrl: string) => [
		{ frameId: TOP, parentFrameId: -1, url: "https://lastpass.com/vault/", documentId: "D0" },
		{ frameId: PANEL, parentFrameId: TOP, url: childUrl, documentId: "D5" },
	];
	const blankTrees = { [TOP]: '- iframe [frame=0]', [PANEL]: '- textbox "Name" [ref=f1e1]' };
	const blankProbes = {
		[TOP]: { w: 1000, h: 800, iframes: [{ src: "", w: 380, h: 700 }] },
		[PANEL]: { w: 380, h: 700, iframes: [] },
	};

	it.each(["about:blank", "https://lastpass.com/vault/"])("pairs a src-less iframe with a child frame whose URL is %s, and nests its content", async (childUrl) => {
		const h = harness({ trees: blankTrees, probes: blankProbes, frameList: BLANK_FRAMES(childUrl) });

		const text = textOf(await h.run({ verb: "snapshot" }));

		expect(text).toContain(["- iframe:", '  - textbox "Name" [ref=f1e1]'].join("\n"));
	});

	it("injects into a blank frame by document id and carries no blank URL as a guard", async () => {
		const h = harness({ trees: blankTrees, probes: blankProbes, frameList: BLANK_FRAMES("about:blank") });
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "click", target: "f1e1" });

		expect(answer.ok).toBe(true);
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ kind: "click", target: "e1" }), expectUrl: null }]);
		const call = h.fake.raw.scripting.executeScript.mock.calls.at(-1)?.[0] as { target: unknown };
		expect(call.target).toEqual({ tabId: TAB, documentIds: ["D5"] });
	});

	it("uses the parent origin for the grant of a blank frame", async () => {
		const h = harness({ trees: blankTrees, probes: blankProbes, frameList: BLANK_FRAMES("about:blank"), credentials: { "pw/lastpass.com/login": SECRET } });
		await h.run({ verb: "snapshot" });

		const answer = await h.run({ verb: "fill", target: "f1e1", credential: "pw/lastpass.com/login" });

		expect(answer.ok).toBe(true);
		expect(h.asked[0]?.origin).toBe("https://lastpass.com");
	});
});

describe("pw --ext pick in a frame", () => {
	it("sends the pick to the frame of its ref with the option text", async () => {
		const h = harness();
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "pick", target: "f1e1", value: "Work" });

		expect(answer.ok).toBe(true);
		expect(h.calls).toEqual([{ frameId: PANEL, action: expect.objectContaining({ kind: "pick", target: "e1", option: "Work" }), expectUrl: "https://panel.example.test/" }]);
	});

	it("refuses a pick into frames that cannot be told apart", async () => {
		const h = harness({
			trees: { [TOP]: '- iframe "A" [frame=0]\n- iframe "B" [frame=1]', 6: '- combobox "F" [ref=f1e1]', 7: '- combobox "F" [ref=f2e1]' },
			probes: {
				[TOP]: { w: 1000, h: 800, iframes: [{ src: "https://forms.example.test/form", w: 400, h: 300 }, { src: "https://forms.example.test/form", w: 400, h: 300 }] },
				6: { w: 400, h: 300, iframes: [] },
				7: { w: 400, h: 300, iframes: [] },
			},
		});
		h.fake.state.frames = [
			{ frameId: TOP, parentFrameId: -1, url: "https://vault.example.test/vault" },
			{ frameId: 6, parentFrameId: TOP, url: "https://forms.example.test/form" },
			{ frameId: 7, parentFrameId: TOP, url: "https://forms.example.test/form" },
		];
		await h.run({ verb: "snapshot" });
		h.calls.length = 0;

		const answer = await h.run({ verb: "pick", target: "f1e1", value: "Work" });

		expect(answer.ok).toBe(false);
		expect(h.calls).toEqual([]);
	});
});

describe("pw --ext the grant lookup is not the last await", () => {
	it("does not fill when the tab leaves the group during the grant lookup right before the injection", async () => {
		const state = { armed: false };
		const h = harness({
			credentials: { "pw/example.test/login": SECRET },
			onRead: async () => void (state.armed = true),
		});
		await h.run({ verb: "unmask", minutes: 15 });
		h.seen.length = 0;
		const storage = h.fake.raw.storage.session;
		const get = storage.get.getMockImplementation() as (keys?: string | string[] | null) => Promise<Record<string, unknown>>;
		storage.get.mockImplementation(async (keys?: string | string[] | null) => {
			const answer = await get(keys);
			if (state.armed && typeof keys === "string" && keys.startsWith("pwExtUnmask:")) {
				state.armed = false;
				(h.fake.tabs.get(TAB) as { groupId: number }).groupId = -1;
			}
			return answer;
		});

		const answer = await h.run({ verb: "fill", target: "e1", credential: "pw/example.test/login" });

		expect(answer.ok).toBe(false);
		expect(h.seen.filter((entry) => entry.kind === "fill")).toEqual([]);
		expect(everything(h, answer)).not.toContain(SECRET);
	});
});

describe("pw --ext pick is canceled in the page when the request is", () => {
	it("flips a cancel flag in the frame the pick runs in, with the pick's own nonce", async () => {
		const controller = new AbortController();
		const flips: { nonce: unknown; frameId?: number }[] = [];
		const h = harness({ controller });
		await h.run({ verb: "snapshot" });
		const original = h.fake.state.script;
		let nonce: unknown;
		h.fake.state.script = ((details: { func: { name: string }; args: unknown[]; target: { frameIds?: number[] } }) => {
			if (details.func.name === "pwExtCancel") {
				flips.push({ nonce: details.args[0], frameId: details.target.frameIds?.[0] });
				return undefined;
			}
			if (details.func.name === "pwExtPageAction" && (details.args[0] as { kind: string }).kind === "pick") {
				nonce = (details.args[0] as { cancel?: string }).cancel;
				controller.abort();
				return new Promise((resolve) => setTimeout(() => resolve({ detail: "late" }), 30));
			}
			return original(details);
		}) as never;

		await h.run({ verb: "pick", target: "f1e1", value: "Work" });

		expect(typeof nonce).toBe("string");
		expect(flips).toEqual([{ nonce, frameId: PANEL }]);
	});
});

describe("matchIframes redirect-dependent pairing", () => {
	const frame = (frameId: number, url: string) => ({ frameId, parentFrameId: 0, url });
	const probe = (w: number, h: number) => ({ w, h, iframes: [] });

	it("marks two equal-sized frames whose sources redirect to each other as swappable", () => {
		const children = [frame(5, "https://b.example.test/"), frame(6, "https://a.example.test/")];
		const probes = new Map([[5, probe(300, 250)], [6, probe(300, 250)]]);
		const iframes = [
			{ src: "https://a.example.test/", w: 300, h: 250 },
			{ src: "https://b.example.test/", w: 300, h: 250 },
		];

		const { redirectable } = matchIframes(children, probes, iframes, "https://top.example.test/");

		expect([...redirectable].sort()).toEqual([5, 6]);
	});

	it("keeps frames that differ in size, or that sit alone, unambiguous", () => {
		const children = [frame(5, "https://b.example.test/"), frame(6, "https://a.example.test/")];
		const iframes = [
			{ src: "https://a.example.test/", w: 300, h: 250 },
			{ src: "https://b.example.test/", w: 600, h: 100 },
		];
		const sized = new Map([[5, probe(600, 100)], [6, probe(300, 250)]]);

		expect(matchIframes(children, sized, iframes, "https://top.example.test/").redirectable.size).toBe(0);
		expect(matchIframes([children[0] as ReturnType<typeof frame>], new Map([[5, probe(600, 100)]]), [iframes[1] as (typeof iframes)[number]]).redirectable.size).toBe(0);
	});
});
