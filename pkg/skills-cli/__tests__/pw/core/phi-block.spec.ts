import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import { GUARD_VERSION } from "../../../src/pw/core/registry";
import { guardRefusal } from "../../../src/pw/core/client";
import { forgetSharedLogins } from "../../../src/utils/stored-logins";
import { forgetStoredPages, forgetStoredWorkers, freshCache, removeStaleCaches } from "../../../src/utils/stored-pages";
import { configFile } from "../../../src/utils/phi-config";
import { holdProfile } from "../../../src/utils/profile-lock";
import { phiHostListed } from "@dg/common";
import { canaryHost, phiBlock, phiLaunchArgs, phiLaunchEnv, phiPlanRefusal, sisterOrigin } from "../../../src/utils/phi-block";
import { FLAG_MISSING_ERROR, isOwnUpgrade, PROBE_BATCH_SIZE, probeTargets, probeUrls, probeVerdict, PROXY_BLOCK_ERROR, runProbes } from "../../../src/utils/phi-probe";
import { NO_BLOCK_ENGINE_ERROR } from "../../../src/pw/core/browser";
import { OLD_DAEMON_ERROR, OTHER_CONFIG_ERROR } from "../../../src/pw/core/client";
import { WINDOWS_PHI_ERROR } from "../../../src/pw/commands/open/run";
import { BLOCKED_ERROR, blockedNotice, CLEAR_ERROR, CUT_ERROR, installPhiGuard, ROUTE_ERROR, SHARED_LOGIN_NOTICE, LIST_GREW_ERROR, NEW_TAB_ERROR, RUN_CODE_ERROR, STALE_ERROR, UNGUARDED_ERROR } from "../../../src/pw/core/phi-guard";
import { BROWSER_PAGE_LABEL, browserInternal } from "../../../src/pw/core/phi";
import { fakeEvents, fakePhiList } from "../../../src/pw/test-support";

const sites = ["https://ehr.test", "http://10.0.0.5:8080", "http://[::1]:3000"];

describe("the environment of a browser that dg starts", () => {
	test("skips every listed host and its subdomains for a proxy from the environment", () => {
		const env = phiLaunchEnv(sites, { http_proxy: "http://127.0.0.1:3128" });
		expect(env["no_proxy"]).toBe("ehr.test,.ehr.test,ehr.test.,.ehr.test.,10.0.0.5,[::ffff:a00:5],[::1],dg-flag-canary.invalid");
		expect(env["NO_PROXY"]).toBe(env["no_proxy"]);
		expect(env["http_proxy"]).toBe("http://127.0.0.1:3128");
	});

	test.each(["HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"])("treats %s as a proxy", (name) => {
		expect(phiLaunchEnv(["https://ehr.test"], { [name]: "http://p:1" })["no_proxy"]).toContain("ehr.test");
	});

	test.each(["SOCKS_SERVER", "socks_server", "Socks_Server", "auto_proxy", "AUTO_PROXY", "Http_Proxy", "FTP_PROXY"])("treats %s as a proxy in any case", (name) => {
		expect(phiLaunchEnv(["https://ehr.test"], { [name]: "socks5://127.0.0.1:1" })["no_proxy"]).toContain("ehr.test");
	});

	test("keeps the skips that the person already set", () => {
		const env = phiLaunchEnv(["https://ehr.test"], { http_proxy: "http://p:1", no_proxy: "intranet.test", NO_PROXY: "other.test" });
		expect(env["no_proxy"]).toBe("intranet.test,other.test,ehr.test,.ehr.test,ehr.test.,.ehr.test.,dg-flag-canary.invalid");
	});

	test("leaves the environment as it is for an empty list and for no proxy", () => {
		const withProxy = { http_proxy: "http://p:1" };
		expect(phiLaunchEnv([], withProxy)).toBe(withProxy);
		const plain = { PATH: "/bin" };
		expect(phiLaunchEnv(sites, plain)).toBe(plain);
	});

	test("an empty list gives no flag, no change to the environment and no host to prove", () => {
		const env = { http_proxy: "http://p:1" };
		expect(phiBlock([], env)).toEqual({ sites: [], args: [], env });
		expect(phiLaunchArgs([])).toEqual([]);
	});
});

