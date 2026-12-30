import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PW_EXT_DG_VERBS, PW_EXT_READ_VERBS, PW_EXT_WEBMCP_VERBS, PW_EXT_WRITE_VERBS, type PwExtRequest, type PwExtVerb } from "@dg/common";
import { createAgentTabs } from "@/lib/background/agent-tabs";
import { createPhiGate } from "@/lib/background/phi-gate";
import { createPwExtHandler } from "@/lib/background/pw-ext";
import { createSessionControl } from "@/lib/background/session-control";
import { PhiCaptureRefusedError } from "@/lib/background/site-allow-prompt";
import { createFakeBrowser, createLock, recordOf, tabOf, windowOf } from "./utils/fake-browser";

const SESSION = "session-1";
const SITE = "https://outlook.office.com";
const PAGE = `${SITE}/mail/inbox`;
const WINDOW = 3;
const GROUP = 10;
const TAB = 7;
const NAMED = "Test Patient Alpha";
const FLAGGED = "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.";
const ASSET = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TOOL = "dg_outlook_list";

type Script = { func: { name: string }; args: { kind?: string }[] };

const SHIM_KINDS = new Set(["install", "restore", "remove", "uninstall"]);
const isShim = ({ func, args }: Script) => func.name === "pwExtGhost" || SHIM_KINDS.has(args[0]?.kind ?? "");

const entry = { at: 1, via: "fetch", method: "GET", url: `${SITE}/x`, status: 200, requestHeaders: [], responseHeaders: [], response: { type: "text/plain", size: 9, text: NAMED } };

function answerOf({ func, args }: Script): unknown {
	const kind = args[0]?.kind;
	switch (func.name) {
		case "pwExtPageAction":
			if (kind === "snapshot") return { tree: `- button "${NAMED}" [ref=e1]`, text: NAMED };
			if (kind === "selection") return { text: NAMED };
			if (kind === "console") return { started: false, entries: [NAMED] };
			if (kind === "count") return { detail: NAMED };
			return { detail: `did "${NAMED}"` };
		case "pwExtInputAction":
		case "pwExtPointerAction":
			return { detail: `did "${NAMED}"` };
		case "evaluate":
			return { ok: true, text: NAMED };
		case "writeStorage":
			return { ok: true, removed: 3 };
		case "pwExtWebMcp":
			return kind === "call" ? { api: "modelContext", output: NAMED } : { api: "modelContext", tools: [{ name: TOOL, description: NAMED }] };
		case "pwExtDialogs":
			return { dialogs: [{ type: "alert", message: NAMED, answer: "dismiss", by: "default", seen: false, at: 1 }] };
		case "pwExtNetwork":
			if (kind === "storage") return { items: [{ key: "k", length: 9, type: "text", value: NAMED }], total: 1 };
			if (kind === "storage-get" || kind === "sealed-get") return { value: NAMED };
			return { entries: [entry] };
		case "pwExtFrameProbe":
			return { w: 800, h: 600, iframes: [] };
		case "pwExtFocusedFrame":
			return { inner: null };
		case "pwExtTrustedProbe":
			return { x: 100, y: 50, w: 40, h: 20, vw: 800, vh: 600, label: NAMED };
		case "pwExtHitTest":
			return { ok: true };
		default:
			return undefined;
	}
}

