import { describe, expect, test } from "bun:test";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import { COMMANDS } from "../../../src/pw/commands/index";
import { CLEAN_VERBS, dirtyLine, failureOf, leaveBlood, type LeaveSeams, type LeaveTarget } from "../../../src/pw/core/blood-fallback";
import { BrowserMissingError, type LaunchSpec } from "../../../src/pw/core/browser";
import type { DaemonRequest, DaemonResponse, DaemonResult } from "../../../src/pw/core/socket";
import { clientEnv } from "../../../src/pw/test-support";
import type { SessionRecord } from "../../../src/pw/core/registry";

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

	test("gives the page crashed reason", () => {
		expect(failureOf("click", "click: Target crashed", undefined, undefined)).toBe("the page crashed");
		expect(failureOf("snapshot", "Page crashed", undefined, undefined)).toBe("the page crashed");
	});

	test("gives the page crashed reason when the automatic snapshot of a verb crashed", () => {
		for (const verb of ["snapshot", "click", "goto"])
			expect(failureOf(verb, undefined, "ariaSnapshot: Target crashed", undefined)).toBe("the page crashed");
	});

	test("gives nothing for a goto that failed after a 429 answer, and keeps the reason for other statuses", () => {
		expect(failureOf("goto", "page.goto: Timeout 30000ms exceeded.", undefined, 429)).toBeUndefined();
		expect(failureOf("goto", "page.goto: net::ERR_ABORTED at http://a.test/", undefined, 429)).toBeUndefined();
		expect(failureOf("goto", "page.goto: Timeout 30000ms exceeded.", undefined, 500)).toBe("the page did not load: timeout");
	});

	test("gives nothing for a 429 goto, whatever the automatic snapshot says", () => {
		expect(failureOf("goto", undefined, "ariaSnapshot: Timeout 5000ms exceeded.", 429)).toBeUndefined();
		expect(failureOf("goto", undefined, "ariaSnapshot: RangeError: Page memory limit exceeded", 429)).toBeUndefined();
	});

	test("reads only the first line of an error", () => {
		const strict = "click: Error: strict mode violation: getByRole('button') resolved to 2 elements:\n  1) <button>Page memory limit exceeded</button>";
		expect(failureOf("click", strict, undefined, undefined)).toBeUndefined();
		expect(failureOf("goto", 'goto: interrupted by another navigation to "http://a.test/net::ERR_FOO"', undefined, undefined)).toBeUndefined();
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

const TARGET: LeaveTarget = {
	name: "main",
	pid: 1,
	key: "main@0123abcd",
	socketPath: "/tmp/main.sock",
	cwd: "/work",
	outputDir: "/out",
	codegen: true,
	snapshotDepth: 4,
};

const request = (...argv: string[]): Extract<DaemonRequest, { params: unknown }> => ({
	id: "run",
	method: "run",
	params: { argv, cwd: "/work", raw: true, snapshotDepth: 3 },
});

const withLease = (message: ReturnType<typeof request>): ReturnType<typeof request> => ({ ...message, params: { ...message.params, lease: "L1" } });

const BLOOD_REPLY = (address?: string): DaemonResult => ({
	text: "blood text",
	exitCode: 1,
	lease: "L1",
	fallback: { reason: "the page script failed", ...(address ? { address } : {}) },
});

function harness(overrides: Partial<LeaveSeams> = {}, replies: DaemonResult[] = [], commitExit = 0) {
	const calls: string[] = [];
	const specs: LaunchSpec[] = [];
	const sent: DaemonRequest[] = [];
	const released: unknown[] = [];
	const seams: LeaveSeams = {
		pickLaunch: () => (calls.push("pickLaunch"), { executablePath: "/dl/chromium/chrome" }),
		readRecord: (key) => (key === TARGET.key ? ({ ...TARGET, browser: "blood", pid: 1 } as unknown as SessionRecord) : null),
		isLive: () => true,
		releaseKey: async (target) => (calls.push("releaseKey"), released.push(target), null),
		startDaemon: async (spec) => (calls.push("startDaemon"), specs.push(spec), 4242),
		call: async (_record, message): Promise<DaemonResponse> => {
			calls.push(`call:${message.method}`);
			sent.push(message);
			if (message.method === "commit" || message.method === "stay") return { id: message.id, result: { text: "", exitCode: commitExit } };
			return { id: message.id, result: replies.shift() ?? { text: "chromium text", exitCode: 0 } };
		},
		...overrides,
	};
	const runs = () => sent.filter((message) => message.method === "run");
	return { seams, calls, specs, sent, runs, released, env: clientEnv() };
}

describe("leaveBlood", () => {
	test("for a goto request it calls pickLaunch, releaseKey, one daemon start and one socket call with the request unchanged", async () => {
		const h = harness();
		const out = await leaveBlood(TARGET, request("goto", "http://127.0.0.1:1/"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:commit", "releaseKey", "startDaemon", "call:run", "call:stay"]);
		expect(h.sent[0]).toEqual({ id: "commit", method: "commit", lease: "L1" });
		expect(h.runs()).toEqual([withLease(request("goto", "http://127.0.0.1:1/"))]);
		expect(h.released).toEqual([{ key: "main@0123abcd", scratch: true }]);
		expect(h.env.stderr).toEqual([
			"- Browser: chromium. dg left Blood Browser (the page script failed) and ran pw goto one time in Chromium. Element refs from before are stale.",
		]);
		expect(h.env.stdout).toEqual([]);
		expect(out).toEqual({ text: "chromium text", exitCode: 0 });
	});

	test("for a snapshot request it loads the address once and then runs the snapshot once", async () => {
		const h = harness({}, [{ text: "loaded", exitCode: 0 }, { text: "snap", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs().map((message) => (message.method === "run" ? message.params.argv : []))).toEqual([["goto", "http://127.0.0.1:1/a"], ["snapshot"]]);
		expect(out.text).toBe("snap");
		expect(h.env.stderr).toEqual([
			"- Browser: chromium. dg left Blood Browser (the page script failed) and ran pw snapshot one time in Chromium, after it loaded http://127.0.0.1:1/a again. Element refs from before are stale.",
		]);
	});

	test("when the goto of a snapshot request fails it makes no snapshot call and returns the goto reply", async () => {
		const h = harness({}, [{ text: "goto failed", exitCode: 1 }]);
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs()).toHaveLength(1);
		expect(out).toEqual({ text: "goto failed", exitCode: 1 });
		expect(h.env.stderr).toEqual([
			"- Browser: chromium. dg left Blood Browser (the page script failed) and ran pw goto one time in Chromium. Element refs from before are stale.",
		]);
	});

	test("a key that a Chromium session took over is not closed and gets no request", async () => {
		const chrome = { ...TARGET, pid: 2, browser: "chromium" } as unknown as SessionRecord;
		const h = harness({ readRecord: (key) => (key === TARGET.key ? chrome : null) });
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:commit", "call:stay"]);
		expect(h.runs()).toEqual([]);
		expect(out.exitCode).toBe(1);
		expect(out.text).toBe(
			"blood text\ndg stayed in Blood Browser (the page script failed): the session changed before dg could move it, and dg ran nothing again. Next: run the command again.",
		);
	});

	test("a key with no record any more is not closed and gets no request", async () => {
		const h = harness({ readRecord: () => null });
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:commit", "call:stay"]);
		expect(out.exitCode).toBe(1);
	});

	test("a target with no pid still moves when the key holds a Blood record", async () => {
		const { pid: _pid, ...bare } = TARGET;
		const h = harness();
		const out = await leaveBlood(bare, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(out.exitCode).toBe(0);
	});

	test("a refused commit closes nothing, starts nothing and runs nothing", async () => {
		const h = harness({}, [], 1);
		const out = await leaveBlood(TARGET, request("click", "e1"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:commit"]);
		expect(out.exitCode).toBe(1);
		expect(out.text).toContain("the session changed before dg could move it, and dg ran nothing again");
	});

	test("a reply with no lease is treated as a refused commit", async () => {
		const h = harness();
		const out = await leaveBlood(TARGET, request("snapshot"), { ...BLOOD_REPLY(), lease: undefined }, h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch"]);
		expect(out.exitCode).toBe(1);
	});

	test("a goto request loads no address first even when the reply holds one", async () => {
		const h = harness();
		await leaveBlood(TARGET, request("goto", "http://127.0.0.1:1/b"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs()).toEqual([withLease(request("goto", "http://127.0.0.1:1/b"))]);
		expect(h.env.stderr[0]).not.toContain("again");
	});

	test("the spec for the daemon start carries the record members, the Chromium target and no fallback", async () => {
		const h = harness();
		await leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.specs).toEqual([
			{
				name: "main",
				key: "main@0123abcd",
				socketPath: "/tmp/main.sock",
				cwd: "/work",
				outputDir: "/out",
				codegen: true,
				snapshotDepth: 4,
				mode: "local",
				browser: "chromium",
				executablePath: "/dl/chromium/chrome",
				headless: true,
				scratch: true,
				profileDir: null,
				lease: "L1",
			},
		]);
		expect("fallback" in (h.specs[0] as object)).toBe(false);
		expect("storageState" in (h.specs[0] as object)).toBe(false);
	});

	test("a channel target becomes a browser name with no executable path", async () => {
		const h = harness({ pickLaunch: () => ({ channel: "chrome" }) });
		await leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.specs[0]?.browser).toBe("chrome");
		expect(h.specs[0]?.executablePath).toBeUndefined();
	});

	test("with no Chromium it closes nothing, writes the no-Chromium line and returns the Blood reply", async () => {
		const h = harness({
			pickLaunch: () => {
				throw new BrowserMissingError([]);
			},
		});
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.calls).toEqual(["call:stay"]);
		expect(h.sent).toEqual([{ id: "stay", method: "stay", lease: "L1" }]);
		expect(h.env.stderr).toEqual([
			"dg stayed in Blood Browser (the page script failed): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.",
		]);
		expect(out).toEqual({ text: "blood text", exitCode: 1 });
	});

	test("a releaseKey that returns 1 starts no daemon and returns the Blood text with exit code 1", async () => {
		const h = harness({ releaseKey: async () => (h.calls.push("releaseKey"), 1) });
		const out = await leaveBlood(TARGET, request("goto", "x"), { ...BLOOD_REPLY(), exitCode: 0 }, h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:commit", "releaseKey", "call:stay"]);
		expect(out).toEqual({ text: "blood text", exitCode: 1 });
	});

	test("a pickLaunch that throws another error tells the daemon to stay and rethrows", async () => {
		const h = harness({
			pickLaunch: () => {
				throw new Error("boom");
			},
		});
		await expect(leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams)).rejects.toThrow("boom");
		expect(h.sent.map((message) => message.method)).toEqual(["stay"]);
	});

	test("a switch that goes through commits, runs with the lease and then sends stay to the new daemon", async () => {
		const h = harness();
		await leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.sent.map((message) => message.method)).toEqual(["commit", "run", "stay"]);
		expect(h.sent.at(-1)).toEqual({ id: "stay", method: "stay", lease: "L1" });
	});

	test("the address goto and the replayed verb both carry the lease, and stay still goes out when the goto fails", async () => {
		const h = harness({}, [{ text: "goto failed", exitCode: 1 }]);
		await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs().map((message) => (message.method === "run" ? message.params.lease : undefined))).toEqual(["L1"]);
		expect(h.sent.at(-1)?.method).toBe("stay");
		const ok = harness({}, [{ text: "loaded", exitCode: 0 }, { text: "snap", exitCode: 0 }]);
		await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), ok.env, ok.seams);
		expect(ok.runs().map((message) => (message.method === "run" ? message.params.lease : undefined))).toEqual(["L1", "L1"]);
	});

	test("stay goes out when the replay throws", async () => {
		const h = harness({
			call: async (_record, message) => {
				h.sent.push(message);
				if (message.method === "run") throw new Error("socket gone");
				return { id: message.id, result: { text: "", exitCode: 0 } };
			},
		});
		const out = await leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(out.exitCode).toBe(1);
		expect(h.sent.at(-1)?.method).toBe("stay");
	});

	test.each([["snapshot", "e12"], ["screenshot", "f1e3"]])("a %s of the ref %s is not replayed: Chromium loads the address and the caller gets a new-ref line", async (verb, ref) => {
		const h = harness({}, [{ text: "loaded page", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request(verb, ref), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs().map((message) => (message.method === "run" ? message.params.argv : []))).toEqual([["goto", "http://127.0.0.1:1/a"]]);
		expect(out.exitCode).toBe(1);
		expect(out.text.split("\n")[0]).toBe("loaded page");
		expect(out.text.split("\n").at(-1)).toBe(
			`dg left Blood Browser (the page script failed) and did not run pw ${verb} ${ref}: a ref from Blood Browser can name another element in Chromium. Next: take a new ref from the snapshot of this page and run pw ${verb} again.`,
		);
	});

	test("a failed snapshot that holds a ref-like value only as a file name is replayed", async () => {
		const h = harness({}, [{ text: "loaded", exitCode: 0 }, { text: "snap", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request("snapshot", "--filename=e1"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(out).toEqual({ text: "snap", exitCode: 0 });
	});

	test("a state-load of a file named like a ref is replayed", async () => {
		const h = harness({}, [{ text: "loaded", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request("state-load", "e1"), { ...BLOOD_REPLY(), fallback: { reason: "state-load does not run in Blood Browser" } }, h.env, h.seams);
		expect(out.exitCode).toBe(0);
		expect(h.runs()).toHaveLength(1);
	});

	test.each([["screenshot", "aria-ref=e12"], ["snapshot", "aria-ref=f1e3 >> text=x"]])("a %s of the selector %s is not replayed", async (verb, selector) => {
		const h = harness({}, [{ text: "loaded page", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request(verb, selector), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.runs()).toHaveLength(1);
		expect(out.exitCode).toBe(1);
		expect(out.text.split("\n").at(-1)).toContain(`did not run pw ${verb} ${selector}`);
	});

	test("a saved session with the same name keeps dg in Blood Browser, because commands could reach it during the switch", async () => {
		const saved = { ...TARGET, key: "main", pid: 9, browser: "chromium" } as unknown as SessionRecord;
		const h = harness({ readRecord: (key) => (key === "main" ? saved : ({ ...TARGET, browser: "blood" } as unknown as SessionRecord)) });
		const out = await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.calls).toEqual(["pickLaunch", "call:stay"]);
		expect(out.exitCode).toBe(1);
		expect(out.text).toBe(
			"blood text\ndg stayed in Blood Browser (the page script failed): a saved session named main is open, and commands could reach it while dg moves this one. Next: run pw close, open with --scratch --headless --browser=chromium, and run the command again.",
		);
	});

	test("a snapshot with a selector instead of a ref is replayed", async () => {
		const h = harness({}, [{ text: "loaded", exitCode: 0 }, { text: "snap", exitCode: 0 }]);
		const out = await leaveBlood(TARGET, request("snapshot", "getByRole('main')"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(out).toEqual({ text: "snap", exitCode: 0 });
	});

	test("a daemon start that fails makes no socket call and returns the Chromium-start line first", async () => {
		const h = harness({
			startDaemon: async () => {
				throw new Error("Daemon exited with code 1 before it was ready");
			},
		});
		const out = await leaveBlood(TARGET, request("goto", "x"), BLOOD_REPLY(), h.env, h.seams);
		expect(h.calls).not.toContain("call:run");
		expect(out.exitCode).toBe(1);
		expect(out.text.split("\n")[0]).toBe("dg left Blood Browser (the page script failed), but Chromium did not start. No session is open.");
		expect(out.text).toContain("Daemon exited with code 1 before it was ready");
	});

	test("the notices and the stayed lines do not hold the word reload", async () => {
		const h = harness({}, [{ text: "loaded", exitCode: 0 }]);
		await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY("http://127.0.0.1:1/a"), h.env, h.seams);
		expect(h.env.stderr.join("\n")).not.toContain("reload");
		const missing = harness({
			pickLaunch: () => {
				throw new BrowserMissingError([]);
			},
		});
		await leaveBlood(TARGET, request("snapshot"), BLOOD_REPLY(), missing.env, missing.seams);
		expect(missing.env.stderr.join("\n")).not.toContain("reload");
		expect(dirtyLine("the page crashed", "click", "goto")).not.toContain("reload");
	});
});
