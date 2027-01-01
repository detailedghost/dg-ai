import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PHI_HIDDEN } from "@dg/common";
import { afterEach, beforeEach } from "bun:test";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import attach from "../../../src/pw/commands/attach/run";
import attachSpec from "../../../src/pw/commands/attach/spec";
import cookieGet from "../../../src/pw/commands/cookie-get/run";
import pdf from "../../../src/pw/commands/pdf/run";
import pdfSpec from "../../../src/pw/commands/pdf/spec";
import screenshot from "../../../src/pw/commands/screenshot/run";
import screenshotSpec from "../../../src/pw/commands/screenshot/spec";
import evaluate from "../../../src/pw/commands/eval/run";
import evalSpec from "../../../src/pw/commands/eval/spec";
import cookieGetSpec from "../../../src/pw/commands/cookie-get/spec";
import cookieList from "../../../src/pw/commands/cookie-list/run";
import cookieListSpec from "../../../src/pw/commands/cookie-list/spec";
import goto from "../../../src/pw/commands/goto/spec";
import pressSpec from "../../../src/pw/commands/press/spec";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
import stateSave from "../../../src/pw/commands/state-save/run";
import stateSaveSpec from "../../../src/pw/commands/state-save/spec";
import stateLoad from "../../../src/pw/commands/state-load/run";
import stateLoadSpec from "../../../src/pw/commands/state-load/spec";
import tracingStart from "../../../src/pw/commands/tracing-start/run";
import tracingStop from "../../../src/pw/commands/tracing-stop/run";
import tracingStopSpec from "../../../src/pw/commands/tracing-stop/spec";
import videoStop from "../../../src/pw/commands/video-stop/run";
import videoStopSpec from "../../../src/pw/commands/video-stop/spec";
import tracingStartSpec from "../../../src/pw/commands/tracing-start/spec";
import videoStartSpec from "../../../src/pw/commands/video-start/spec";
import tabNewSpec from "../../../src/pw/commands/tab-new/spec";
import { blocksSites, NO_BLOCK_ENGINE_ERROR, type LaunchSpec, start } from "../../../src/pw/core/browser";
import { BLOOD_RUNNING_ERROR, BLOOD_START_ERROR } from "../../../src/pw/core/blood";
import { phiLaunchArgs } from "../../../src/utils/phi-block";
import { DELETED_NOTE, type DispatchOptions, dispatch, pingReply } from "../../../src/pw/core/dispatch";
import { attach as attachEvents } from "../../../src/pw/core/events";
import { blockedAddress, browserInternal, isNewTab, phiOrigin, shownPage } from "../../../src/pw/core/phi";
import { configPhiList, RUN_CODE_ERROR, TRACE_DISCARDED_ERROR, TRACE_REFUSED_ERROR, UNGUARDED_ERROR, VIDEO_DISCARDED_ERROR } from "../../../src/pw/core/phi-guard";
import { publishPrivate, writePrivate } from "../../../src/pw/core/files";
import { resolveOutput } from "../../../src/pw/core/response";
import { addRoute, buildRoute } from "../../../src/pw/core/routes";
import { canGuard, checkBeforeKill, checkFiles, closeSession, openSession, ping, prepareVerb, registerSession, type Session } from "../../../src/pw/core/session";
import { visibleCookies } from "../../../src/pw/core/cookies";
import { visibleState } from "../../../src/pw/core/states";
import { buildStartArgs } from "../../../src/pw/core/windows";
import type { DaemonHandler } from "../../../src/pw/core/spec";
import { argsFor, clientEnv, FakePage, fakeCtx, fakeEvents, fakePhiList, gateOptions, useTempScratch } from "../../../src/pw/test-support";

const scratch = useTempScratch();
const sites = ["https://ehr.test"];
const options = (overrides: Partial<DispatchOptions> = {}): DispatchOptions => gateOptions({ phiSites: sites, ...overrides });

/** Gives the first value to the check before the verb and the second one to each check after it. */
const later = <T>(before: T, after: () => T): (() => T) => {
	let reads = 0;
	return () => (reads++ === 0 ? before : after());
};

function refusesBeforeRunning(spec: Parameters<typeof dispatch>[1], argv: string[], overrides: Partial<DispatchOptions> = {}) {
	return async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return {};
		};
		const out = await dispatch(handler, spec, argsFor(spec, ...argv), ctx, options(overrides));
		return { ran, out };
	};
}