/** Runs one request; the site turns PHI right after its check number flagAfter. late names what reached the page after the next check, unchecked what reached it with no check since the step before. */
async function runWith(request: PwExtRequest, flagAfter: number) {
	const fake = createFakeBrowser({
		windows: [windowOf({ id: WINDOW })],
		lastFocusedWindowId: WINDOW,
		tabs: [tabOf({ id: TAB, windowId: WINDOW, groupId: GROUP, url: PAGE, title: NAMED, active: true })],
		groups: [{ id: GROUP, windowId: WINDOW, title: "agent · sess" }],
	});
	fake.seedRecord(recordOf({ sessionId: SESSION, agentIdentity: "claude", groupId: GROUP, selectedTabId: TAB }));
	let checks = 0;
	const late: string[] = [];
	const unchecked: string[] = [];
	let checkedAt = 0;
	const effect = (name: string) => {
		if (checks > flagAfter) late.push(name);
		if (checks === checkedAt) unchecked.push(name);
		checkedAt = checks;
	};
	fake.state.script = (details) => {
		const call = details as Script;
		if (!isShim(call) && call.func.name !== "nextFrame") effect(`${call.func.name} ${call.args[0]?.kind ?? ""}`);
		return answerOf(call);
	};
	fake.state.duringCapture = () => effect("captureVisibleTab");
	fake.state.onDebugger = ({ call }) => {
		const { type } = (fake.state.debuggerLog.at(-1)?.params ?? {}) as { type?: string };
		if (type !== "mouseReleased" && type !== "keyUp") effect(call);
	};
	const lock = createLock();
	const control = createSessionControl({ storage: fake.api.storage });
	await control.allow(SESSION, "https://office.com");
	const handler = createPwExtHandler({
		browserApi: { ...fake.api, cookies: { get: async () => ({ value: "cookie-value-1" }) } } as never,
		agentTabs: createAgentTabs({ browserApi: fake.api, storage: fake.api.storage, lock }),
		isChromium: () => true,
		now: () => Date.UTC(2026, 10, 9, 15, 0),
		enabledBuiltIns: async () => new Set(["outlook"]),
		runningThirdParty: async () => [],
		lock,
		control,
		approvals: { ask: async () => ({ answer: "allow", remember: false }) },
		siteAllow: {
			requestSiteAllow: async () => ({ answer: "allow" }),
			siteMarked: async () => false,
			assertCaptureAllowed: async (_session, url) => {
				if (++checks > flagAfter) throw new PhiCaptureRefusedError(new URL(url).origin);
			},
		},
	});
	const result = await handler({
		request,
		timeoutMs: 60_000,
		signal: new AbortController().signal,
		progress: () => undefined,
		context: {
			sessionId: SESSION,
			agentIdentity: "claude",
			fetchAsset: async () => new Blob(["abc"]),
			deleteAsset: async () => undefined,
			storeCredential: async ({ name }: { name: string }) => {
				effect("storeCredential");
				return name;
			},
		},
	} as never);
	return { result, checks, late, unchecked };
}

const uses = (request: Omit<PwExtRequest, "verb">) => ({ request });
const noPage = (reason: string) => ({ reason });

const VERBS: Record<PwExtVerb, { request: Omit<PwExtRequest, "verb"> } | { reason: string }> = {
	current: uses({}),
	snapshot: uses({}),
	screenshot: uses({}),
	selection: uses({}),
	console: uses({}),
	tools: uses({}),
	tabs: uses({}),
	count: uses({ target: "#a" }),
	network: uses({ values: true }),
	storage: uses({ values: true }),
	click: uses({ target: "#a" }),
	fill: uses({ target: "#a", value: "x" }),
	press: uses({ key: "Tab" }),
	pick: uses({ target: "#a", value: "x" }),
	upload: uses({ target: "#a", assetId: ASSET, fileName: "a.txt", fileSize: 3, fileType: "text/plain", filePath: "~/a.txt" }),
	call: uses({ tool: TOOL, args: { folder: "inbox" } }),
	dialog: uses({}),
	fetch: uses({ url: "/x", values: true }),
	credential: uses({ name: "n", source: "cookie", key: "c" }),
	"go-back": noPage("it moves the history and names only the tab id"),
	"go-forward": noPage("it moves the history and names only the tab id"),
	reload: noPage("it loads the page again and names only the tab id"),
	hover: uses({ target: "#a" }),
	dblclick: uses({ target: "#a" }),
	drag: uses({ target: "#a", to: "#b" }),
	mousemove: uses({ x: 1, y: 2 }),
	mousedown: uses({}),
	mouseup: uses({}),
	mousewheel: uses({ dx: 0, dy: 5 }),
	check: uses({ target: "#a" }),
	uncheck: uses({ target: "#a" }),
	type: uses({ text: "a" }),
	keydown: uses({ key: "Shift" }),
	keyup: uses({ key: "Shift" }),
	eval: uses({ expression: "document.title" }),
	"localstorage-set": uses({ key: "k", value: "v" }),
	"localstorage-delete": uses({ key: "k" }),
	"localstorage-clear": uses({}),
	"sessionstorage-set": uses({ key: "k", value: "v" }),
	"sessionstorage-delete": uses({ key: "k" }),
	"sessionstorage-clear": uses({}),
	"webmcp-tools": uses({}),
	"webmcp-call": uses({ tool: TOOL, args: { folder: "inbox" } }),
	open: noPage("it answers with the address that the agent gave"),
	new: noPage("it answers with the address that the agent gave"),
	select: noPage("it names only the tab id"),
	close: noPage("it names only tab ids"),
	groups: noPage("it lists the names that dg gave to its own groups"),
	unmask: noPage("it answers with the origin and a time"),
	trusted: noPage("it ends approvals"),
	"tab-select": noPage("it names only the tab id"),
	resize: noPage("it answers with the size that the agent gave"),
	"dg-site": noPage("it asks about dg's own browser and touches no tab"),
};

