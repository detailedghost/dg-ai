import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import cookieList from "../../../src/pw/commands/cookie-list/run";
import cookieListSpec from "../../../src/pw/commands/cookie-list/spec";
import dialogAccept from "../../../src/pw/commands/dialog-accept/run";
import dialogAcceptSpec from "../../../src/pw/commands/dialog-accept/spec";
import dialogDismiss from "../../../src/pw/commands/dialog-dismiss/run";
import dialogDismissSpec from "../../../src/pw/commands/dialog-dismiss/spec";
import goto from "../../../src/pw/commands/goto/spec";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
import tabNewSpec from "../../../src/pw/commands/tab-new/spec";
import videoStartSpec from "../../../src/pw/commands/video-start/spec";
import stateSave from "../../../src/pw/commands/state-save/run";
import stateLoad from "../../../src/pw/commands/state-load/run";
import stateLoadSpec from "../../../src/pw/commands/state-load/spec";
import stateSaveSpec from "../../../src/pw/commands/state-save/spec";
import tracingStartSpec from "../../../src/pw/commands/tracing-start/spec";
import { parse } from "../../../src/pw/core/args";
import { dispatch } from "../../../src/pw/core/dispatch";
import { createSharedLogins } from "../../../src/pw/core/cookies";
import { createAliveChecks, createAllowFlow, ENDED_ERROR, withAllowances } from "../../../src/pw/core/phi-allow";
import { RUN_CODE_ERROR, TRACE_REFUSED_ERROR } from "../../../src/pw/core/phi-guard";
import { prepareVerb } from "../../../src/pw/core/session";
import type { Session } from "../../../src/pw/core/session";
import { BLOCKED_ERROR, installPhiGuard, NEW_TAB_ERROR, RECORDING_NEW_TAB_ERROR } from "../../../src/pw/core/phi-guard";
import { BROWSER_PAGE_LABEL, blockedAddress, pingText } from "../../../src/pw/core/phi";
import { listTabs } from "../../../src/pw/core/tabs";
import { fakeCtx, fakeEvents, fakePhiList, gateOptions } from "../../../src/pw/test-support";

const parentOf = async (_context: unknown, host: string): Promise<string | undefined> => (host.endsWith(".clinic.example") ? "clinic.example" : undefined);
const ENTRY = "https://ehr.clinic.example";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "phi-gate-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const args = (spec: Parameters<typeof parse>[1], ...argv: string[]) => parse([spec.name, ...argv], spec);
const allowedGate = () => gateOptions({ phiSites: [], listedSites: [ENTRY], launchSites: [] });

describe("an allowed entry leaves the page hides but not the login secrecy", () => {
	test("goto to the allowed entry is not refused", async () => {
		const { ctx } = fakeCtx(dir);
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), goto, args(goto, `${ENTRY}/`), ctx, allowedGate());
		expect(ran).toBe(true);
		expect(out.exitCode).toBe(0);
	});

	test("tracing-start stays refused while the whole list is not empty", async () => {
		const { ctx } = fakeCtx(dir);
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), tracingStartSpec, args(tracingStartSpec), ctx, allowedGate());
		expect(ran).toBe(false);
		expect(out.text).toContain(TRACE_REFUSED_ERROR);
		expect(RUN_CODE_ERROR).toContain("run-code");
	});

	test("cookie-list and state-save leave out the cookies of the allowed entry", async () => {
		const { ctx } = fakeCtx(dir);
		const cookies = [
			{ name: "sid", value: "OWN", domain: "ehr.clinic.example", path: "/" },
			{ name: "sso", value: "SHARED", domain: ".clinic.example", path: "/" },
			{ name: "open", value: "FINE", domain: "other.example", path: "/" },
		];
		Object.assign(ctx.context, { cookies: async () => cookies, storageState: async () => ({ cookies, origins: [] }) });
		ctx.listedSites = [ENTRY];
		const listed = await cookieList(ctx, args(cookieListSpec));
		expect(JSON.stringify(listed)).not.toContain("SHARED");
		expect(JSON.stringify(listed)).not.toContain("OWN");
		expect(JSON.stringify(listed)).toContain("FINE");
		expect(typeof stateSave).toBe("function");
		expect(stateSaveSpec.name).toBe("state-save");
	});
});