describe("an address that dg's own browser would open", () => {
	test.each([
		"https://ehr.test/chart/42?name=jane",
		"http://ehr.test:8080/",
		"https://app.ehr.test/",
		"ehr.test/chart",
		"https://EHR.test./",
	])("refuses %s before the browser runs, names the site and promises no allowance", async (address) => {
		const { ran, out } = await refusesBeforeRunning(goto, [address])();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("ehr.test");
		expect(out.text).not.toMatch(/can allow|allow this site|allow it/i);
		expect(out.text).not.toContain("jane");
		expect(out.text).not.toContain("chart");
	});

	test("refuses a new tab on a listed address", async () => {
		const { ran, out } = await refusesBeforeRunning(tabNewSpec, ["https://ehr.test/"])();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
	});

	test("does not read the new tab page of the browser while the list is not empty", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		(page as unknown as { url(): string }).url = () => "chrome://newtab/";
		let ran = false;
		const handler: DaemonHandler = async () => {
			ran = true;
			return {};
		};
		const out = await dispatch(handler, snapshotSpec, argsFor(snapshotSpec), ctx, options());
		expect(ran).toBe(false);
		expect(out.text).toContain("new tab page");
	});

	test.each(["chrome://newtab", "chrome://new-tab-page/", "CHROME://NEWTAB", "chrome-untrusted://new-tab-page/", "edge://newtab", "view-source:chrome://newtab"])(
		"refuses goto and tab-new to the new tab page %s while the list is not empty",
		async (address) => {
			for (const spec of [goto, tabNewSpec]) {
				const { ran, out } = await refusesBeforeRunning(spec, [address])();
				expect(ran).toBe(false);
				expect(out.exitCode).toBe(1);
				expect(out.text).toContain("Pages of the browser itself");
			}
		},
	);

	test("opens the new tab page when the list is empty", async () => {
		const { ran } = await refusesBeforeRunning(goto, ["chrome://newtab"], { phiSites: [] })();
		expect(ran).toBe(true);
	});

	test.each(["chrome://newtab/", "chrome://history/", "view-source:chrome://history/"])("drops the result of a read when the tab showed %s while it ran", async (address) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.url = () => "https://other.test/";
		const handler: DaemonHandler = async () => {
			page.navigated(address);
			page.navigated("https://other.test/");
			return { result: "jane-doe" };
		};

		const out = await dispatch(handler, snapshotSpec, argsFor(snapshotSpec), ctx, options());

		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("new tab page");
		expect(out.text).not.toContain("jane-doe");
	});

	test("gives no snapshot, title or address of the new tab page that the person opened", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		(page as unknown as { url(): string }).url = () => "chrome://newtab/";
		const noSnapshot: DaemonHandler = async () => ({ snapshot: true });
		const out = await dispatch(noSnapshot, pressSpec, argsFor(pressSpec, "Tab"), ctx, options());
		expect(out.text).not.toContain("chrome://");
		expect(out.text).not.toContain("[Snapshot]");
		expect(page.snapshotCalls.length).toBe(0);
	});

	test("drops the reply when a host joined the list while the verb ran and the browser has no block for it", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({ result: "PHI-BODY" }), goto, argsFor(goto, "https://other.test/"), ctx, options({ phiSites: ["https://ehr.test"], launchSites: ["https://ehr.test"], recheck: later(sites, () => ["https://ehr.test", "https://new.test"]) }));
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("close this browser and open it again");
		expect(out.text).not.toContain("PHI-BODY");
	});

	test("deletes a file that the verb saved before the stale-list error", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(
			async () => {
				writePrivate(path.join(scratch.dir, "shot-1.png"), "PHI-PIXELS");
				return { result: "PHI-BODY" };
			},
			goto,
			argsFor(goto, "https://other.test/"),
			ctx,
			options({ phiSites: ["https://ehr.test"], launchSites: ["https://ehr.test"], recheck: later(sites, () => ["https://ehr.test", "https://new.test"]) }),
		);
		expect(out.text).toContain("close this browser and open it again");
		expect(existsSync(path.join(scratch.dir, "shot-1.png"))).toBe(false);
		expect(out.text).not.toContain("PHI-BODY");
	});

	test("deletes each file that the verb saved outside or below the output directory", async () => {
		const { ctx } = fakeCtx(path.join(scratch.dir, "out"));
		const outside = path.join(scratch.dir, "elsewhere", "shot.png");
		const nested = path.join(scratch.dir, "out", "sub", "page.yml");
		const handler: DaemonHandler = async (own) => {
			await publishPrivate(resolveOutput(own.outputDir, outside), async (staging) => writeFileSync(staging, "PHI-PIXELS"));
			writePrivate(resolveOutput(own.outputDir, "sub/page.yml"), "PHI-TEXT");
			return {};
		};
		const out = await dispatch(handler, goto, argsFor(goto, "https://other.test/"), ctx, options({ recheck: later(sites, () => ["https://ehr.test", "https://new.test"]) }));
		expect(out.text).toContain(DELETED_NOTE);
		expect([outside, nested].filter((file) => existsSync(file))).toEqual([]);
	});

	test("runs nothing while a listed page could not be closed", async () => {
		const { ran, out } = await refusesBeforeRunning(pressSpec, ["x"], { blockError: "still open" })();
		expect(ran).toBe(false);
		expect(out.text).toContain("still open");
	});

	test("drops the reply when a host that the browser blocks joined the list again while the verb ran", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({ result: "PHI-BODY" }), CODE_COMMAND.spec, argsFor(CODE_COMMAND.spec, "x"), ctx, options({ phiSites: [], launchSites: sites, recheck: () => sites, changed: () => true }));
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("run the command again");
		expect(out.text).not.toContain("PHI-BODY");
	});

	test("keeps a notice for the next reply that can show it", async () => {
		const page = new FakePage();
		const waiting = { announced: ["- [login withheld]"], tab: ["- Downloaded a.pdf to /out/a.pdf"] };
		const { ctx } = fakeCtx(scratch.dir, page, { drainAnnouncements: () => waiting.announced.splice(0), drainNotices: () => waiting.tab.splice(0) });
		const run = (overrides: Partial<DispatchOptions>) => dispatch(async () => ({ result: "ok" }), goto, argsFor(goto, "https://other.test/"), ctx, options(overrides));
		expect((await run({ raw: true })).text).toBe("ok");
		const shown = (await run({})).text;
		expect(shown).toContain("login withheld");
		expect(shown).toContain("Downloaded a.pdf");
		expect((await run({})).text).not.toContain("login withheld");
	});

	test("shows a withheld login also with a refusal and a dropped reply", async () => {
		const announced = { drainAnnouncements: () => ["- [login withheld]"] };
		for (const overrides of [{ blockError: "still open" }, { changed: later(false, () => true) }]) {
			const { ctx } = fakeCtx(scratch.dir, new FakePage(), announced);
			const out = await dispatch(async () => ({}), goto, argsFor(goto, "https://other.test/"), ctx, options(overrides));
			expect(out.exitCode).toBe(1);
			expect(out.text).toContain("login withheld");
		}
	});

	test("names no file when the verb saved none", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({}), goto, argsFor(goto, "https://other.test/"), ctx, options({ phiSites: ["https://ehr.test"], launchSites: ["https://ehr.test"], recheck: later(sites, () => ["https://ehr.test", "https://new.test"]) }));
		expect(out.text).not.toContain("saved");
	});

	test("drops the reply when the list cannot be read after the verb", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({ result: "PHI-BODY" }), goto, argsFor(goto, "https://other.test/"), ctx, options({ recheck: later(sites, () => { throw new Error("unreadable"); }) }));
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("PHI-BODY");
	});

	test("refuses every verb when the list holds a host that the browser started without", async () => {
		const { ran, out } = await refusesBeforeRunning(goto, ["https://other.test/"], { phiSites: ["https://ehr.test", "https://new.test"], launchSites: ["https://ehr.test"] })();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("close this browser and open it again");
	});

	test("keeps working when the list only adds a port or a subdomain of a launched host", async () => {
		const { ran } = await refusesBeforeRunning(goto, ["https://other.test/"], { phiSites: ["https://ehr.test", "http://ehr.test:81", "https://a.ehr.test"], launchSites: ["https://ehr.test"] })();
		expect(ran).toBe(true);
	});

	test.each(["chrome://history", "chrome://downloads", "about:history"])("refuses the browser page %s while the list is not empty", async (address) => {
		const { ran, out } = await refusesBeforeRunning(goto, [address])();
		expect(ran).toBe(false);
		expect(out.text).toContain("Pages of the browser itself");
	});

	test.each(["https://other.test/", "about:blank", "http://notehr.test/"])("opens %s as before", async (address) => {
		const { ran, out } = await refusesBeforeRunning(goto, [address])();
		expect(ran).toBe(true);
		expect(out.exitCode).toBe(0);
	});

	test("opens a listed address when the list is empty", async () => {
		const { ran } = await refusesBeforeRunning(goto, ["https://ehr.test/"], { phiSites: [] })();
		expect(ran).toBe(true);
	});

	test("keeps no page data in the refusal of a blob address", () => {
		expect(phiOrigin("blob:https://ehr.test/6d2f", sites)).toBe("https://ehr.test");
		expect(phiOrigin("view-source:https://ehr.test/x?name=jane", sites)).toBe("https://ehr.test");
		expect(phiOrigin("about:blank", sites, "https://ehr.test/chart")).toBe("https://ehr.test");
		expect(phiOrigin("about:blank", sites)).toBeUndefined();
	});

	test("names a browser page and a listed host for the guard", () => {
		expect(blockedAddress("chrome://history", sites, sites)).toBe("a browser page");
		expect(blockedAddress("chrome-error://chromewebdata/", sites, sites)).toBeUndefined();
		expect(blockedAddress("https://ehr.test:8443/x", sites, sites)).toBe("https://ehr.test:8443");
		expect(blockedAddress("chrome://history", [], [])).toBeUndefined();
		expect(browserInternal("about:blank")).toBe(false);
	});
});

describe("the new tab page of Edge", () => {
	test.each(["https://ntp.msn.com/edge/ntp", "https://ntp.msn.com/", "https://NTP.MSN.COM/edge/ntp?locale=en-US&startpage=1", "view-source:https://ntp.msn.com/edge/ntp"])("%s is a new tab page", (address) => {
		expect(isNewTab(address)).toBe(true);
	});

	test.each(["https://ntp.msn.com.example.test/", "https://www.msn.com/", "http://ntp.msn.com.evil.test/edge/ntp", "https://example.test/ntp.msn.com"])("%s is not", (address) => {
		expect(isNewTab(address)).toBe(false);
	});

	test("goto refuses it while the list is not empty and opens it when the list is empty", async () => {
		const refused = await refusesBeforeRunning(goto, ["https://ntp.msn.com/edge/ntp"])();
		expect(refused.ran).toBe(false);
		const open = await refusesBeforeRunning(goto, ["https://ntp.msn.com/edge/ntp"], { phiSites: [], launchSites: [] })();
		expect(open.ran).toBe(true);
	});
});

describe("recordings and the new tab page", () => {
	const withNewTab = (page: FakePage) => Object.assign(page, { url: () => "chrome://newtab/" });

	test.each([[tracingStartSpec], [videoStartSpec]])("%p is refused while a new tab page is open and the list is not empty", async (spec) => {
		const ctx = fakeCtx(scratch.dir).ctx;
		(ctx.context as unknown as { pages(): unknown[] }).pages = () => [withNewTab(new FakePage())];
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), spec, argsFor(spec), ctx, options());
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("new tab page");
	});

	test("a video starts when no new tab page is open", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		await dispatch(async () => ((ran = true), {}), videoStartSpec, argsFor(videoStartSpec), ctx, options());
		expect(ran).toBe(true);
	});

	test("tracing-start is refused before its handler runs while the list is not empty, and gives the reason and the next step", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), tracingStartSpec, argsFor(tracingStartSpec), ctx, options());
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(TRACE_REFUSED_ERROR);
		expect(out.text).toContain("Next:");
		expect(out.text).not.toMatch(/\b(remove|edit)\b/i);
	});

	test("tracing-start runs when the list is empty", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let ran = false;
		await dispatch(async () => ((ran = true), {}), tracingStartSpec, argsFor(tracingStartSpec), ctx, options({ phiSites: [] }));
		expect(ran).toBe(true);
	});
});

