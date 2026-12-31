import { describe, expect, test } from "bun:test";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import { COMMANDS } from "../../../src/pw/commands/index";
import { chromiumSpec, CLEAN_VERBS, dirtyLine, type Fallback, failureOf, type RunRequest, staleRef, switchToChromium, type SwitchSteps, type VerbResult } from "../../../src/pw/core/blood-fallback";
import { BrowserMissingError, type LaunchSpec } from "../../../src/pw/core/browser";
import { argsFor } from "../../../src/pw/test-support";

const DAEMON_VERBS = COMMANDS.filter((entry) => entry.spec.side === "daemon").map((entry) => entry.spec.name);

describe("CLEAN_VERBS", () => {
	test("holds exactly the 13 clean verbs, each a daemon verb", () => {
		expect([...(CLEAN_VERBS as readonly string[])].sort()).toEqual(
			[
				"goto",
				"snapshot",
				"screenshot",
				"pdf",
				"console",
				"network",
				"tab-list",
				"cookie-list",
				"cookie-get",
				"localstorage-list",
				"localstorage-get",
				"sessionstorage-list",
				"sessionstorage-get",
			].sort(),
		);
		for (const verb of CLEAN_VERBS) expect(DAEMON_VERBS).toContain(verb as string);
	});

	test("holds none of the verbs that can change state", () => {
		const unclean = [
			"eval", "click", "fill", "type", "press", "select", "upload", "reload", "go-back", "go-forward", "tab-new", "tab-close",
			"cookie-set", "localstorage-set", "sessionstorage-set", "route", "network-state-set", "state-save", "state-load",
			"dialog-accept", "tracing-start", "video-start", CODE_COMMAND.spec.name,
		];
		for (const verb of unclean) expect(CLEAN_VERBS as readonly string[]).not.toContain(verb);
	});
});

