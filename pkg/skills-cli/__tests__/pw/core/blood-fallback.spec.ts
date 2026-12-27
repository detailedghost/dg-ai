import { describe, expect, test } from "bun:test";
import { CODE_COMMAND } from "../../../src/pw/code/index";
import { COMMANDS } from "../../../src/pw/commands/index";
import { CLEAN_VERBS, failureOf } from "../../../src/pw/core/blood-fallback";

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