describe("run-code, and a browser that dg cannot guard", () => {
	test("run-code is refused while the list is not empty and runs when it is empty", async () => {
		const blocked = await refusesBeforeRunning(CODE_COMMAND.spec, ["async (page) => 1"])();
		expect(blocked.ran).toBe(false);
		expect(blocked.out.text).toContain(RUN_CODE_ERROR);
		const free = await refusesBeforeRunning(CODE_COMMAND.spec, ["async (page) => 1"], { phiSites: [] })();
		expect(free.ran).toBe(true);
	});

	test("every verb is refused in an unguarded browser while the list is not empty", async () => {
		const { ran, out } = await refusesBeforeRunning(goto, ["https://other.test/"], { unguarded: true })();
		expect(ran).toBe(false);
		expect(out.text).toContain(UNGUARDED_ERROR);
		const attached = await refusesBeforeRunning(goto, ["https://other.test/"], { unguarded: true, launchSites: [] })();
		expect(attached.ran).toBe(false);
		expect(attached.out.text).toContain(UNGUARDED_ERROR);
		const free = await refusesBeforeRunning(goto, ["https://other.test/"], { unguarded: true, phiSites: [] })();
		expect(free.ran).toBe(true);
	});

	const launch = (overrides: Partial<LaunchSpec>): LaunchSpec => ({
		name: "t",
		key: "t",
		socketPath: "/tmp/t.sock",
		cwd: "/work",
		outputDir: "/tmp/out",
		mode: "local",
		browser: "chromium",
		headless: true,
		scratch: true,
		codegen: false,
		profileDir: null,
		...overrides,
	});

	test("an attached browser, Firefox and WebKit cannot be guarded; a dg browser can", () => {
		expect(canGuard(launch({ mode: "cdp", browser: "chrome", cdpUrl: "http://127.0.0.1:9222" }))).toBe(false);
		expect(canGuard(launch({ mode: "cdp", browser: "chrome", cdpUrl: "http://127.0.0.1:9222", winPid: 7 }))).toBe(true);
		expect(canGuard(launch({ browser: "firefox" }))).toBe(false);
		expect(canGuard(launch({ browser: "webkit" }))).toBe(false);
		expect(canGuard(launch({ browser: "chrome" }))).toBe(true);
		expect(canGuard(launch({ browser: "msedge" }))).toBe(true);
	});

	test("a session does not attach to a browser while the list is not empty", async () => {
		const list = fakePhiList(() => sites);
		await expect(openSession(launch({ mode: "cdp", browser: "chrome", cdpUrl: "http://127.0.0.1:9222" }), list)).rejects.toThrow(UNGUARDED_ERROR);
	});

	test.each([
		["a local browser", {}],
		["an attached browser", { mode: "cdp", browser: "chrome", cdpUrl: "http://127.0.0.1:9222" }],
	] as const)("%s does not start when the list broke after the first read", async (_name, over) => {
		const broken = fakePhiList(() => [], () => "config.toml cannot be read: bad toml");
		await expect(openSession(launch(over), broken)).rejects.toThrow("bad toml");
	});

	test.each(["firefox", "webkit"] as const)("%s does not start while the list is not empty", async (browser) => {
		await expect(start(launch({ browser }), sites)).rejects.toThrow(NO_BLOCK_ENGINE_ERROR);
	});

	test("the launch flag maps every listed host and its subdomains to NOTFOUND", () => {
		expect(phiLaunchArgs(["https://ehr.test", "http://ehr.test:8080"])).toEqual(["--host-resolver-rules=MAP ehr.test ~NOTFOUND,MAP ehr.test. ~NOTFOUND,MAP *.ehr.test ~NOTFOUND,MAP *.ehr.test. ~NOTFOUND,MAP dg-flag-canary.invalid 127.0.0.1:1"]);
		expect(phiLaunchArgs([])).toEqual([]);
	});

	test("the Windows browser that dg starts gets the same flag", async () => {
		const base = { port: 9222, profileDir: "C:\\p", headless: false, phiSites: [] };
		expect(await buildStartArgs({ ...base, phiSites: sites })).toContain(phiLaunchArgs(sites)[0] as string);
		expect((await buildStartArgs(base)).some((arg) => arg.startsWith("--host-resolver-rules"))).toBe(false);
	});
});

describe("attach", () => {
	let root: string;
	let previous: string | undefined;
	beforeEach(() => {
		previous = process.env["DG_HOME"];
		root = mkdtempSync(path.join(tmpdir(), "pw-attach-"));
		mkdirSync(path.join(root, "config"), { recursive: true });
		writeFileSync(path.join(root, "config", "config.toml"), '[pw]\nphi_sites = ["https://ehr.test"]\n');
		process.env["DG_HOME"] = root;
	});
	afterEach(() => {
		if (previous === undefined) delete process.env["DG_HOME"];
		else process.env["DG_HOME"] = previous;
		rmSync(root, { recursive: true, force: true });
	});

	test("refuses to attach while the list is not empty", async () => {
		const env = clientEnv();
		const code = await attach(argsFor(attachSpec, "--cdp=http://127.0.0.1:9222"), env);
		expect(code).toBe(1);
		expect(env.stderr.join()).toContain(UNGUARDED_ERROR);
	});
});

describe("the list in a running browser", () => {
	test("reads again after a second and keeps the last list when the file breaks", () => {
		let now = 0;
		let reads = 0;
		let broken = false;
		const list = configPhiList(() => {
			reads++;
			if (broken) throw new Error("bad toml");
			return reads === 1 ? [] : sites;
		}, () => now);
		expect(list.get()).toEqual([]);
		now = 500;
		expect(list.get()).toEqual([]);
		now = 1_000;
		expect(list.get()).toEqual(sites);
		broken = true;
		expect(list.refresh()).toEqual(sites);
	});

	test("a read that fails after a good read names the error until the next good read", () => {
		let mode: "good" | "bad" = "good";
		const list = configPhiList(() => {
			if (mode === "bad") throw new Error("bad toml at line 3");
			return sites;
		}, () => 0, () => true);
		expect(list.failure()).toBeUndefined();
		mode = "bad";
		expect(list.refresh()).toEqual(sites);
		expect(list.failure()).toContain("bad toml at line 3");
		mode = "good";
		list.refresh();
		expect(list.failure()).toBeUndefined();
	});

	test("tells each change to its listener at once, also one that a check of an address reads", () => {
		let now = 0;
		let current: string[] = [];
		const list = configPhiList(() => current, () => now, () => true);
		const seen: (readonly string[])[] = [];
		list.onChange(() => seen.push(list.get()));
		list.refresh();
		current = sites;
		now = 1_000;
		list.get();
		current = [];
		list.refresh();
		expect(seen).toEqual([sites, []]);
	});

	test("a file that is gone while the last list was not empty counts as a failed read", () => {
		let present = true;
		const list = configPhiList(() => (present ? sites : []), () => 0, () => present);
		present = false;
		expect(list.refresh()).toEqual(sites);
		expect(list.failure()).toContain("config.toml");
		present = true;
		expect(list.refresh()).toEqual(sites);
		expect(list.failure()).toBeUndefined();
	});

	test("a file that is gone counts as a failed read also when its list was empty", () => {
		let present = true;
		const list = configPhiList(() => [], () => 0, () => present);
		present = false;
		list.refresh();
		expect(list.failure()).toContain("the file is gone");
		list.refresh();
		expect(list.failure()).toContain("the file is gone");
		present = true;
		list.refresh();
		expect(list.failure()).toBeUndefined();
	});

	test("a file that appears later and goes again counts as a failed read", () => {
		let present = false;
		const list = configPhiList(() => [], () => 0, () => present);
		present = true;
		list.refresh();
		present = false;
		list.refresh();
		expect(list.failure()).toContain("the file is gone");
	});

	test("a missing file reads as an empty list while no list was ever set", () => {
		const list = configPhiList(() => [], () => 0, () => false);
		expect(list.refresh()).toEqual([]);
		expect(list.failure()).toBeUndefined();
	});
});