const TRUSTED: [string, PwExtRequest][] = [
	["click", { verb: "click", target: "#a", trusted: true }],
	["dblclick", { verb: "dblclick", target: "#a", trusted: true }],
	["hover", { verb: "hover", target: "#a", trusted: true }],
	["mousewheel", { verb: "mousewheel", target: "#a", dx: 0, dy: 5, trusted: true }],
	["press", { verb: "press", key: "Enter", trusted: true }],
	["type", { verb: "type", text: "ab", trusted: true }],
];

const CASES: [string, PwExtRequest][] = [
	...Object.entries(VERBS).flatMap(([verb, entry]) => ("request" in entry ? [[verb, { verb, ...entry.request } as PwExtRequest] as [string, PwExtRequest]] : [])),
	...TRUSTED.map(([verb, request]) => [`trusted ${verb}`, request] as [string, PwExtRequest]),
];

describe("every pw --ext verb passes the PHI gate", () => {
	it("has a case for each verb", () => {
		expect(Object.keys(VERBS).sort()).toEqual([...new Set<string>([...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS, ...PW_EXT_WEBMCP_VERBS, ...PW_EXT_DG_VERBS])].sort());
	});

	it.each(CASES)("%s: a flag at any moment stops each later step on the page and drops the reply", async (_name, request) => {
		const free = await runWith(request, Number.POSITIVE_INFINITY);
		expect(free.result).toMatchObject({ ok: true });
		expect(free.checks).toBeGreaterThan(1);
		expect(free.unchecked).toEqual([]);

		for (let flagAfter = 1; flagAfter < free.checks; flagAfter++) {
			const { result, late } = await runWith(request, flagAfter);
			expect({ flagAfter, late }).toEqual({ flagAfter, late: [] });
			expect(JSON.stringify(result)).not.toContain(NAMED);
			if (result.ok) expect(result.data).not.toHaveProperty("image");
		}

		const last = await runWith(request, free.checks - 1);
		if (request.verb !== "webmcp-tools") expect(last.result).toEqual({ ok: false, error: FLAGGED });
	});
});

