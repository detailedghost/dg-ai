import { describe, expect, test } from "bun:test";
import {
	PW_EXT_READ_GRANT_VERBS,
	PW_EXT_READ_ONLY_LEAD,
	PW_EXT_READ_ONLY_TAIL,
	pwExtReadGrantCovers,
	type PwExtRequest,
	validatePwExtRequest,
} from "../src/pw-ext-format";
import { REMOTE_READ_VERBS } from "../src/remote-approval-format";

const cover = (request: Record<string, unknown>) => pwExtReadGrantCovers(request as unknown as PwExtRequest);

describe("pw --ext read grant verbs", () => {
	test("are the ten names of the read-only card, in order", () => {
		expect([...PW_EXT_READ_GRANT_VERBS]).toEqual([
			"open",
			"new",
			"current",
			"snapshot",
			"screenshot",
			"selection",
			"console",
			"count",
			"network",
			"storage",
		]);
	});

	test("are the same list the passkey page offers", () => {
		expect([...PW_EXT_READ_GRANT_VERBS]).toEqual([...REMOTE_READ_VERBS]);
	});

	test.each(["snapshot", "network", "storage", "open", "new", "current", "screenshot", "selection", "console", "count"])(
		"cover %s without values",
		(verb) => {
			expect(cover({ verb })).toBe(true);
		},
	);

	test.each([
		{ verb: "network", values: true },
		{ verb: "storage", values: true },
		{ verb: "reload" },
		{ verb: "go-back" },
		{ verb: "go-forward" },
		{ verb: "click" },
		{ verb: "eval" },
		{ verb: "fetch" },
		{ verb: "mousewheel" },
		{ verb: "tools" },
		{ verb: "fill" },
		{ verb: "localstorage-set" },
		{ verb: "call" },
		{ verb: "webmcp-call" },
		{ verb: "upload" },
		{ verb: "credential" },
		{ verb: "unmask" },
		{ verb: "trusted" },
	])("do not cover %o", (request) => {
		expect(cover(request)).toBe(false);
	});

	test("words of the read-only refusal keep the site sentence the snipe driver reads", () => {
		const text = `${PW_EXT_READ_ONLY_LEAD} the agent may not use example.test. Nothing ran.${PW_EXT_READ_ONLY_TAIL}`;
		expect(text).toBe(
			"The person allowed read-only access; the agent may not use example.test. Nothing ran. Read-only verbs still run.",
		);
		expect(/\bthe agent may not use .* Nothing ran\./s.test(text)).toBe(true);
		expect(text.endsWith("Retry.")).toBe(false);
	});
});

describe("the ten read grant verbs on the wire", () => {
	const MINIMAL: Record<string, Record<string, unknown>> = {
		open: { url: "https://example.test/" },
		new: { url: "https://example.test/" },
		current: {},
		snapshot: {},
		screenshot: {},
		selection: {},
		console: {},
		count: { target: "e1" },
		network: {},
		storage: {},
	};

	test.each([...PW_EXT_READ_GRANT_VERBS])("%s takes no trusted flag, so trusted input never rides on a read grant", (verb) => {
		expect(() => validatePwExtRequest({ verb, ...MINIMAL[verb] })).not.toThrow();
		expect(() => validatePwExtRequest({ verb, ...MINIMAL[verb], trusted: true })).toThrow();
	});

	test("click with trusted is not covered, with or without the flag", () => {
		expect(cover({ verb: "click", trusted: true })).toBe(false);
		expect(cover({ verb: "type", trusted: true })).toBe(false);
	});
});