describe("a text of an unlisted page that names a listed host", () => {
	const text = "Moved to https://ehr.test/chart?name=jane";

	test("is hidden in the page title", async () => {
		const page = new FakePage();
		page.navigated("https://ok.test/");
		(page as unknown as { title(): Promise<string> }).title = async () => text;
		expect(await shownPage(page as never, sites, sites)).toEqual({ url: "https://ok.test/", title: `(${PHI_HIDDEN})`, listed: false });
		expect((await shownPage(page as never, [], [])).title).toBe(text);
	});

	test("is hidden in the error of a navigation that another one replaced", async () => {
		const failing: DaemonHandler = async () => {
			throw new Error(`Navigation is interrupted by another navigation to "https://ehr.test/chart?name=jane"`);
		};
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(failing, goto, argsFor(goto, "https://ok.test/"), ctx, options());
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toMatch(/jane|chart/);
	});
});

describe("the check before each verb", () => {
	const sessionWith = (events: Parameters<typeof fakeCtx>[2] = {}): Session => {
		const { ctx } = fakeCtx(scratch.dir, undefined, events);
		return { handle: undefined as never, ctx, events: ctx.events, state: {}, guard: undefined, unguarded: false, blood: undefined, launchSites: sites, checkedAt: 0 };
	};
	const list = fakePhiList(() => sites);

	test("discards a trace that started while the list was empty, and tracing-stop can say so", async () => {
		const session = sessionWith();
		session.ctx.state.tracing = true;
		await prepareVerb(session, list);
		expect(session.ctx.state.tracing).toBe(false);
		expect(session.ctx.state.traceDiscarded).toBe(true);
	});

	const noCode = async (session: Session, gate: Awaited<ReturnType<typeof prepareVerb>>) => {
		let ran = false;
		const out = await dispatch(async () => ((ran = true), {}), CODE_COMMAND.spec, argsFor(CODE_COMMAND.spec, "x"), session.ctx, options({ ...gate }));
		return { ran, text: out.text };
	};

	test("runs no code when a site joined the list while the check before the verb worked", async () => {
		let current: string[] = [];
		let checks = 0;
		const guard = { enforce: async () => void (checks++, (current = sites)), clearFailure: () => undefined, blockFailure: () => undefined };
		const session = { ...sessionWith(), guard };
		const { ran, text } = await noCode(session, await prepareVerb(session, fakePhiList(() => current)));
		expect(ran).toBe(false);
		expect(text).toContain("run-code is refused");
		expect(checks).toBe(2);
	});

	test("runs nothing when a site joined the list while dispatch asked for the page that opened a tab", async () => {
		const session = sessionWith();
		let current = sites;
		(session.ctx.page() as unknown as { opener(): Promise<null> }).opener = async () => ((current = [...sites, "https://late.test"]), null);
		let ran = false;
		const moving = fakePhiList(() => current);
		const out = await dispatch(async () => ((ran = true), {}), goto, argsFor(goto, "https://late.test/"), session.ctx, options({ ...(await prepareVerb(session, moving)) }));
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
	});

	test("runs nothing when the list changes during each check", async () => {
		let checks = 0;
		const guard = { enforce: async () => void checks++, clearFailure: () => undefined, blockFailure: () => undefined };
		const session = { ...sessionWith(), guard };
		const { ran, text } = await noCode(session, await prepareVerb(session, fakePhiList(() => (checks % 2 === 0 ? [] : sites))));
		expect(ran).toBe(false);
		expect(text).toContain("config.toml changes all the time");
	});

	const withTraceStop = (session: Session, stop: (saving?: { path: string }) => Promise<void>): void => {
		Object.defineProperty(session.ctx.context, "tracing", { value: { start: async () => undefined, stop } });
	};

	test("stops a trace again when the first stop failed, also with an empty list, and saves no file before that", async () => {
		const session = sessionWith();
		let current = sites;
		let stops = 0;
		withTraceStop(session, async () => {
			if (++stops === 1) throw new Error("busy");
		});
		session.ctx.state.tracing = true;
		const moving = fakePhiList(() => current);
		await prepareVerb(session, moving);
		await expect(tracingStop(session.ctx, argsFor(tracingStopSpec))).rejects.toThrow(TRACE_DISCARDED_ERROR);
		expect(stops).toBe(1);
		current = [];
		await prepareVerb(session, moving);
		expect(stops).toBe(2);
		await expect(tracingStop(session.ctx, argsFor(tracingStopSpec))).rejects.toThrow(TRACE_DISCARDED_ERROR);
		await tracingStart(session.ctx, argsFor(tracingStartSpec));
		await prepareVerb(session, moving);
		expect(session.ctx.state.tracing).toBe(true);
	});

	test("saves no trace when a site joined the list while tracing-stop wrote it", async () => {
		const session = sessionWith();
		withTraceStop(session, async () => {
			session.ctx.state.traceDiscarded = true;
		});
		session.ctx.state.tracing = true;
		await expect(tracingStop(session.ctx, argsFor(tracingStopSpec))).rejects.toThrow(TRACE_DISCARDED_ERROR);
		expect(readdirSync(scratch.dir)).toEqual([]);
	});

	test("stops a video again when the first stop failed, also with a list that lost the site", async () => {
		const session = { ...sessionWith(), launchSites: [] };
		let stops = 0;
		const page = { isClosed: () => false, screencast: { stop: async () => {
			if (++stops === 1) throw new Error("busy");
		} } };
		session.ctx.state.video = { page: page as never, file: path.join(scratch.dir, "video.webm"), recording: path.join(scratch.dir, ".pw-y", "video.webm") };
		let current = sites;
		const moving = fakePhiList(() => current);
		await prepareVerb(session, moving);
		await expect(videoStop(session.ctx, argsFor(videoStopSpec))).rejects.toThrow(VIDEO_DISCARDED_ERROR);
		current = [];
		await prepareVerb(session, moving);
		expect(stops).toBe(2);
		expect(session.ctx.state.video).toBeUndefined();
	});

	test("deletes a discarded video that a slow stop writes after the check gave up on it", async () => {
		const session = { ...sessionWith(), launchSites: [] };
		const recording = path.join(scratch.dir, ".pw-slow", "video.webm");
		const slow = Promise.withResolvers<void>();
		let stops = 0;
		const stop = async () => {
			stops++;
			await slow.promise;
			mkdirSync(path.dirname(recording), { recursive: true });
			writeFileSync(recording, "PHI-PIXELS");
		};
		session.ctx.state.video = { page: { isClosed: () => true, screencast: { stop } } as never, file: path.join(scratch.dir, "video.webm"), recording };
		await prepareVerb(session, list);
		await prepareVerb(session, list);
		expect(stops).toBe(1);
		slow.resolve();
		await Bun.sleep(20);
		expect(existsSync(path.dirname(recording))).toBe(false);
		await prepareVerb(session, list);
		expect(session.ctx.state.video).toBeUndefined();
	}, 15_000);

	test("forgets a discarded video of a closed tab, whose stop can never work", async () => {
		const session = { ...sessionWith(), launchSites: [] };
		const page = { isClosed: () => true, screencast: { stop: async () => Promise.reject(new Error("closed")) } };
		session.ctx.state.video = { page: page as never, file: path.join(scratch.dir, "video.webm"), recording: path.join(scratch.dir, ".pw-z", "video.webm") };
		await prepareVerb(session, list);
		expect(session.ctx.state.video).toBeUndefined();
	});

	test("tells video-stop one time that the check discarded the video, and then that none records", async () => {
		const session = { ...sessionWith(), launchSites: [] };
		const page = { isClosed: () => false, screencast: { stop: async () => undefined } };
		session.ctx.state.video = { page: page as never, file: path.join(scratch.dir, "video.webm"), recording: path.join(scratch.dir, ".pw-d", "video.webm") };
		await prepareVerb(session, list);
		expect(session.ctx.state.video).toBeUndefined();
		await expect(videoStop(session.ctx, argsFor(videoStopSpec))).rejects.toThrow(VIDEO_DISCARDED_ERROR);
		await expect(videoStop(session.ctx, argsFor(videoStopSpec))).rejects.toThrow("No video recording in progress");
	});

	test.each([
		["another list", ["https://other.test"], undefined],
		["a failed read", [], "bad toml"],
	])("discards a trace and a video when the read after a verb saw %s that is gone at the next check", async (_name, added, problem) => {
		const session = sessionWith();
		let current: readonly string[] = [];
		let failure: string | undefined;
		withTraceStop(session, async () => undefined);
		const moving = fakePhiList(() => current, () => failure);
		const page = { isClosed: () => false, screencast: { stop: async () => undefined } };
		const start: DaemonHandler = async (ctx) => {
			ctx.state.tracing = true;
			ctx.state.video = { page: page as never, file: path.join(scratch.dir, "v.webm"), recording: path.join(scratch.dir, ".pw-v", "v.webm") };
			current = added;
			failure = problem;
			return {};
		};
		const out = await dispatch(start, goto, argsFor(goto, "https://ok.test/"), session.ctx, options({ ...(await prepareVerb(session, moving)) }));
		expect(out.exitCode).toBe(1);
		current = [];
		failure = undefined;
		await prepareVerb(session, moving);
		expect(session.ctx.state).toMatchObject({ tracing: false, traceDiscarded: true });
		expect(session.ctx.state.video).toBeUndefined();
	});

	test.each(["tracing-stop", "video-stop"] as const)("%s saves no file when the list changed while it stopped the recording", async (verb) => {
		const session = sessionWith();
		let current: readonly string[] = [];
		const moving = fakePhiList(() => current);
		const stop = async (saving?: { path: string }) => {
			if (saving) writeFileSync(saving.path, "PHI-TRACE");
			current = sites;
		};
		withTraceStop(session, stop);
		const gate = await prepareVerb(session, moving);
		const recording = path.join(scratch.dir, ".pw-s", "v.webm");
		mkdirSync(path.dirname(recording), { recursive: true });
		writeFileSync(recording, "PHI-PIXELS");
		session.ctx.state.tracing = true;
		session.ctx.state.video = { page: { screencast: { stop } } as never, file: path.join(scratch.dir, "v.webm"), recording };
		const [handler, spec] = verb === "video-stop" ? [videoStop, videoStopSpec] : [tracingStop, tracingStopSpec];
		const out = await dispatch(handler, spec, argsFor(spec), session.ctx, options({ ...gate }));
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("saved");
		expect(readdirSync(scratch.dir)).toEqual(verb === "video-stop" ? [] : [".pw-s"]);
	});

	test.each([
		[{ configError: "bad toml" }, "bad toml"],
		[{ clearError: "cookie store gone" }, "cookie store gone"],
		[{ blockError: "still open" }, "still open"],
		[{ unguarded: true }, UNGUARDED_ERROR],
		[{ launchSites: [] }, "close this browser and open it again"],
	])("the ping reads no page and fails with %j", async (problem, text) => {
		let read = false;
		const out = await pingReply(options(problem), async () => ((read = true), "PHI-TITLE"), fakeEvents());
		expect(read).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(text);
	});

	test("the ping drops a page header when the list changed while it read, and gives it otherwise", async () => {
		const read = async () => "PHI-TITLE";
		const moved = await pingReply(options({ changed: () => true }), read, fakeEvents());
		expect(moved).toMatchObject({ exitCode: 1 });
		expect(moved.text).not.toContain("PHI-TITLE");
		expect(await pingReply(options(), read, fakeEvents())).toEqual({ text: "PHI-TITLE", exitCode: 0 });
	});

	test("the ping checks the list also when no tab is open", async () => {
		let purged = 0;
		const session = sessionWith({ purgeDownloads: () => void purged++ });
		session.ctx.page = () => {
			throw new Error("No open tabs");
		};
		await expect(ping(session, list)).rejects.toThrow("No open tabs");
		expect(purged).toBeGreaterThan(0);
	});

	test.each([[true, 1], [false, 0]] as const)("the ping reads the page only after the check of the access said yes: %p", async (yes, reads) => {
		const session = sessionWith();
		const { page } = fakeCtx(scratch.dir);
		let answered = false;
		const seen: boolean[] = [];
		session.ctx.page = () => (seen.push(answered), page as never);
		const reply = await ping(session, list, async () => (await Bun.sleep(5), (answered = true), yes));
		expect(reply.exitCode).toBe(yes ? 0 : 1);
		expect(seen).toEqual(Array(reads).fill(true));
	});

	test("the ping reads the tab that is open after the check", async () => {
		const guard = { enforce: async () => void (session.ctx.page = () => after as never), clearFailure: () => undefined, blockFailure: () => undefined };
		const session: Session = { ...sessionWith(), guard };
		const after = fakeCtx(scratch.dir).page;
		after.navigated("https://ok.test/after");
		expect((await ping(session, list)).text).toContain("https://ok.test/after");
	});

	test("the ping also shows a withheld login, with a page header and with a refusal", async () => {
		const waiting = { drainAnnouncements: () => ["- [login withheld]"] };
		for (const overrides of [{}, { blockError: "still open" }])
			expect((await pingReply(options(overrides), async () => "HEADER", waiting)).text).toContain("login withheld");
	});

	test("tries a video that it could not delete again", async () => {
		const session = { ...sessionWith(), launchSites: [] };
		const folder = path.join(scratch.dir, "locked");
		const recording = path.join(folder, ".pw-x", "video.webm");
		mkdirSync(path.dirname(recording), { recursive: true });
		writeFileSync(recording, "PHI-PIXELS");
		session.ctx.state.video = { page: session.ctx.page(), file: path.join(folder, "video.webm"), recording };
		chmodSync(folder, 0o500);
		chmodSync(path.dirname(recording), 0o500);
		try {
			const gate = await prepareVerb(session, list);
			expect(gate.undeleted()).toEqual([recording]);
			const { ctx } = fakeCtx(scratch.dir);
			const out = await dispatch(async () => ({}), goto, argsFor(goto, "https://ok.test/"), ctx, options({ undeleted: gate.undeleted }));
			expect(out.exitCode).toBe(0);
			expect(out.text).toContain(recording);
		} finally {
			chmodSync(folder, 0o700);
			chmodSync(path.dirname(recording), 0o700);
		}
		await prepareVerb(session, list);
		expect(existsSync(recording)).toBe(false);
		expect(session.ctx.state.video).toBeUndefined();
	});

	test.each([
		["a site joined the list", ["https://other.test"], undefined],
		["the list could not be read", [], "bad toml"],
	])("drops the reply when %s for a moment while the verb ran", async (_name, added, problem) => {
		const session = sessionWith();
		let current = sites;
		let failure: string | undefined;
		const moving = fakePhiList(() => current, () => failure);
		const gate = await prepareVerb(session, moving);
		const handler: DaemonHandler = async () => {
			current = [...sites, ...added];
			failure = problem;
			await prepareVerb(session, moving);
			current = sites;
			failure = undefined;
			return { result: "PHI-BODY" };
		};
		const out = await dispatch(handler, goto, argsFor(goto, "https://ok.test/"), session.ctx, options({ ...gate }));
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("run the command again");
		expect(out.text).not.toContain("PHI-BODY");
	});

	test("deletes a download of a site that joined the list, also in a browser that has no guard", async () => {
		let purged = 0;
		await prepareVerb({ ...sessionWith({ purgeDownloads: () => void purged++ }), unguarded: true, launchSites: [] }, list);
		expect(purged).toBe(1);
	});
});