describe("state files and cookie reads follow the whole list when an entry is allowed", () => {
	const cookies = [
		{ name: "sid", value: "OWN", domain: "ehr.clinic.example", path: "/" },
		{ name: "sso", value: "SHARED", domain: ".clinic.example", path: "/" },
		{ name: "kept", value: "RESTORED", domain: "portal.clinic.example", path: "/" },
		{ name: "open", value: "FINE", domain: "other.example", path: "/" },
	];
	const origins = [
		{ origin: ENTRY, localStorage: [{ name: "k", value: "LISTED-STORAGE" }] },
		{ origin: "https://other.example", localStorage: [{ name: "k", value: "FINE-STORAGE" }] },
	];

	test("state-save writes no cookie or storage of the allowed entry and no restored login", async () => {
		const { ctx } = fakeCtx(dir);
		Object.assign(ctx.context, { storageState: async () => ({ cookies, origins }) });
		Object.assign(ctx, { outputDir: dir, phiSites: [], listedSites: [ENTRY], hiddenCookie: (c: { name: string }) => c.name === "kept" });
		const out = await stateSave(ctx, args(stateSaveSpec, "saved.json"));
		const text = readFileSync(path.join(dir, "saved.json"), "utf8");
		expect(JSON.stringify(out)).not.toContain("SHARED");
		for (const value of ["OWN", "SHARED", "RESTORED", "LISTED-STORAGE"]) expect(text).not.toContain(value);
		expect(text).toContain("FINE");
		expect(text).toContain("FINE-STORAGE");
	});

	test("state-load adds no cookie of the allowed entry from a file", async () => {
		const { ctx } = fakeCtx(dir);
		const added: unknown[] = [];
		Object.assign(ctx.context, { addCookies: async (list: unknown[]) => void added.push(...list) });
		Object.assign(ctx, { phiSites: [], listedSites: [ENTRY], clientCwd: dir });
		writeFileSync(path.join(dir, "in.json"), JSON.stringify({ cookies, origins: [] }));
		await stateLoad(ctx, args(stateLoadSpec, "in.json"));
		expect(JSON.stringify(added)).not.toMatch(/OWN|SHARED/);
		expect(JSON.stringify(added)).toContain("FINE");
	});

	test("cookie-list hides a restored login on a host that is not listed", async () => {
		const { ctx } = fakeCtx(dir);
		Object.assign(ctx.context, { cookies: async () => cookies });
		Object.assign(ctx, { phiSites: [], listedSites: [ENTRY], hiddenCookie: (c: { name: string }) => c.name === "kept" });
		expect(JSON.stringify(await cookieList(ctx, args(cookieListSpec)))).not.toContain("RESTORED");
	});
});