describe("the size of the launch flag", () => {
	const host = (number: number, length: number) => [...`h${number}`.padEnd(length, "a")].map((letter, at) => (at % 64 === 63 ? "." : letter)).join("");
	const full = (last: string) => [...Array.from({ length: 120 }, (_, n) => `https://${host(n, 253)}`), `https://${host(120, 177)}`, `https://${host(121, 177)}`, "http://[::1]", last];

	test("a program starts with the flag of the longest list that config.toml may hold", () => {
		const [flag] = phiLaunchArgs(full("http://[::12]")) as [string];
		expect(Bun.spawnSync([process.execPath, "--version", flag]).exitCode).toBe(0);
	});

	test("a longer list gives an error that names no host, and no arguments without the block", () => {
		let message = "";
		try {
			phiBlock(full("http://[::123]"));
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toBe("[pw] phi_sites needs 130945 bytes of browser rules; the limit is 130944. Next: shorten the list in config.toml.");
	});
});

describe("the name that proves the launch flag", () => {
	test.each([
		[["https://ehr.test"]],
		[["https://invalid"]],
		[["https://dg-flag-canary.invalid"]],
		[["https://invalid", "https://test", "https://example", "https://dg-flag-canary"]],
	])("is outside the list %j, and the flag, the proxy skips and the probe share it", (listed) => {
		const name = canaryHost(listed);
		expect(phiHostListed(name, listed)).toBe(false);
		expect(phiLaunchArgs(listed)[0]).toEndWith(`,MAP ${name} 127.0.0.1:1`);
		expect(phiLaunchEnv(listed, { http_proxy: "http://p:1" })["no_proxy"]).toEndWith(`,${name}`);
		expect(probeTargets(listed, "n1").canary).toBe(`http://${name}/`);
	});
});

describe("the verdict of the start probe", () => {
	const listed = ["https://ehr.test"];
	const { targets, canary } = probeTargets(listed, "n1");
	const errors = (canaryError?: string) => new Map([...targets.map(({ url }) => [url, "net::ERR_NAME_NOT_RESOLVED"] as const), ...(canaryError === undefined ? [] : [[canary, canaryError] as const])]);

	test("passes when each listed name fails and the canary meets the closed port", () => {
		expect(() => probeVerdict(listed, "n1", errors("net::ERR_CONNECTION_REFUSED"))).not.toThrow();
	});

	test.each([undefined, "net::ERR_NAME_NOT_RESOLVED", "net::ERR_ABORTED"])("fails when the canary ends with %p", (error) => {
		expect(() => probeVerdict(listed, "n1", errors(error))).toThrow(FLAG_MISSING_ERROR);
	});

	test("names the proxy when a listed name was not stopped", () => {
		expect(() => probeVerdict(listed, "n1", new Map())).toThrow(PROXY_BLOCK_ERROR(["ehr.test"]));
	});
});

describe("the loads of the start probe", () => {
	const urls = Array.from({ length: PROBE_BATCH_SIZE * 3 }, (_, index) => `http://${index}.test/`);

	test("cover each address in batches", async () => {
		const seen: string[] = [];
		await runProbes(urls, async (batch) => void seen.push(...batch));
		expect(seen).toEqual(urls);
	});

	test("stop at the first batch that does not end in time", async () => {
		let batches = 0;
		await runProbes(urls, () => (batches++, new Promise<void>(() => undefined)), 5);
		expect(batches).toBe(1);
	});

	test("share one time limit, so many slow batches end before the start of the daemon does", async () => {
		let batches = 0;
		await runProbes(urls, () => (batches++, Bun.sleep(60)), 100);
		expect(batches).toBe(2);
	});
});

describe("a session of a daemon that has no PHI guard", () => {
	const list = (sitesNow: string[]) => () => sitesNow;

	test("is refused while the list is not empty", () => {
		expect(guardRefusal({ name: "s" }, list(["https://ehr.test"]))).toContain("pw -s=s close");
	});

	test("is refused when the list cannot be read", () => {
		expect(
			guardRefusal({ name: "s" }, () => {
				throw new Error("broken");
			}),
		).toContain("pw -s=s close");
	});

	test("is refused when config.toml is a link to no file", () => {
		const home = mkdtempSync(path.join(tmpdir(), "grl-"));
		const before = process.env["DG_HOME"];
		process.env["DG_HOME"] = home;
		try {
			const file = resolveDgPaths({ env: process.env }).configTomlPath;
			mkdirSync(path.dirname(file), { recursive: true });
			symlinkSync(path.join(home, "gone", "config.toml"), file);
			expect(guardRefusal({ name: "s" })).toContain("pw -s=s close");
		} finally {
			if (before === undefined) delete process.env["DG_HOME"];
			else process.env["DG_HOME"] = before;
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("runs while the list is empty", () => {
		expect(guardRefusal({ name: "s" }, list([]))).toBeUndefined();
	});

	test.each([2, 3, 4, 5, 6, 7, 8, 9])("a daemon of guard version %d lacks a check of the current one, so it is refused", (guard) => {
		expect(guardRefusal({ name: "s", guard }, list(["https://ehr.test"]))).toContain("pw -s=s close");
	});

	test("a daemon with the current guard version always runs", () => {
		expect(guardRefusal({ name: "s", guard: GUARD_VERSION, config: configFile() }, list(["https://ehr.test"]))).toBeUndefined();
	});

	test.each([undefined, "/other/config.toml"])("a daemon that enforces the config %p is refused while the list here is not empty or broken", (config) => {
		const record = { name: "s", guard: GUARD_VERSION, ...(config ? { config } : {}) };
		expect(guardRefusal(record, list(["https://ehr.test"]))).toBe(OTHER_CONFIG_ERROR("s"));
		expect(guardRefusal(record, () => { throw new Error("broken"); })).toBe(OTHER_CONFIG_ERROR("s"));
		expect(guardRefusal(record, list([]))).toBeUndefined();
	});
});

describe("the guard routes", () => {
	const fakeContext = (failures: { http: number; socket: number }) => {
		const calls = { http: 0, socket: 0 };
		const removed: unknown[] = [];
		const context = {
			cookies: async () => [],
			unroute: async (...route: unknown[]) => void removed.push(route),
			pages: () => [],
			on: () => undefined,
			route: async () => {
				calls.http++;
				if (failures.http-- > 0) throw new Error("no route");
			},
			routeWebSocket: async () => {
				calls.socket++;
				if (failures.socket-- > 0) throw new Error("no socket route");
			},
		};
		return { context: context as never, calls, removed };
	};
	test("a failed route is tried again at the next enforce, and a working one is not added twice", async () => {
		const { context, calls } = fakeContext({ http: 1, socket: 0 });
		let current: string[] = [];
		const list = fakePhiList(() => current);
		const guard = await installPhiGuard(context, fakeEvents(), list);
		expect(calls).toEqual({ http: 0, socket: 0 });
		current = ["https://ehr.test"];
		await guard.enforce();
		expect(guard.blockFailure()).toBe(ROUTE_ERROR);
		await guard.enforce();
		expect(guard.blockFailure()).toBeUndefined();
		await guard.enforce();
		expect(calls).toEqual({ http: 2, socket: 1 });
	});

	test("the HTTP route goes when the list is empty, so the browser cache works again, and comes back with a site", async () => {
		const { context, calls, removed } = fakeContext({ http: 0, socket: 0 });
		let current: string[] = ["https://ehr.test"];
		const list = fakePhiList(() => current);
		const guard = await installPhiGuard(context, fakeEvents(), list);
		current = [];
		await guard.enforce();
		await guard.enforce();
		expect(removed).toHaveLength(1);
		current = ["https://ehr.test"];
		await guard.enforce();
		expect(calls).toEqual({ http: 2, socket: 1 });
	});

	test("a route that does not end is a failure until it is in place", async () => {
		const { context } = fakeContext({ http: 0, socket: 0 });
		const installed = Promise.withResolvers<void>();
		(context as { route: () => Promise<void> }).route = () => installed.promise;
		let current: string[] = [];
		const guard = await installPhiGuard(context, fakeEvents(), fakePhiList(() => current));
		current = ["https://ehr.test"];
		await guard.enforce();
		expect(guard.blockFailure()).toBe(ROUTE_ERROR);
		installed.resolve();
		await guard.enforce();
		expect(guard.blockFailure()).toBeUndefined();
	}, 10_000);

	test("a popup that is already on a listed page when it opens is cut at once and stops a recording", async () => {
		const { context } = fakeContext({ http: 0, socket: 0 });
		const opener = { frames: () => [], isClosed: () => false, on: () => undefined };
		const pages: unknown[] = [opener];
		let opened: ((page: unknown) => void) | undefined;
		Object.assign(context as object, { pages: () => pages, on: (_event: string, listener: typeof opened) => void (opened = listener) });
		let hidden = 0;
		await installPhiGuard(context, fakeEvents(), fakePhiList(() => sites), () => void hidden++);
		const frame = { url: () => "https://ehr.test/chart", isDetached: () => false };
		const popup = { frames: () => [frame], mainFrame: () => frame, isClosed: () => false, on: () => undefined, off: () => undefined, close: async () => void pages.splice(pages.indexOf(popup), 1) };
		pages.push(popup);
		opened?.(popup);
		await Bun.sleep(5);
		expect(pages).toEqual([opener]);
		expect(hidden).toBe(1);
	});

	test("what a listed frame reports during its cut is forgotten, and no announcement goes with it", async () => {
		const { context } = fakeContext({ http: 0, socket: 0 });
		let address = "https://ehr.test/chart";
		const buffers: Record<"console" | "requests" | "notices" | "chooser", string[]> = { console: [], requests: [], notices: [], chooser: [] };
		const main = { url: () => "https://ok.test/", isDetached: () => false };
		const frame = {
			url: () => address,
			isDetached: () => false,
			goto: async () => {
				for (const buffer of Object.values(buffers)) buffer.push("jane");
				address = "about:blank";
			},
		};
		const page = { frames: () => [main, frame], mainFrame: () => main, isClosed: () => false, on: () => undefined, off: () => undefined };
		Object.assign(context as object, { pages: () => [page] });
		const events = fakeEvents({
			clearConsole: () => void (buffers.console = []),
			clearRequests: () => void (buffers.requests = []),
			drainNotices: () => buffers.notices.splice(0),
			takeChooser: () => void (buffers.chooser = []),
			note: (_page, text) => void buffers.notices.push(text),
		});
		await installPhiGuard(context, events, fakePhiList(() => sites));
		expect(buffers).toEqual({ console: [], requests: [], notices: [blockedNotice("https://ehr.test")], chooser: [] });
	});

	test("checks run one after the other, and calls that wait share the next one", async () => {
		const { context } = fakeContext({ http: 0, socket: 0 });
		let active = 0;
		let most = 0;
		let checks = 0;
		(context as { cookies: () => Promise<never[]> }).cookies = async () => {
			checks++;
			most = Math.max(most, ++active);
			await Bun.sleep(5);
			active--;
			return [];
		};
		const guard = await installPhiGuard(context, fakeEvents(), fakePhiList(() => ["https://ehr.test"]));
		const first = guard.enforce();
		await Bun.sleep(1);
		await Promise.all([first, guard.enforce(), guard.enforce(), guard.enforce()]);
		expect(most).toBe(1);
		expect(checks).toBe(3);
	});

	test("a failed socket route does not add the HTTP route a second time", async () => {
		const { context, calls } = fakeContext({ http: 0, socket: 1 });
		let current: string[] = [];
		const list = fakePhiList(() => current);
		const guard = await installPhiGuard(context, fakeEvents(), list);
		current = ["https://ehr.test"];
		await guard.enforce();
		expect(guard.blockFailure()).toBe(ROUTE_ERROR);
		await guard.enforce();
		expect(calls).toEqual({ http: 1, socket: 2 });
	});
});

describe("the cut of a listed page", () => {
	type FakeFrame = { url(): string; goto(): Promise<void>; isDetached(): boolean };
	const rig = async (options: { inFrame?: boolean; closes?: boolean; movesOn?: boolean } = {}) => {
		const calls: string[] = [];
		const pages: unknown[] = [];
		let current: string[] = [];
		const list = fakePhiList(() => current);
		let blanked = false;
		let address = "https://ehr.test/chart";
		const failing: FakeFrame = {
			url: () => address,
			isDetached: () => false,
			goto: async () => {
				if (options.movesOn) address = "https://other.test/";
				throw new Error("interrupted by another navigation");
			},
		};
		const plain: FakeFrame = { url: () => "https://other.test/", isDetached: () => false, goto: async () => void (calls.push("blank"), (blanked = true)) };
		const main = options.inFrame ? plain : failing;
		const page = {
			isClosed: () => false,
			frames: () => (options.inFrame && !blanked ? [plain, failing] : [main]),
			mainFrame: () => main,
			on: () => undefined,
			off: () => undefined,
			close: async () => {
				calls.push("close");
				if (options.closes === false) throw new Error("close failed");
				pages.splice(pages.indexOf(page), 1);
			},
		};
		pages.push(page);
		const context = {
			pages: () => [...pages],
			on: () => undefined,
			cookies: async () => [],
			route: async () => undefined,
			routeWebSocket: async () => undefined,
			newPage: async () => {
				calls.push("newPage");
				pages.push({ isClosed: () => false, frames: () => [], on: () => undefined, off: () => undefined });
			},
		};
		let hidden = 0;
		const guard = await installPhiGuard(context as never, fakeEvents(), list, () => void hidden++);
		current = ["https://ehr.test"];
		await guard.enforce();
		return { calls, guard, hidden: () => hidden };
	};

	test("closes a page whose move to a blank page fails", async () => {
		const { calls, guard } = await rig();
		expect(calls).toEqual(["newPage", "close"]);
		expect(guard.blockFailure()).toBeUndefined();
	});

	test("blanks the page of a frame that cannot be blanked", async () => {
		const { calls, guard } = await rig({ inFrame: true });
		expect(calls).toEqual(["blank"]);
		expect(guard.blockFailure()).toBeUndefined();
	});

	test.each([{}, { inFrame: true }])("discards a recording that saw it, %p", async (options) => {
		const { hidden } = await rig(options);
		expect(hidden()).toBeGreaterThan(0);
	});

	test("keeps a page that moved to another site while the guard blanked it", async () => {
		const { calls, guard } = await rig({ movesOn: true });
		expect(calls).toEqual([]);
		expect(guard.blockFailure()).toBeUndefined();
	});

	test("reports a listed page that it could not close", async () => {
		const { guard } = await rig({ closes: false });
		expect(guard.blockFailure()).toBe(CUT_ERROR);
	});
});

describe("the pages of the browser itself", () => {
	test("the new tab page is not a page that the guard closes", () => {
		expect(browserInternal("chrome://newtab/")).toBe(false);
		expect(browserInternal("chrome://new-tab-page/")).toBe(false);
		expect(browserInternal("chrome://history")).toBe(true);
	});
});

describe("a demo plan on a listed host", () => {
	const script = (startUrl: string, navigate?: string) => ({ startUrl, steps: [{ selector: "body", title: "a", body: "b", ...(navigate ? { navigate } : {}) }] }) as never;
	const listed = ["https://ehr.test"];

	test("is refused for a listed start address, a listed navigate step and a relative one on a listed start", () => {
		expect(phiPlanRefusal(script("https://ehr.test/chart"), listed)).toContain("https://ehr.test");
		expect(phiPlanRefusal(script("https://ok.test/", "https://app.ehr.test./x"), listed)).toContain("phi_sites");
		expect(phiPlanRefusal(script("https://ehr.test/", "/next"), listed)).toContain("phi_sites");
	});

	test("runs for other hosts and for an empty list", () => {
		expect(phiPlanRefusal(script("https://ok.test/", "https://other.test/"), listed)).toBeUndefined();
		expect(phiPlanRefusal(script("https://ehr.test/"), [])).toBeUndefined();
	});
});

describe("the texts of the PHI block", () => {
	const texts = (): string[] => [
		PROXY_BLOCK_ERROR(["ehr.test"]),
		BLOCKED_ERROR("https://ehr.test"),
		BLOCKED_ERROR(BROWSER_PAGE_LABEL),
		blockedNotice("https://ehr.test"),
		STALE_ERROR,
		LIST_GREW_ERROR,
		FLAG_MISSING_ERROR,
		CLEAR_ERROR("A shared login could not be cleared: x"),
		CUT_ERROR,
		SHARED_LOGIN_NOTICE,
		WINDOWS_PHI_ERROR("it lists a site"),
		NEW_TAB_ERROR,
		UNGUARDED_ERROR,
		RUN_CODE_ERROR,
		NO_BLOCK_ENGINE_ERROR,
		OLD_DAEMON_ERROR("s"),
		OTHER_CONFIG_ERROR("s"),
		phiPlanRefusal({ startUrl: "https://ehr.test/", steps: [] }, ["https://ehr.test"]) ?? "",
		phiPlanRefusal({ startUrl: "https://ok.test/", steps: [{ selector: "a", title: "a", body: "b", navigate: "chrome://history" }] }, ["https://ehr.test"]) ?? "",
	];

	test("name a text for every refusal", () => {
		for (const text of texts()) expect(text.length).toBeGreaterThan(20);
	});

	test("never tell a person or an agent to empty, change, edit or shorten the list", () => {
		for (const text of texts()) expect(text).not.toMatch(/\b(?:empty|change|edit|remove|clear|shorten|narrow|delete|drop)\b[^.]*\b(?:the list|phi_sites|config)/i);
	});
});

describe("a demo plan check", () => {
	const step = (navigate?: string) => ({ selector: "a", title: "a", body: "b", ...(navigate ? { navigate } : {}) });
	const sites = ["https://ehr.test"];

	test("resolves a relative step against the address before it, as the recorder does", () => {
		const plan = { startUrl: "https://ok.test/", steps: [step("https://ehr.test/"), step("/chart")] };
		expect(phiPlanRefusal({ ...plan, steps: [step("https://other.test/a"), step("/chart")] }, sites)).toBeUndefined();
		expect(phiPlanRefusal(plan, sites)).toContain("https://ehr.test");
	});

	test("checks the navigate steps of the setup", () => {
		const plan = { startUrl: "https://ok.test/", steps: [step()], setup: { steps: [step("https://app.ehr.test/")], includeInTour: false } };
		expect(phiPlanRefusal(plan, sites)).toContain("ehr.test");
	});

	test.each(["view-source:https://ehr.test/", "chrome://newtab", "about:history"])("refuses %s", (address) => {
		expect(phiPlanRefusal({ startUrl: "https://ok.test/", steps: [step(address)] }, sites)).toBeDefined();
	});

	test("refuses an address that cannot be read", () => {
		expect(phiPlanRefusal({ startUrl: "https://ok.test/", steps: [step("http://[")] }, sites)).toContain("cannot read");
	});

	test("passes every plan when the list is empty", () => {
		expect(phiPlanRefusal({ startUrl: "https://ehr.test/", steps: [step("chrome://history")] }, [])).toBeUndefined();
	});
});

describe("forgetStoredPages", () => {
	test("deletes the HTTP cache and the service workers of every profile folder and keeps cookies and storage", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "fsp-"));
		try {
			for (const folder of ["Default", "Profile 2"]) {
				for (const stored of ["Cache", "Code Cache", "Service Worker", "Local Storage"]) {
					mkdirSync(path.join(dir, folder, stored), { recursive: true });
					writeFileSync(path.join(dir, folder, stored, "f"), "x");
				}
				writeFileSync(path.join(dir, folder, "Cookies"), "x");
			}
			forgetStoredPages(dir);
			for (const folder of ["Default", "Profile 2"]) {
				for (const gone of ["Cache", "Code Cache", "Service Worker"]) expect(existsSync(path.join(dir, folder, gone))).toBe(false);
				expect(existsSync(path.join(dir, folder, "Local Storage", "f"))).toBe(true);
				expect(existsSync(path.join(dir, folder, "Cookies"))).toBe(true);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("fails when the profile cannot be listed, so no browser starts on it", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "fsp-"));
		try {
			mkdirSync(path.join(dir, "Default", "Service Worker"), { recursive: true });
			chmodSync(dir, 0o300);
			expect(() => forgetStoredPages(dir)).toThrow(/EACCES/);
		} finally {
			chmodSync(dir, 0o700);
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("also cleans a profile folder that is a link inside the profile", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "fsp-"));
		try {
			mkdirSync(path.join(dir, "real", "Service Worker"), { recursive: true });
			symlinkSync(path.join(dir, "real"), path.join(dir, "Default"));
			forgetStoredPages(dir);
			expect(existsSync(path.join(dir, "real", "Service Worker"))).toBe(false);
			expect(existsSync(path.join(dir, "real"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("fails and deletes nothing when a profile folder is a link to another profile", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "fsp-"));
		try {
			for (const folder of ["other/Default", "profile/Default", "profile-2/Default"]) mkdirSync(path.join(dir, folder, "Service Worker"), { recursive: true });
			for (const target of ["other", "profile-2"]) {
				const link = path.join(dir, "profile", "Profile 1");
				rmSync(link, { force: true });
				symlinkSync(path.join(dir, target, "Default"), link);
				expect(() => forgetStoredPages(path.join(dir, "profile"))).toThrow(/outside that profile/);
				expect(existsSync(path.join(dir, target, "Default", "Service Worker"))).toBe(true);
			}
			expect(existsSync(path.join(dir, "profile", "Default", "Service Worker"))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("does nothing for a profile that does not exist", () => {
		expect(() => forgetStoredPages(path.join(tmpdir(), "fsp-missing-profile"))).not.toThrow();
	});
});

describe("forgetStoredWorkers", () => {
	let dir: string;
	beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "fsw-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const fill = (...at: string[]): string => {
		const folder = path.join(dir, ...at);
		mkdirSync(folder, { recursive: true });
		writeFileSync(path.join(folder, "f"), "x");
		return folder;
	};

	test("deletes the workers of each profile folder and keeps the caches that a page can read", () => {
		const gone = ["Default", "Profile 1"].flatMap((name) => ["Database", "ScriptCache"].map((store) => fill(name, "Service Worker", store)));
		const kept = [fill("Default", "Service Worker", "CacheStorage"), fill("Default", "Cache"), fill("Default", "IndexedDB")];
		forgetStoredWorkers(dir);
		expect(gone.filter((folder) => existsSync(folder))).toEqual([]);
		expect(kept.filter((folder) => !existsSync(folder))).toEqual([]);
	});

	test("refuses a worker folder that is a link to another profile, and deletes nothing there", () => {
		const other = fill("other", "Service Worker", "Database");
		mkdirSync(path.join(dir, "mine", "Default"), { recursive: true });
		symlinkSync(path.dirname(other), path.join(dir, "mine", "Default", "Service Worker"));
		expect(() => forgetStoredWorkers(path.join(dir, "mine"))).toThrow(/outside that profile/);
		expect(existsSync(path.join(other, "f"))).toBe(true);
	});
});

describe("forgetSharedLogins", () => {
	const listed = ["https://ehr.clinic.example"];
	let dir: string;
	beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "fsl-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const store = (...at: string[]): string => {
		const file = path.join(dir, ...at);
		mkdirSync(path.dirname(file), { recursive: true });
		const db = new Database(file);
		db.run("CREATE TABLE cookies (host_key TEXT, name TEXT)");
		for (const host of [".clinic.example", "clinic.example", ".other.example", "ehr.clinic.example"]) db.run("INSERT INTO cookies VALUES (?, 'sid')", [host]);
		db.close();
		return file;
	};
	const hosts = (file: string): string[] => {
		const db = new Database(file, { readonly: true });
		const rows = db.query<{ host_key: string }, []>("SELECT host_key FROM cookies").all();
		db.close();
		return rows.map((row) => row.host_key);
	};

	test("deletes only the shared logins, in each profile folder and in the old place of the store", () => {
		const files = [store("Default", "Network", "Cookies"), store("Profile 1", "Cookies")];
		expect(forgetSharedLogins(dir, listed)).toBe(true);
		for (const file of files) expect(hosts(file)).toEqual(["clinic.example", ".other.example", "ehr.clinic.example"]);
		expect(forgetSharedLogins(dir, listed)).toBe(false);
	});

	test("changes nothing for an empty list, a new profile or a store with no table", () => {
		const file = store("Default", "Cookies");
		expect(forgetSharedLogins(dir, [])).toBe(false);
		expect(hosts(file)).toHaveLength(4);
		expect(forgetSharedLogins(path.join(dir, "missing"), listed)).toBe(false);
		mkdirSync(path.join(dir, "Profile 2"));
		writeFileSync(path.join(dir, "Profile 2", "Cookies"), "");
		expect(() => forgetSharedLogins(path.join(dir), listed)).not.toThrow();
	});

	test.each(["Network", "Cookies"])("fails and deletes nothing when %s is a link to another profile", (link) => {
		const file = store("other", "Default", "Network", "Cookies");
		const folder = path.join(dir, "mine", "Default");
		mkdirSync(folder, { recursive: true });
		symlinkSync(link === "Network" ? path.dirname(file) : file, path.join(folder, link));
		expect(() => forgetSharedLogins(path.join(dir, "mine"), listed)).toThrow(/outside the profile/);
		expect(hosts(file)).toHaveLength(4);
	});

	test("fails when another browser holds the store or the store is broken", () => {
		const file = store("Default", "Cookies");
		const other = new Database(file);
		other.run("BEGIN EXCLUSIVE");
		expect(() => forgetSharedLogins(dir, listed)).toThrow(/close each browser that uses the profile/);
		other.run("ROLLBACK");
		other.close();
		writeFileSync(file, "not a database, but long enough to have a header of one hundred bytes".repeat(3));
		expect(() => forgetSharedLogins(dir, listed)).toThrow(/does not start a browser on this profile/);
	});
});

describe("holdProfile and a browser that dg did not start", () => {
	let dir: string;
	beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), "hpb-"))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const lock = (owner: string) => symlinkSync(owner, path.join(dir, "SingletonLock"));
	const ended = async (): Promise<number> => {
		const proc = Bun.spawn(["true"]);
		await proc.exited;
		return proc.pid;
	};

	test("refuses a profile whose browser answers, and lets its own lock go", async () => {
		lock(`${hostname()}-${await ended()}`);
		const server = createServer().listen(path.join(dir, "SingletonSocket"));
		await once(server, "listening");
		await expect(holdProfile(dir)).rejects.toThrow(/open in another browser/);
		server.close();
		await once(server, "close");
		await (await holdProfile(dir))();
	});

	test("refuses a profile whose browser process runs", async () => {
		const proc = Bun.spawn(["sleep", "30"], { argv0: "chrome" });
		try {
			while (!readFileSync(`/proc/${proc.pid}/cmdline`, "utf8").startsWith("chrome")) await Bun.sleep(5);
			lock(`${hostname()}-${proc.pid}`);
			await expect(holdProfile(dir)).rejects.toThrow(/open in another browser/);
		} finally {
			proc.kill();
			await proc.exited;
		}
	});

	test("refuses a profile that a browser on another computer holds", async () => {
		lock("other-computer-1");
		await expect(holdProfile(dir)).rejects.toThrow(/open in another browser/);
	});

	test("refuses a profile that a browser on Windows holds, and one whose lock it cannot read", async () => {
		writeFileSync(path.join(dir, "lockfile"), "");
		await expect(holdProfile(dir)).rejects.toThrow(/open in another browser/);
		rmSync(path.join(dir, "lockfile"));
		writeFileSync(path.join(dir, "SingletonLock"), "");
		await expect(holdProfile(dir)).rejects.toThrow(/open in another browser/);
	});

	test("takes a profile whose browser crashed, also when another program has its pid now", async () => {
		lock(`${hostname()}-${await ended()}`);
		await (await holdProfile(dir))();
		rmSync(path.join(dir, "SingletonLock"));
		lock(`${hostname()}-${process.pid}`);
		await (await holdProfile(dir))();
	});
});

describe("holdProfile", () => {
	test("keeps a second browser off a profile until the first one lets it go", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "hp-"));
		try {
			const release = await holdProfile(dir);
			await expect(holdProfile(dir)).rejects.toThrow(/in use/);
			await release();
			await (await holdProfile(dir))();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the redirect that the probe takes as a step of the browser itself", () => {
	const from = "http://dg-probe-n1.ehr.test/";
	test.each([
		["the upgrade of a site with HSTS", "https://dg-probe-n1.ehr.test/", undefined, true],
		["the same upgrade from a server", "https://dg-probe-n1.ehr.test/", "127.0.0.1", false],
		["another address", "http://nowhere.invalid/", undefined, false],
		["another name over https", "https://nowhere.invalid/", undefined, false],
	])("%s", (_name, to, server, own) => {
		expect(isOwnUpgrade(from, to, server)).toBe(own);
	});
});

describe("removeStaleCaches", () => {
	const deadPid = (): number => {
		const probe = Bun.spawnSync(["true"]);
		return probe.pid ?? 2 ** 22 - 1;
	};
	const withRoot = (work: (root: string) => void): void => {
		const root = mkdtempSync(path.join(tmpdir(), "rsc-"));
		try {
			work(root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};
	const make = (root: string, name: string, marked = true): string => {
		const dir = path.join(root, name);
		mkdirSync(path.join(dir, "Cache"), { recursive: true });
		if (marked) writeFileSync(path.join(dir, ".dg-phi-cache"), "");
		writeFileSync(path.join(dir, "Cache", "f"), "x");
		return dir;
	};

	test("removes a cache directory of a process that is gone and keeps one of a live process", () => {
		withRoot((root) => {
			const dead = make(root, `dg-phi-cache-${deadPid()}-abc123`);
			const live = make(root, `dg-phi-cache-${process.pid}-abc123`);
			removeStaleCaches(root);
			expect(existsSync(dead)).toBe(false);
			expect(existsSync(live)).toBe(true);
		});
	});

	test("keeps a directory of the person whose name only looks like one of dg", () => {
		withRoot((root) => {
			const longer = make(root, `dg-phi-cache-${deadPid()}-my-backup`);
			const unmarked = make(root, `dg-phi-cache-${deadPid()}-backup`, false);
			removeStaleCaches(root);
			expect([longer, unmarked].map((dir) => existsSync(dir))).toEqual([true, true]);
		});
	});

	test("keeps a directory that dg did not name, and a link that has the name", () => {
		withRoot((root) => {
			const other = make(root, "dg-phi-cache-other");
			const target = make(root, "target");
			symlinkSync(target, path.join(root, `dg-phi-cache-${deadPid()}-link12`));
			removeStaleCaches(root);
			expect(existsSync(other)).toBe(true);
			expect(existsSync(path.join(target, "Cache", "f"))).toBe(true);
		});
	});

	test("freshCache names its directory with the pid of the process, and its removal deletes it", () => {
		const cache = freshCache(["https://ehr.test"]);
		const dir = cache.args[0]?.replace("--disk-cache-dir=", "") ?? "";
		try {
			expect(path.basename(dir)).toStartWith(`dg-phi-cache-${process.pid}-`);
			expect(existsSync(path.join(dir, ".dg-phi-cache"))).toBe(true);
		} finally {
			cache.remove();
		}
		expect(existsSync(dir)).toBe(false);
	});

	test("freshCache removes the directory of a process that is gone", () => {
		withRoot((root) => {
			const dead = make(root, `dg-phi-cache-${deadPid()}-abc123`);
			const before = process.env["TMPDIR"];
			process.env["TMPDIR"] = root;
			const cache = freshCache(["https://ehr.test"]);
			try {
				expect(existsSync(dead)).toBe(false);
			} finally {
				cache.remove();
				if (before === undefined) delete process.env["TMPDIR"];
				else process.env["TMPDIR"] = before;
			}
		});
	});
});

describe("the block for sister hosts of an allowed entry", () => {
	const sisters = { parents: ["clinic.example"], openSites: ["https://ehr.clinic.example"], openHosts: ["portal.clinic.example"] };
	const rules = (sites: string[], block = sisters) => (phiLaunchArgs(sites, block)[0] ?? "").replace("--host-resolver-rules=", "").split(",");

	test("maps the parent domain away and excludes the open hosts", () => {
		const made = rules([]);
		for (const rule of ["MAP clinic.example ~NOTFOUND", "MAP *.clinic.example. ~NOTFOUND", "EXCLUDE ehr.clinic.example", "EXCLUDE *.ehr.clinic.example.", "EXCLUDE portal.clinic.example"]) expect(made).toContain(rule);
		expect(made).not.toContain("EXCLUDE *.portal.clinic.example");
	});

	test("never excludes a host that a listed site still blocks", () => {
		expect(rules(["https://lab.ehr.clinic.example"])).not.toContain("EXCLUDE *.ehr.clinic.example");
		expect(rules(["https://lab.ehr.clinic.example"])).toContain("EXCLUDE ehr.clinic.example");
		expect(rules(["https://clinic.example"]).filter((rule) => rule.startsWith("EXCLUDE"))).toEqual([]);
	});

	test("a proxy from the environment skips the parent domain", () => {
		expect(phiBlock([], { http_proxy: "http://proxy.example:1" }, sisters).env["no_proxy"]).toContain(".clinic.example");
	});

	test("the probe skips an open host and needs a name error for the others", () => {
		const sites = ["https://clinic.example"];
		const errors = new Map(probeUrls(sites, "n").map((url) => [url, url.includes("canary") ? "net::ERR_CONNECTION_REFUSED" : new URL(url).hostname.startsWith("dg-probe") ? "net::ERR_NAME_NOT_RESOLVED" : "net::ERR_UNSAFE_PORT"]));
		expect(() => probeVerdict(sites, "n", errors)).toThrow();
		expect(() => probeVerdict(sites, "n", errors, (url) => /^clinic\.example\.?$/.test(new URL(url).hostname))).not.toThrow();
	});

	test("the address of a closed sister host is found in each spelling", () => {
		expect(sisterOrigin("blob:https://third.clinic.example/1", sisters)).toBe("https://third.clinic.example");
		expect(sisterOrigin("https://THIRD.clinic.example./a", sisters)).toBeDefined();
		expect(sisterOrigin("https://portal.clinic.example/a", sisters)).toBeUndefined();
		expect(sisterOrigin("about:blank", sisters)).toBeUndefined();
	});
});