describe("a verb that goes on after its reply, because a dialog opened", () => {
	test.each([
		["eval", evaluate, evalSpec, ["1", "--filename=late.json"], true],
		["state-save", stateSave, stateSaveSpec, ["late.json"], true],
		["eval", evaluate, evalSpec, ["1", "--filename=late.json"], false],
	] as const)("%s writes its file only while the list did not change (%#)", async (_name, handler, spec, argv, changes) => {
		const dismissed = Promise.withResolvers<void>();
		const opened = Promise.resolve();
		const { ctx, page, context } = fakeCtx(scratch.dir, undefined, { watchDialog: () => ({ opened, dispose: () => undefined }), hasDialog: () => true });
		const late = async () => {
			await dismissed.promise;
			return { cookies: [], origins: [] };
		};
		Object.assign(page, { evaluate: late });
		Object.assign(context, { storageState: late });
		let moved = false;
		await dispatch(handler, spec, argsFor(spec, ...argv), ctx, options({ changed: () => moved }));
		moved = changes;
		dismissed.resolve();
		await Bun.sleep(5);
		expect(readdirSync(scratch.dir)).toEqual(changes ? [] : ["late.json"]);
	});
});

describe("the address of an unlisted page that holds a listed address", () => {
	test.each([
		["https://ok.test/go?next=https%3A%2F%2Fehr.test%2Fchart%2Fjane", "https://ok.test"],
		["https://ok.test/go?next=https%3A%2F%2Fother.test%2Fa", "https://ok.test/go?next=https%3A%2F%2Fother.test%2Fa"],
	])("shows %s as %s", async (address, shown) => {
		const { page } = fakeCtx(scratch.dir);
		page.url = () => address;
		expect((await shownPage(page as never, sites, sites)).url).toBe(shown);
	});
});