describe("a reply is dropped when an allowance ended while the verb ran", () => {
	test.each([
		["still stands", true, [], "RAN"],
		["ended", false, [], ENDED_ERROR],
		["still stands and the list changed meanwhile", true, ["https://new.example"], "new since this browser started"],
	] as const)("a verb waits for a check that is open right before it starts: the access %s", async (_what, stands, added, shown) => {
		const { ctx } = fakeCtx(dir);
		let answered = false;
		let startedBefore: boolean | undefined;
		const settled = () => (answered ? undefined : Bun.sleep(5).then(() => void (answered = true)));
		const handler = async () => ((startedBefore = !answered), { result: "RAN" });
		const out = await dispatch(handler, cookieListSpec, args(cookieListSpec), ctx, { ...allowedGate(), settled, stillAllowed: () => !answered || stands, recheck: () => (answered ? added : []) });
		expect(startedBefore).toBe(shown === "RAN" ? false : undefined);
		expect(out.text).toContain(shown);
	});

	test.each([
		["the list changes", "new since this browser started"],
		["the access ends", ENDED_ERROR],
	] as const)("a verb that waited for a check does not start when %s while dg learns the openers of the tabs", async (what, shown) => {
		const { ctx } = fakeCtx(dir);
		let waited = false;
		let moved = false;
		let started = false;
		const settled = () => (waited ? undefined : Bun.sleep(5).then(() => void (waited = true)));
		const pages = ctx.context.pages.bind(ctx.context);
		const fresh = fakeCtx(dir).ctx.page();
		Object.assign(fresh, { opener: async () => ((moved = true), null) });
		Object.assign(ctx.context, { pages: () => (waited ? [...pages(), fresh] : pages()) });
		const list = what === "the list changes";
		const out = await dispatch(async () => ((started = true), { result: "RAN" }), cookieListSpec, args(cookieListSpec), ctx, { ...allowedGate(), settled, stillAllowed: () => list || !moved, recheck: () => (list && moved ? ["https://new.example"] : []) });
		expect([started, moved]).toEqual([false, true]);
		expect(out.text).toContain(shown);
	});

	const answers = [["dialog-accept", dialogAccept, dialogAcceptSpec], ["dialog-dismiss", dialogDismiss, dialogDismissSpec]] as const;
	const withDialog = (answer: () => Promise<void>) => {
		let dialog: object | undefined = { accept: answer, dismiss: answer };
		return fakeCtx(dir, undefined, {
			hasDialog: () => dialog !== undefined,
			takeDialog: () => {
				const taken = dialog;
				dialog = undefined;
				return taken as never;
			},
			watchDialog: () => ({ opened: dialog ? Promise.resolve() : new Promise(() => undefined), dispose: () => undefined }),
		}).ctx;
	};

	test.each(answers.flatMap(([name, handler, spec]) => (["no access", "an access", "an open check"] as const).map((access) => [name, access, handler, spec] as const)))(
		"%s waits for the end of its answer with %s",
		async (_name, access, handler, spec) => {
			const checks = createAliveChecks(() => access !== "no access", () => Bun.sleep(5));
			const gate = access === "no access" ? gateOptions() : { ...allowedGate(), stillAllowed: () => true };
			const run = (answer: () => Promise<void>) => {
				if (access === "an open check") void checks.join();
				return dispatch(handler, spec, args(spec), withDialog(answer), { ...gate, settled: checks.settled });
			};
			const failed = await run(async () => {
				await Bun.sleep(5);
				throw new Error("the dialog is gone");
			});
			expect([failed.exitCode, failed.text.includes("the dialog is gone")]).toEqual([1, true]);
			expect((await run(() => Bun.sleep(5))).exitCode).toBe(0);
		},
	);

	test("a verb starts in the same turn when nothing is listed and no check is open", () => {
		const { ctx } = fakeCtx(dir);
		let started = false;
		void dispatch(async () => ((started = true), { result: "RAN" }), cookieListSpec, args(cookieListSpec), ctx, { ...gateOptions(), settled: createAliveChecks(() => false, async () => undefined).settled });
		expect(started).toBe(true);
	});

	test("a verb does not start when an access ended after the last look at it", async () => {
		const { ctx } = fakeCtx(dir);
		let started = false;
		let allowed = true;
		Object.assign(ctx.page(), { opener: async () => ((allowed = false), null) });
		const out = await dispatch(async () => ((started = true), { result: "RAN" }), cookieListSpec, args(cookieListSpec), ctx, { ...allowedGate(), stillAllowed: () => allowed, afterVerb: async () => !allowed });
		expect([started, allowed]).toEqual([false, false]);
		expect(out.text).toContain(ENDED_ERROR);
	});

	test("the text of the page is not returned and the error names the cause", async () => {
		const { ctx } = fakeCtx(dir);
		const out = await dispatch(async () => ({ result: "PAGE-TEXT-OF-ALLOWED-SITE" }), cookieListSpec, args(cookieListSpec), ctx, { ...allowedGate(), afterVerb: async () => true });
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("PAGE-TEXT-OF-ALLOWED-SITE");
		expect(out.text).toContain(ENDED_ERROR);
	});

	test("a verb whose allowance did not end returns its reply", async () => {
		const { ctx } = fakeCtx(dir);
		const out = await dispatch(async () => ({ result: "PAGE-TEXT" }), cookieListSpec, args(cookieListSpec), ctx, { ...allowedGate(), afterVerb: async () => false });
		expect(out.text).toContain("PAGE-TEXT");
	});
});

describe("prepareVerb gives the whole list next to the list that the browser sees", () => {
	test("phiSites leaves the allowed entry out and listedSites keeps it", async () => {
		const config = fakePhiList(() => [ENTRY]);
		const flow = createAllowFlow({ parentOf, list: config, logins: createSharedLogins(), ask: async () => ({ yes: true }), browserSession: "default", instance: () => 1 });
		flow.allowed.add(ENTRY);
		const view = withAllowances(config, flow.allowed);
		const { ctx } = fakeCtx(dir);
		const session = { ctx, events: ctx.events, state: {}, checkedAt: 0, guard: undefined, unguarded: false, launchSites: [], handle: { context: ctx.context } } as unknown as Session;
		const gate = await prepareVerb(session, view);
		expect(gate.phiSites).toEqual([]);
		expect(gate.listedSites).toEqual([ENTRY]);
		expect(ctx.listedSites).toEqual([ENTRY]);
	});
});