describe("failureOf", () => {
	test("refuses state-load with no error", () => {
		expect(failureOf("state-load", undefined, undefined, undefined)).toBe("state-load does not run in Blood Browser");
	});

	test("names the net error code of a goto", () => {
		for (const code of ["ERR_CONNECTION_REFUSED", "ERR_CERT_AUTHORITY_INVALID", "ERR_NAME_NOT_RESOLVED"])
			expect(failureOf("goto", `goto: net::${code} at http://127.0.0.1:1/`, undefined, undefined)).toBe(`the page did not load: net::${code}`);
	});

	test("gives timeout for a goto that times out", () => {
		expect(failureOf("goto", "goto: Timeout 60000ms exceeded.", undefined, undefined)).toBe("the page did not load: timeout");
	});

	test("gives the page script failure for the memory limit in any verb or in the snapshot error", () => {
		const text = "ariaSnapshot: RangeError: Page memory limit exceeded";
		for (const verb of ["snapshot", "goto", "click"]) expect(failureOf(verb, text, undefined, undefined)).toBe("the page script failed");
		expect(failureOf("goto", undefined, text, undefined)).toBe("the page script failed");
	});

	test("gives the page script failure for a snapshot timeout and for a read verb timeout", () => {
		expect(failureOf("goto", undefined, "ariaSnapshot: Timeout 5000ms exceeded.", undefined)).toBe("the page script failed");
		expect(failureOf("screenshot", "screenshot: Timeout 5000ms exceeded.", undefined, undefined)).toBe("the page script failed");
		expect(failureOf("pdf", "pdf: Timeout 5000ms exceeded.", undefined, undefined)).toBe("the page script failed");
		expect(failureOf("snapshot", "ariaSnapshot: Timeout 5000ms exceeded.", undefined, undefined)).toBe("the page script failed");
	});

	test("gives nothing for a timeout of a verb that names an element, because the element can be missing, and keeps the memory limit", () => {
		const text = "screenshot: Timeout 5000ms exceeded.";
		expect(failureOf("screenshot", text, undefined, undefined, true)).toBeUndefined();
		expect(failureOf("snapshot", undefined, "ariaSnapshot: Timeout 5000ms exceeded.", undefined, true)).toBeUndefined();
		expect(failureOf("screenshot", "screenshot: RangeError: Page memory limit exceeded", undefined, undefined, true)).toBe("the page script failed");
	});

	test("gives the page crashed reason", () => {
		expect(failureOf("click", "click: Target crashed", undefined, undefined)).toBe("the page crashed");
		expect(failureOf("snapshot", "Page crashed", undefined, undefined)).toBe("the page crashed");
	});

	test("gives the page crashed reason when the automatic snapshot of a verb crashed", () => {
		for (const verb of ["snapshot", "click", "goto"])
			expect(failureOf(verb, undefined, "ariaSnapshot: Target crashed", undefined)).toBe("the page crashed");
	});

	test("gives the timeout reason for a goto that timed out after an answer", () => {
		expect(failureOf("goto", "page.goto: Timeout 30000ms exceeded.", undefined, 500)).toBe("the page did not load: timeout");
	});

	test("reads only the first line of an error", () => {
		const strict = "click: Error: strict mode violation: getByRole('button') resolved to 2 elements:\n  1) <button>Page memory limit exceeded</button>";
		expect(failureOf("click", strict, undefined, undefined)).toBeUndefined();
		expect(failureOf("goto", 'goto: interrupted by another navigation to "http://a.test/net::ERR_FOO"', undefined, undefined)).toBeUndefined();
	});

	test("gives nothing for a text of the caller that an error quotes, and reads each form of an engine error", () => {
		for (const text of ["Page crashed", "Target crashed", "Page memory limit exceeded", "Timeout 5ms exceeded"]) {
			expect(failureOf("snapshot", `Invalid --depth '${text}': use a non-negative integer`, undefined, undefined)).toBeUndefined();
			expect(failureOf("screenshot", `"${text}" does not match any elements`, undefined, undefined)).toBeUndefined();
			for (const prefix of ["", "ariaSnapshot: ", "page.ariaSnapshot: ", "page.pdf: Protocol error (Page.printToPDF): ", "snapshot: RangeError: "])
				expect(failureOf("snapshot", `${prefix}${text}`, undefined, undefined)).toMatch(/^the page (crashed|script failed)$/);
		}
	});

	test("gives nothing when the snapshot error says the browser process ended", () => {
		expect(failureOf("goto", undefined, "Target page, context or browser has been closed", 403)).toBeUndefined();
	});

	test("gives the 403 reason for a goto with no error", () => {
		expect(failureOf("goto", undefined, undefined, 403)).toBe("the site answered 403");
	});

	test("gives nothing for the other statuses", () => {
		for (const status of [429, 401, 404, 500, 503]) expect(failureOf("goto", undefined, undefined, status)).toBeUndefined();
	});

	test("gives nothing for the verbs and errors that the table leaves out", () => {
		expect(failureOf("snapshot", "Ref e99 not found", undefined, undefined)).toBeUndefined();
		expect(failureOf("snapshot", undefined, undefined, 403)).toBeUndefined();
		expect(failureOf("snapshot", "net::ERR_CONNECTION_REFUSED", undefined, undefined)).toBeUndefined();
		expect(failureOf("click", "click: Timeout 5000ms exceeded.", undefined, undefined)).toBeUndefined();
	});

	test("gives nothing when the browser process ended", () => {
		for (const verb of ["goto", "snapshot", "click", "screenshot"])
			expect(failureOf(verb, "Target page, context or browser has been closed", undefined, undefined)).toBeUndefined();
	});
});

const request = (...argv: string[]): RunRequest => ({ id: "run", method: "run", params: { argv, cwd: "/work", raw: true, snapshotDepth: 3 } });
const REPLY = { text: "blood text", exitCode: 1 };
const FAILED = (address?: string): Fallback => ({ reason: "the page script failed", ...(address ? { address } : {}) });
const ADDRESS = "http://127.0.0.1:1/a";

function harness(replies: VerbResult[] = [], overrides: Partial<SwitchSteps> = {}) {
	const calls: string[] = [];
	const sent: RunRequest[] = [];
	const second: boolean[] = [];
	const steps: SwitchSteps = {
		pickLaunch: () => (calls.push("pick"), { channel: "chrome" }),
		swap: async () => (calls.push("swap"), true),
		run: async (again, secondRun) => (calls.push("run"), sent.push(again), second.push(secondRun), replies.shift() ?? { text: "chromium text", exitCode: 0 }),
		...overrides,
	};
	return { steps, calls, sent, second };
}