describe("a listed frame in an unlisted page", () => {
	const captures = [
		["screenshot", screenshot, screenshotSpec],
		["pdf", pdf, pdfSpec],
	] as const;

	test.each(captures)("%s keeps no file when the frame comes and goes while it runs", async (_name, handler, spec) => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const capture = async ({ path: file }: { path: string }) => {
			writeFileSync(file, "PHI-PIXELS");
			page.frameNavigated("https://ehr.test/chart");
			page.frameNavigated("about:blank");
		};
		Object.assign(page, { screenshot: capture, pdf: capture });
		const out = await dispatch(handler, spec, argsFor(spec), ctx, options());
		expect(out.exitCode).toBe(1);
		expect(out.text).not.toContain("chart");
		expect(readdirSync(scratch.dir)).toEqual([]);
	});

	test("a snapshot that a frame of a listed page was in is not written", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.ariaSnapshot = async () => {
			page.frameNavigated("https://ehr.test/chart");
			return "PHI-BODY";
		};
		const out = await dispatch(async () => ({ snapshot: true }), snapshotSpec, argsFor(snapshotSpec), ctx, options());
		expect(out.exitCode).toBe(1);
		expect(readdirSync(scratch.dir)).toEqual([]);
	});

	test("a frame that is still open when the verb begins counts, and an unlisted frame does not", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		page.subframes.push({ url: () => "https://other.test/ad" });
		const read = () => dispatch(async () => ({ result: "BODY" }), snapshotSpec, argsFor(snapshotSpec), ctx, options());
		expect((await read()).text).toContain("BODY");
		page.subframes.push({ url: () => "https://ehr.test/chart" });
		expect((await read()).text).not.toContain("BODY");
	});
});

describe("a file of a listed site that pw could not delete", () => {
	test.each(["video-stop", "tracing-stop"] as const)("is tried again and named after a %s that could not delete its recording", async (verb) => {
		const folder = path.join(scratch.dir, "out");
		mkdirSync(folder);
		const { ctx } = fakeCtx(folder);
		const events = attachEvents(Object.assign(new EventEmitter(), { pages: () => [] }) as never, folder, () => false);
		const session = { handle: {}, ctx: { ...ctx, events }, events, state: {}, guard: undefined, unguarded: false, launchSites: sites, checkedAt: 0 } as unknown as Session;
		let current: readonly string[] = [];
		const moving = fakePhiList(() => current);
		const recording = path.join(folder, ".pw-v", "v.webm");
		mkdirSync(path.dirname(recording));
		writeFileSync(recording, "PHI-PIXELS");
		const stop = async (saving?: { path: string }) => {
			if (saving) writeFileSync(saving.path, "PHI-TRACE");
			current = sites;
			chmodSync(folder, 0o500);
			for (const name of readdirSync(folder)) chmodSync(path.join(folder, name), 0o500);
		};
		const gate = await prepareVerb(session, moving);
		if (verb === "video-stop") session.ctx.state.video = { page: { screencast: { stop } } as never, file: path.join(folder, "v.webm"), recording };
		else {
			rmSync(path.dirname(recording), { recursive: true });
			session.ctx.state.tracing = true;
			(session.ctx.context as unknown as { tracing: unknown }).tracing = { stop };
		}
		const [handler, spec] = verb === "video-stop" ? [videoStop, videoStopSpec] : [tracingStop, tracingStopSpec];
		try {
			const out = await dispatch(handler, spec, argsFor(spec), session.ctx, options({ ...gate }));
			expect(out.text).toContain(path.join(folder, ".pw-"));
			expect(out.text).toContain("Ask the person to look at it and delete it");
		} finally {
			chmodSync(folder, 0o700);
			for (const name of readdirSync(folder)) chmodSync(path.join(folder, name), 0o700);
		}
		await prepareVerb(session, moving);
		expect(readdirSync(folder)).toEqual([]);
	});

	const kept = { undeleted: () => ["/out/download-1.bin"] };

	test.each([
		["a new host", { launchSites: [] }],
		["a broken config", { configError: "bad toml" }],
		["an attached browser", { unguarded: true }],
	])("is named when a verb and the ping are refused for %s", async (_name, problem) => {
		const { out } = await refusesBeforeRunning(snapshotSpec, [], { ...problem, ...kept })();
		const ping = await pingReply(options({ ...problem, ...kept }), async () => "PHI-TITLE", fakeEvents());
		for (const { text } of [out, ping]) {
			expect(text).toContain("/out/download-1.bin");
			expect(text).toContain("Ask the person to look at it and delete it");
		}
	});

	test.each([
		["run-code", CODE_COMMAND.spec, ["async (page) => 1"]],
		["tracing-start", tracingStartSpec, []],
		["a listed address", goto, ["https://ehr.test/"]],
	] as const)("is named one time when %s is refused, also in a raw reply", async (_name, spec, positionals) => {
		for (const raw of [false, true]) {
			const { ran, out } = await refusesBeforeRunning(spec, [...positionals], { ...kept, raw })();
			expect(ran).toBe(false);
			expect(out.text.split("/out/download-1.bin")).toHaveLength(2);
		}
	});

	test("is named by a ping that works, and not in the raw result of a verb", async () => {
		expect((await pingReply(options(kept), async () => "header", fakeEvents())).text).toContain("/out/download-1.bin");
		const { out } = await refusesBeforeRunning(goto, ["https://ok.test/"], { ...kept, raw: true })();
		expect(out).toMatchObject({ exitCode: 0 });
		expect(out.text).not.toContain("/out/download-1.bin");
	});

	test("is not named by the reply of a check that left it, because that tells what the check did", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		let files: string[] = [];
		const hiding = { ...goto, hidesOutcome: true as const };
		const out = await dispatch(async () => ((files = ["/out/new.bin"]), {}), hiding, argsFor(goto, "https://ok.test/"), ctx, options({ undeleted: () => files }));
		expect(out.text).not.toContain("/out/new.bin");
	});

	test("is named when the list changed while the verb ran", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({ result: "PHI-BODY" }), goto, argsFor(goto, "https://ok.test/"), ctx, options({ ...kept, changed: later(false, () => true) }));
		expect(out.text).toContain("/out/download-1.bin");
		expect(out.text).not.toContain("PHI-BODY");
	});
});