describe("the pages of the browser itself follow the whole list, also while each entry is allowed", () => {
	const BROWSER_PAGES = ["chrome://version", "CHROME://history", "chrome://settings/content/all", "chrome://net-export", "edge://settings", "brave://history", "opera://about", "vivaldi://about", "devtools://devtools/bundled/inspector.html", "chrome-untrusted://print/", "chrome-search://local-ntp/", "about:version", "view-source:chrome://history"];
	const NEW_TABS = ["chrome://newtab", "chrome://new-tab-page/", "edge://newtab", "https://ntp.msn.com/edge/ntp", "view-source:chrome://newtab"];
	const at = (url: string) => {
		const made = fakeCtx(dir);
		(made.page as unknown as { url(): string }).url = () => url;
		return made;
	};

	test.each([...BROWSER_PAGES, ...NEW_TABS])("goto and tab-new refuse %s", async (address) => {
		for (const spec of [goto, tabNewSpec]) {
			let ran = false;
			const out = await dispatch(async () => ((ran = true), {}), spec, args(spec, address), fakeCtx(dir).ctx, allowedGate());
			expect(ran).toBe(false);
			expect(out.text).toContain(BLOCKED_ERROR(BROWSER_PAGE_LABEL));
		}
	});

	test.each(BROWSER_PAGES)("the guard closes a tab that shows %s", async (address) => {
		const moved: string[] = [];
		let shown = address;
		const frame = { url: () => shown, isDetached: () => false, goto: async (url: string) => void moved.push((shown = url)) };
		const page = { isClosed: () => false, frames: () => [frame], mainFrame: () => frame, on: () => undefined, off: () => undefined };
		const context = { pages: () => [page], on: () => undefined, cookies: async () => [], route: async () => undefined, routeWebSocket: async () => undefined };
		await installPhiGuard(context as never, fakeEvents(), { ...fakePhiList(() => []), all: () => [ENTRY] });
		expect(moved).toEqual(["about:blank"]);
	});

	test("an open new tab page shows no address, title or text, and no recording starts", async () => {
		const { ctx } = at("chrome://newtab/");
		Object.assign(ctx, { phiSites: [], listedSites: [ENTRY] });
		expect(await listTabs(ctx)).not.toContain("chrome://");
		expect(await pingText(ctx.page(), { errors: 0, warnings: 0 }, [], [ENTRY])).not.toContain("chrome://");
		expect((await dispatch(async () => ({ result: "TILES" }), snapshotSpec, args(snapshotSpec), ctx, allowedGate())).text).toContain(NEW_TAB_ERROR);
		expect((await dispatch(async () => ({ result: "TILES" }), videoStartSpec, args(videoStartSpec), ctx, allowedGate())).text).toContain(RECORDING_NEW_TAB_ERROR);
	});

	test("a recording that runs is discarded when a new tab page opens", async () => {
		const { ctx } = at("chrome://newtab/");
		const view = { ...fakePhiList(() => []), all: () => [ENTRY] };
		ctx.state.tracing = true;
		await prepareVerb({ ctx, events: ctx.events, state: {}, checkedAt: 0, guard: undefined, unguarded: false, launchSites: [], handle: { context: ctx.context } } as unknown as Session, view);
		expect(ctx.state.tracing).toBe(false);
		let opened = 0;
		const frame = { url: () => "chrome://newtab/", isDetached: () => false };
		const page = { isClosed: () => false, frames: () => [frame], mainFrame: () => frame, on: () => undefined, off: () => undefined };
		await installPhiGuard({ pages: () => [page], on: () => undefined, cookies: async () => [] } as never, fakeEvents(), view, () => void (opened += 1));
		expect(opened).toBe(1);
	});

	test("the allowed entry itself and its source stay open, and an empty list closes nothing", () => {
		expect(blockedAddress(`${ENTRY}/chart`, [], [ENTRY])).toBeUndefined();
		expect(blockedAddress(`view-source:${ENTRY}/chart`, [], [ENTRY])).toBeUndefined();
		for (const address of BROWSER_PAGES) expect(blockedAddress(address, [], [])).toBeUndefined();
	});
});