describe("the source calls the browser on a page only through guardedInject", () => {
	const ROOT = join(import.meta.dir, "..", "lib", "background");
	const FILES = ["pw-ext.ts", ...readdirSync(join(ROOT, "pw-verbs")).map((name) => join("pw-verbs", name))];
	const UNGATED = ["pwExtCancel", "nextFrame", "pwExtDocumentStart"];

	const guardedSpans = (source: string): [number, number][] =>
		[...source.matchAll(/\b(?:guardedInject|stepped)\(/g)].map(({ index }) => {
			let depth = 0;
			let at = source.indexOf("(", index);
			do {
				if (source[at] === "(") depth++;
				if (source[at] === ")") depth--;
				at++;
			} while (depth > 0 && at < source.length);
			return [index, at];
		});

	it.each(FILES)("%s", (file) => {
		const source = readFileSync(join(ROOT, file), "utf8");
		const spans = guardedSpans(source);
		const outside = [...source.matchAll(/\.executeScript\(\{/g)]
			.filter(({ index }) => !spans.some(([from, to]) => index > from && index < to))
			.map(({ index }) => /func: (\w+)/.exec(source.slice(index, index + 400))?.[1] ?? "unknown");

		expect(outside.filter((name) => !UNGATED.includes(name))).toEqual([]);
	});
});

describe("createPhiGate", () => {
	it("keeps the first answer of a page for the whole request", async () => {
		let flagged = false;
		const gate = createPhiGate(async () => flagged);

		expect(await gate.enter(PAGE, "hide")).toBe(false);
		flagged = true;

		expect(await gate.enter(PAGE, "hide")).toBe(false);
		expect(await gate.open()).toBe(false);
	});

	it("stays shut after the flag is gone again", async () => {
		let flagged = false;
		const gate = createPhiGate(async () => flagged);
		await gate.enter(PAGE, "hide");
		flagged = true;
		await gate.open();
		flagged = false;

		expect(await gate.open()).toBe(false);
	});

	it("lets a page that was hidden from the start pass, and not a frame on another PHI site in it", async () => {
		const gate = createPhiGate(async () => true);
		expect(await gate.enter(PAGE, "hide")).toBe(true);
		expect(await gate.open()).toBe(true);

		gate.use("https://frame.test/");

		expect(await gate.open()).toBe(false);
	});

	it("is shut when the check cannot be made", async () => {
		const gate = createPhiGate(async () => {
			throw new Error("storage is unavailable");
		});
		gate.use(PAGE);

		expect(await gate.open()).toBe(false);
	});

	it("counts a revoke of an address that it only answered for", async () => {
		const revoked = new Set<string>();
		const gate = createPhiGate(async () => true, (url) => revoked.has(url));

		expect(await gate.hides("https://a.test/")).toBe(true);
		expect(gate.revoked()).toBe(false);
		revoked.add("https://a.test/");

		expect(gate.revoked()).toBe(true);
	});

	it("asks with the pass that the caller shares between gates", async () => {
		const passes: unknown[] = [];
		const gates = [0, 1].map(() =>
			createPhiGate(async (_url, _question, pass) => {
				passes.push(pass);
				return false;
			}),
		);
		const pass = {};

		await Promise.all(gates.map((gate) => gate.enter("https://a.test/", "read", pass)));

		expect(passes.map((given) => given === pass)).toEqual([true, true]);
	});

	it("shares one pass between checks that wait at the same time", async () => {
		let asked = 0;
		const gate = createPhiGate(async () => {
			asked++;
			await Promise.resolve();
			return false;
		});
		const frames = Array.from({ length: 16 }, (_, n) => `https://frame-${n}.test/`);

		const answers = await Promise.all(
			frames.map((url) => {
				gate.use(url);
				return gate.open();
			}),
		);

		expect(answers.every(Boolean)).toBe(true);
		expect(asked).toBeLessThanOrEqual(1 + frames.length);
	});

	it("does not answer from a pass that began before the check was asked", async () => {
		let flagged = false;
		const gate = createPhiGate(async () => {
			const answer = flagged;
			await Promise.resolve();
			return answer;
		});
		gate.use(PAGE);

		const first = gate.open();
		await Promise.resolve();
		flagged = true;
		const second = gate.open();

		expect(await first).toBe(true);
		expect(await second).toBe(false);
	});

	it("asks every address again when the PHI state changed while a pass ran", async () => {
		let moment = 0;
		const closed = new Set<string>();
		const slow = Promise.withResolvers<void>();
		const gate = createPhiGate(
			async (url) => {
				const answer = closed.has(url as string);
				if (url === "https://slow.test/") await slow.promise;
				return answer;
			},
			undefined,
			() => moment,
		);
		gate.use(PAGE);
		gate.use("https://slow.test/");

		const open = gate.open();
		await new Promise((resolve) => setTimeout(resolve, 0));
		closed.add(PAGE);
		moment++;
		slow.resolve();

		expect(await open).toBe(false);
	});

	it("stays open when a change did not touch its addresses, and shuts when the changes do not stop", async () => {
		let moment = 0;
		let changes = 1;
		const gate = createPhiGate(
			async () => {
				if (changes-- > 0) moment++;
				return false;
			},
			undefined,
			() => moment,
		);
		gate.use(PAGE);

		expect(await gate.open()).toBe(true);
		changes = Number.POSITIVE_INFINITY;
		expect(await gate.open()).toBe(false);
	});
});