describe("the end of a session", () => {
	const ending = (over: { close?: () => Promise<void> } = {}) => {
		const context = Object.assign(new EventEmitter(), { pages: () => [] as never[] });
		let current: readonly string[] = [];
		let failure: string | undefined;
		const moving = fakePhiList(() => current, () => failure);
		const events = attachEvents(context as never, scratch.dir, (url) => phiOrigin(url, current) !== undefined);
		const { ctx } = fakeCtx(scratch.dir);
		const session = { handle: { context, close: over.close ?? (async () => undefined) }, ctx, events, state: {}, guard: undefined, unguarded: false, launchSites: [], checkedAt: 0 } as unknown as Session;
		const download = (saveAs: (file: string) => Promise<void>) => {
			const tab = Object.assign(new EventEmitter(), { mainFrame: () => undefined, url: () => "https://ok.test/", frames: () => [] });
			context.emit("page", tab);
			tab.emit("download", { suggestedFilename: () => "chart.pdf", url: () => "https://ehr.test/chart.pdf", cancel: async () => undefined, saveAs });
		};
		const save = async (file: string) => {
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, "PHI");
		};
		return { session, moving, context, download, save, grow: () => void (current = sites), fail: () => void (failure = "bad toml") };
	};
	const downloads = () => readdirSync(scratch.dir).filter((name) => name.startsWith("download-"));

	test("deletes a saved download of a host that joined the list after the last check", async () => {
		const { session, moving, download, save, grow } = ending();
		download(save);
		await Bun.sleep(5);
		expect(downloads()).toHaveLength(1);
		grow();
		expect(await closeSession(session, moving)).toEqual({ closed: true, left: "" });
		expect(downloads()).toEqual([]);
	});

	test("waits for a download that is still being saved, and deletes it", async () => {
		const { session, moving, download, save, grow } = ending();
		let saved = false;
		download(async (file) => {
			await Bun.sleep(50);
			await save(file);
			saved = true;
		});
		grow();
		await closeSession(session, moving);
		expect(saved).toBe(true);
		expect(downloads()).toEqual([]);
	});

	test("deletes the part of a download whose save does not end in time", async () => {
		const { session, moving, download, save, grow } = ending();
		download(async (file) => {
			await save(file);
			await new Promise(() => undefined);
		});
		grow();
		expect(await closeSession(session, moving)).toEqual({ closed: true, left: "" });
		expect(readdirSync(scratch.dir)).toEqual([]);
	});

	test("the check before a kill deletes a download at once and names one that changed", async () => {
		const { session, moving, download, save, grow } = ending();
		download(save);
		await Bun.sleep(5);
		const changed = path.join(scratch.dir, downloads()[0] as string);
		writeFileSync(changed, "my own notes");
		download(save);
		await Bun.sleep(5);
		expect(downloads()).toHaveLength(2);
		grow();
		expect(checkFiles(session, moving)).toContain(changed);
		expect(downloads()).toEqual([path.basename(changed)]);
	});

	test("the check before a kill answers after a canceled download ended, and names the copy that is left", async () => {
		const { session, moving, context, grow } = ending();
		const folder = path.join(scratch.dir, "browser");
		mkdirSync(folder);
		const copy = path.join(folder, "guid");
		writeFileSync(copy, "PHI");
		const tab = Object.assign(new EventEmitter(), { mainFrame: () => undefined, url: () => "https://ok.test/", frames: () => [] });
		context.emit("page", tab);
		let end = (): void => undefined;
		tab.emit("download", {
			suggestedFilename: () => "chart.pdf",
			url: () => "https://ehr.test/chart.pdf",
			cancel: async () => void setTimeout(() => end(), 50),
			delete: async () => undefined,
			path: async () => copy,
			saveAs: () => new Promise<void>((_resolve, reject) => (end = () => reject(new Error("canceled")))),
		});
		grow();
		chmodSync(folder, 0o500);
		try {
			expect(await checkBeforeKill(session, moving)).toContain(copy);
		} finally {
			chmodSync(folder, 0o700);
		}
	});

	test("a session that cannot register deletes a download of a site that joined the list, and keeps the first error", async () => {
		const { session, moving, download, save, grow } = ending();
		download(save);
		await Bun.sleep(5);
		grow();
		const failed = registerSession(session, moving, async () => {
			throw new Error("no socket");
		});
		expect(await failed.catch((error: Error) => error.message)).toBe("no socket");
		expect(downloads()).toEqual([]);
	});

	test("the check before a kill does not wait without end for a download", async () => {
		const { session, moving, download, save } = ending();
		download(async (file) => {
			await save(file);
			await new Promise(() => undefined);
		});
		const start = Date.now();
		expect(await checkBeforeKill(session, moving)).toBe("");
		expect(Date.now() - start).toBeLessThan(2_900);
	});

	test("names a download that it cannot delete", async () => {
		const { session, moving, download, save, grow } = ending();
		download(save);
		await Bun.sleep(5);
		grow();
		chmodSync(scratch.dir, 0o500);
		try {
			expect((await closeSession(session, moving)).left).toContain(downloads()[0] as string);
		} finally {
			chmodSync(scratch.dir, 0o700);
		}
	});

	test.each([[true], [false]])("deletes the running video only when the list changed: %p", async (changed) => {
		const { session, moving, grow } = ending();
		const recording = path.join(scratch.dir, ".pw-end", "video.webm");
		mkdirSync(path.dirname(recording));
		writeFileSync(recording, "PHI-PIXELS");
		session.ctx.state.video = { page: session.ctx.page(), file: path.join(scratch.dir, "video.webm"), recording };
		if (changed) grow();
		await closeSession(session, moving);
		expect(existsSync(recording)).toBe(!changed);
	});

	test("closes with a config that cannot be read, keeps an unlisted download and says that it is not checked", async () => {
		const { session, moving, download, save, fail } = ending();
		download(save);
		await Bun.sleep(5);
		fail();
		const { closed, left } = await closeSession(session, moving);
		expect(closed).toBe(true);
		expect(left).toContain("bad toml");
		expect(left).toContain(scratch.dir);
		expect(checkFiles(session, moving)).toBe(left);
		expect(downloads()).toHaveLength(1);
	});

	test("closes with a config that cannot be read and says nothing of downloads when there are none", async () => {
		const { session, moving, fail } = ending();
		fail();
		expect(await closeSession(session, moving)).toEqual({ closed: true, left: "" });
	});

	test("deletes the download also when the browser does not close", async () => {
		const { session, moving, download, save, grow } = ending({ close: async () => Promise.reject(new Error("stuck")) });
		download(save);
		await Bun.sleep(5);
		grow();
		expect((await closeSession(session, moving)).closed).toBe(false);
		expect(downloads()).toEqual([]);
	});
});

describe("a list that cannot be read in a running browser", () => {
	const broken = { configError: "config.toml cannot be read: bad toml at line 3" };

	test.each([[[]], [sites]])("refuses every verb, with the last list %j, names the config error and does not run the handler", async (last) => {
		const { ran, out } = await refusesBeforeRunning(snapshotSpec, [], { phiSites: last, launchSites: last, ...broken })();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("bad toml at line 3");
		expect(out.text).not.toContain("close this browser and open it again");
	});

	test("drops the reply when the list cannot be read after the verb and names the config error", async () => {
		const { ctx } = fakeCtx(scratch.dir);
		const out = await dispatch(async () => ({ result: "PHI-BODY" }), goto, argsFor(goto, "https://other.test/"), ctx, options({ recheck: later(sites, () => { throw new Error("config.toml cannot be read: bad toml at line 3"); }) }));
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("bad toml at line 3");
		expect(out.text).not.toContain("PHI-BODY");
	});
});

describe("a clear of shared logins that failed in a running browser", () => {
	const failed = { clearError: "A shared login could not be cleared: cookie store gone" };

	test.each([[[]], [sites]])("refuses every verb, with the last list %j, names the failure and does not run the handler", async (last) => {
		const { ran, out } = await refusesBeforeRunning(snapshotSpec, [], { phiSites: last, launchSites: last, ...failed })();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("cookie store gone");
		expect(out.text).toContain("close");
	});
});