describe("switchToChromium", () => {
	test("runs a goto one time and unchanged, with no address load before it", async () => {
		const h = harness();
		const out = await switchToChromium("main", request("goto", "http://127.0.0.1:1/b"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.calls).toEqual(["pick", "swap", "run"]);
		expect(h.sent).toEqual([request("goto", "http://127.0.0.1:1/b")]);
		expect(out).toEqual({
			text: "chromium text",
			exitCode: 0,
			notice: "- Browser: chromium. dg left Blood Browser (the page script failed) and ran pw goto one time in Chromium. Element refs from before are stale.",
		});
	});

	test("loads the address one time and then runs the read verb one time", async () => {
		const h = harness([{ text: "loaded", exitCode: 0 }, { text: "snap", exitCode: 0 }]);
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.sent.map((message) => message.params.argv)).toEqual([["goto", ADDRESS], ["snapshot"]]);
		expect(out).toEqual({
			text: "snap",
			exitCode: 0,
			notice: `- Browser: chromium. dg left Blood Browser (the page script failed) and ran pw snapshot one time in Chromium, after it loaded the last address again. Element refs from before are stale.`,
		});
	});

	test("does not run the verb when the address load fails", async () => {
		const h = harness([{ text: "goto failed", exitCode: 1 }]);
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.sent).toHaveLength(1);
		expect(out.exitCode).toBe(1);
		expect(out.notice).toContain("ran pw goto one time in Chromium. Element");
	});

	test("a failed address load gives one fixed line, because its text can hold a secret of the address", async () => {
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), harness([{ text: "goto: failed\n- Page URL: https://a.test/net::ERR_PRIVATE_TOKEN", exitCode: 1 }]).steps);
		expect(out.text).toBe("The last address did not load in Chromium, so dg did not run pw snapshot. Next: run pw goto with the address again.");
	});

	test("a session that ends during the address load keeps its text", async () => {
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), harness([{ text: "not open", exitCode: 1, ended: true }]).steps);
		expect(out).toMatchObject({ text: "not open", exitCode: 1 });
	});

	test("runs the verb when the address loaded and only its snapshot failed", async () => {
		const h = harness([{ text: "snapshot failed", exitCode: 1, snapshotFailed: true }, { text: "saved", exitCode: 0 }]);
		const out = await switchToChromium("main", request("pdf"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.sent).toHaveLength(2);
		expect(out).toMatchObject({ text: "saved", exitCode: 0 });
	});

	test("does not run the verb while a dialog is open on the loaded page", async () => {
		const h = harness([{ text: "loaded page", exitCode: 0 }, { text: "", exitCode: 1, dialog: true }]);
		const out = await switchToChromium("main", request("screenshot"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.second).toEqual([false, true]);
		expect(out).toEqual({
			text: `loaded page\ndg left Blood Browser (the page script failed) and loaded the last address again in Chromium, but a dialog is open there, so dg did not run pw screenshot. Next: run pw dialog-accept or pw dialog-dismiss, then run pw screenshot again.`,
			exitCode: 1,
		});
	});

	test("does not run the verb when another tab is open in front of the loaded page", async () => {
		const h = harness([{ text: "loaded page", exitCode: 0 }, { text: "", exitCode: 1, otherTab: true }]);
		expect(await switchToChromium("main", request("screenshot"), REPLY, FAILED(ADDRESS), h.steps)).toEqual({
			text: "loaded page\ndg left Blood Browser (the page script failed) and loaded the last address again in Chromium, but that page opened another tab or closed, so dg did not run pw screenshot. Next: run pw tab-list and pw tab-select, then run pw screenshot again.",
			exitCode: 1,
		});
	});

	test("puts the text of the address load before a refused ref, and gives no notice of a second run", async () => {
		const h = harness([{ text: "loaded page", exitCode: 0 }, { text: "refused ref", exitCode: 1, staleRef: true }]);
		const out = await switchToChromium("main", request("snapshot", "e12"), REPLY, FAILED(ADDRESS), h.steps);
		expect(out).toEqual({ text: "loaded page\nrefused ref", exitCode: 1 });
	});

	test("with no Chromium it closes nothing and keeps the Blood reply", async () => {
		const h = harness([], {
			pickLaunch: () => {
				throw new BrowserMissingError([]);
			},
		});
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), h.steps);
		expect(h.calls).toEqual([]);
		expect(out).toEqual({
			...REPLY,
			notice: "dg stayed in Blood Browser (the page script failed): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.",
		});
	});

	test("rethrows another error of the pick before it closes anything", async () => {
		const h = harness([], {
			pickLaunch: () => {
				throw new Error("boom");
			},
		});
		await expect(switchToChromium("main", request("snapshot"), REPLY, FAILED(), h.steps)).rejects.toThrow("boom");
		expect(h.calls).toEqual([]);
	});

	test("the notices and the stayed lines do not hold the word reload", async () => {
		const out = await switchToChromium("main", request("snapshot"), REPLY, FAILED(ADDRESS), harness().steps);
		expect(out.notice).not.toContain("reload");
		expect(dirtyLine("the page crashed", "click", "goto")).not.toContain("reload");
	});
});