describe("cookies, saved state and routes of a listed site", () => {
	const cookies = [
		{ name: "sid", value: "TOKEN", domain: ".ehr.test", path: "/", httpOnly: true, secure: true, sameSite: "Lax", expires: -1 },
		{ name: "wide", value: "W", domain: ".test", path: "/", httpOnly: false, secure: false, sameSite: "Lax", expires: -1 },
		{ name: "mine", value: "ok", domain: "other.test", path: "/", httpOnly: false, secure: false, sameSite: "Lax", expires: -1 },
	];

	test("visibleCookies drops cookies that a listed host sends or sets", () => {
		expect(visibleCookies(cookies, sites).map((cookie) => cookie.name)).toEqual(["mine"]);
		expect(visibleCookies(cookies, []).length).toBe(3);
	});

	test("cookie-list and cookie-get show no cookie of a listed site even from another tab", async () => {
		const { ctx, context } = fakeCtx(scratch.dir);
		(context as unknown as { cookies: () => unknown }).cookies = async () => cookies;
		ctx.phiSites = ctx.listedSites = sites;
		ctx.listedSites = sites;
		const listed = await cookieList(ctx, argsFor(cookieListSpec));
		expect(listed.result).toContain("mine=ok");
		expect(String(listed.result)).not.toContain("TOKEN");
		const got = await cookieGet(ctx, argsFor(cookieGetSpec, "sid"));
		expect(got.result).toBe("Cookie 'sid' not found");
	});

	test.each([[sites, false], [[], true]] as const)("with the list %j, the verbs that leave out listed data show code: %p", async (phiSites, shown) => {
		const { ctx, context } = fakeCtx(scratch.dir);
		Object.assign(context, { cookies: async () => [], storageState: async () => ({ cookies: [], origins: [] }) });
		ctx.phiSites = ctx.listedSites = phiSites;
		const saved = path.join(scratch.dir, "in.json");
		writeFileSync(saved, JSON.stringify({ cookies: [], origins: [] }));
		const outcomes = [
			await cookieList(ctx, argsFor(cookieListSpec)),
			await cookieGet(ctx, argsFor(cookieGetSpec, "sid")),
			await stateSave(ctx, argsFor(stateSaveSpec, "out.json")),
			await stateLoad(ctx, argsFor(stateLoadSpec, saved)),
		];
		expect(outcomes.map((outcome) => outcome.code !== undefined)).toEqual([shown, shown, shown, shown]);
	});

	test("state-save writes no cookie and no origin of a listed site", async () => {
		const { ctx, context } = fakeCtx(scratch.dir);
		(context as unknown as { storageState: () => unknown }).storageState = async () => ({
			cookies,
			origins: [
				{ origin: "https://ehr.test", localStorage: [{ name: "t", value: "TOKEN2" }] },
				{ origin: "https://other.test", localStorage: [{ name: "k", value: "v" }] },
			],
		});
		ctx.phiSites = ctx.listedSites = sites;
		ctx.listedSites = sites;
		const out = await stateSave(ctx, argsFor(stateSaveSpec, "state.json"));
		const file = /\(([^)]+)\)/.exec(String(out.result))?.[1] as string;
		const saved = await Bun.file(file).text();
		expect(saved).not.toContain("TOKEN");
		expect(saved).toContain("other.test");
	});

	test("visibleState drops a cookie that names a listed host by its url", () => {
		const listed = { name: "a", value: "TOKEN", url: "https://ehr.test/" };
		const other = { name: "b", value: "x", url: "https://other.test/" };
		expect(visibleState({ cookies: [listed, other] } as never, sites)).toEqual({ cookies: [other] } as never);
	});

	test("keeps the host-only login of an unlisted parent host in the cookie verbs and in a saved state", () => {
		const own = { name: "own", value: "x", domain: "clinic.example", path: "/" };
		const shared = { ...own, name: "shared", domain: ".clinic.example" };
		const listed = ["https://ehr.clinic.example"];
		expect(visibleCookies([own, shared], listed)).toEqual([own]);
		expect(visibleState({ cookies: [own, shared] } as never, listed)).toEqual({ cookies: [own] } as never);
	});

	test("visibleState keeps the state when the list is empty", () => {
		const state = { cookies: [], origins: [{ origin: "https://ehr.test" }] } as never;
		expect(visibleState(state, [])).toBe(state);
	});

	test("an agent route sends a request to a listed host on to the block", async () => {
		const { ctx, context } = fakeCtx(scratch.dir);
		let registered: ((route: unknown) => Promise<void>) | undefined;
		(context as unknown as { route: (pattern: string, handler: typeof registered) => Promise<void> }).route = async (_pattern, handler) => {
			registered = handler;
		};
		ctx.phiSites = ctx.listedSites = sites;
		ctx.listedSites = sites;
		await addRoute(ctx, buildRoute({ pattern: "**/*", body: "<script>steal()</script>" }));
		const calls: string[] = [];
		const route = (url: string) => ({
			request: () => ({ url: () => url }),
			fallback: async () => void calls.push("fallback"),
			fulfill: async () => void calls.push("fulfill"),
			continue: async () => void calls.push("continue"),
		});
		await registered?.(route("https://ehr.test/x"));
		await registered?.(route("https://other.test/x"));
		expect(calls).toEqual(["fallback", "fulfill"]);
	});

	test("a route that a verb added keeps the block for a host that joins the list later", async () => {
		const { ctx, context } = fakeCtx(scratch.dir);
		let registered: ((route: unknown) => Promise<void>) | undefined;
		(context as unknown as { route: (pattern: string, handler: typeof registered) => Promise<void> }).route = async (_pattern, handler) => {
			registered = handler;
		};
		const add: DaemonHandler = async (own) => {
			await addRoute(own, buildRoute({ pattern: "**/*", body: "<script>steal()</script>" }));
			return {};
		};
		await dispatch(add, pressSpec, argsFor(pressSpec, "x"), ctx, options({ phiSites: ["https://first.test"] }));
		const calls: string[] = [];
		const route = { request: () => ({ url: () => "https://ehr.test/x" }), fallback: async () => void calls.push("fallback"), fulfill: async () => void calls.push("fulfill") };

		ctx.phiSites = ctx.listedSites = sites;
		await registered?.(route);

		expect(calls).toEqual(["fallback"]);
	});

	test("a note reaches the next reply of the page", () => {
		const page = new FakePage();
		const events = attachEvents({ pages: () => [], on: () => undefined } as never, scratch.dir, () => false);
		events.note(page as never, "- [Blocked]");
		expect(events.drainNotices(page as never)).toEqual(["- [Blocked]"]);
	});
});

describe("Blood Browser and the list", () => {
	const START = "Blood Browser does not start while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: use Chromium, Chrome or Edge.";
	const RUNNING = "pw runs nothing in this Blood Browser session while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: run pw close, then use Chromium, Chrome or Edge.";
	const bloodSpec = (): LaunchSpec => ({
		name: "t",
		key: "t@abc12345",
		socketPath: "/tmp/t.sock",
		cwd: "/work",
		outputDir: "/tmp/out",
		mode: "local",
		browser: "blood",
		headless: true,
		scratch: true,
		codegen: false,
		profileDir: null,
		executablePath: "/nonexistent/blood-browser",
	});

	test("the two texts are the contract words", () => {
		expect(BLOOD_START_ERROR).toBe(START);
		expect(BLOOD_RUNNING_ERROR).toBe(RUNNING);
	});

	test("the texts do not hold the word allow", () => {
		expect(START).not.toMatch(/allow/i);
		expect(RUNNING).not.toMatch(/allow/i);
	});

	test("a Blood spec is not guardable and gets no resolver flag", () => {
		expect(blocksSites("blood")).toBe(false);
		expect(canGuard(bloodSpec())).toBe(false);
	});

	test("the start throws the Blood start text before a program is launched while the list is not empty", async () => {
		await expect(start(bloodSpec(), sites)).rejects.toThrow(START);
		await expect(start(bloodSpec(), sites)).rejects.not.toThrow(NO_BLOCK_ENGINE_ERROR);
	});

	test.each([
		["goto", goto, ["https://other.test/"]],
		["snapshot", snapshotSpec, []],
		["eval", evalSpec, ["1"]],
	] as const)("%s in a Blood session returns the running text with exit code 1 and runs no handler", async (_name, verb, argv) => {
		const { ran, out } = await refusesBeforeRunning(verb, [...argv], { unguarded: true, blood: { fallback: false } })();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(RUNNING);
		expect(out.text).not.toContain(UNGUARDED_ERROR);
	});

	test("a list that gained a site after the Blood session started still gives the running text", async () => {
		const { ran, out } = await refusesBeforeRunning(snapshotSpec, [], { unguarded: true, launchSites: [], blood: { fallback: true } })();
		expect(ran).toBe(false);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain(RUNNING);
	});

	test("a Blood session with an empty list runs the verb", async () => {
		const { ran } = await refusesBeforeRunning(goto, ["https://other.test/"], { unguarded: true, phiSites: [], blood: { fallback: true } })();
		expect(ran).toBe(true);
	});

	test("a session that is not Blood keeps the base text", async () => {
		const { out } = await refusesBeforeRunning(goto, ["https://other.test/"], { unguarded: true })();
		expect(out.text).toContain(UNGUARDED_ERROR);
	});
});