describe("chromiumSpec", () => {
	const blood: LaunchSpec = {
		name: "main",
		key: "main@0123abcd",
		socketPath: "/tmp/main.sock",
		cwd: "/work",
		outputDir: "/out",
		codegen: true,
		snapshotDepth: 4,
		mode: "local",
		browser: "blood",
		executablePath: "/opt/blood-browser",
		headless: true,
		scratch: true,
		profileDir: null,
		fallback: true,
	};
	const { fallback: _fallback, executablePath: _executablePath, ...kept } = blood;

	test("keeps the session members and drops the fallback and the Blood program", () => {
		expect(chromiumSpec(blood, { executablePath: "/dl/chrome" })).toStrictEqual({ ...kept, browser: "chromium", executablePath: "/dl/chrome" });
		expect(chromiumSpec(blood, { channel: "chrome" })).toStrictEqual({ ...kept, browser: "chrome" });
	});
});

describe("staleRef", () => {
	const specOf = (name: string) => [CODE_COMMAND, ...COMMANDS].find((entry) => entry.spec.name === name)?.spec as typeof CODE_COMMAND.spec;

	test.each([
		["snapshot", ["e12"], "e12"],
		["screenshot", ["f1e3"], "f1e3"],
		["screenshot", ["aria-ref=e12"], "aria-ref=e12"],
		["click", ["e5"], "e5"],
		["click", ["#a >> aria-ref = e5"], "#a >> aria-ref = e5"],
		...[
			" aria-ref=e5",
			"*aria-ref=e5",
			"#a >> *aria-ref=e5",
			"#a>>aria-ref=e5",
			"div >> internal:has=\"aria-ref=e5\"",
			"div >> internal:has=\"\\naria-ref=e5\"",
			"div >> internal:has=\"\\u0061ria-ref=e5\"",
			"div >> left-of=\"b >> aria-ref=e5\"",
			"getByRole('main').locator('aria-ref=e5')",
			"getByRole('main', { has: page.locator(`aria-ref = e5`) })",
			"getByRole('main').locator('\\x61ria-ref=e5')",
			"getByRole('main').locator('ar\\ia-ref=e5')",
		].map((target): [string, string[], string] => ["click", [target], target]),
		["fill", ["e5", "text"], "e5"],
		["drag", ["#a", "e6"], "e6"],
		["eval", ["(el) => el.id", "e7"], "e7"],
		["run-code", ["(page) => page.title()"], "with this code"],
		["run-code", ["--filename=script.js"], "with this code"],
	])("%s %j names the ref", (name, positionals, ref) => {
		expect(staleRef(specOf(name), argsFor(specOf(name), ...positionals))).toBe(ref);
	});

	test.each([
		["snapshot", ["--filename=e1"]],
		["snapshot", ["getByRole('main')"]],
		...["[data-aria-ref]", "[data-aria-ref=e5]", "[aria-ref=e5]", "#aria-ref", "text=aria-ref", "getByText('aria-ref')", "getByText('aria-ref=e5')", "getByText('it\\'s')", ".md\\:flex", "getByRole('main').locator('[data-aria-ref=e5]')"].map((target): [string, string[]] => ["click", [target]]),
		["state-load", ["e1"]],
		["fill", ["#name", "e1"]],
		["goto", ["e1"]],
	])("%s %j names none", (name, argv) => {
		expect(staleRef(specOf(name), argsFor(specOf(name), ...argv))).toBeUndefined();
	});
});
