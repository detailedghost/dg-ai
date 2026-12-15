import { describe, expect, it } from "bun:test";
import { PW_EXT_MAX_STEP_CHARS, type PwExtRequest, pwExtStep, validatePwExtRequest } from "../src/pw-ext-format";
import { PW_EXT_READ_VERBS, PW_EXT_WEBMCP_VERBS, PW_EXT_WRITE_VERBS } from "../src/pw-ext-format";

describe("pwExtStep", () => {
	it.each<[PwExtRequest, string]>([
		[{ verb: "open", url: "https://github.com/login?next=/x" }, "Opening github.com"],
		[{ verb: "new", url: "https://example.org/a" }, "Opening example.org"],
		[{ verb: "open", url: "not a url" }, "Opening a page"],
		[{ verb: "click", target: 'getByText("Sign in")' }, "Clicking Sign in"],
		[{ verb: "click", target: "getByLabel('Email').first()" }, "Clicking Email"],
		[{ verb: "click", target: "e12" }, "Clicking an element"],
		[{ verb: "click", at: [3, 4], trusted: true }, "Clicking a point"],
		[{ verb: "fill", target: 'getByPlaceholder("Search")', value: "hunter2" }, "Filling Search"],
		[{ verb: "fill", target: "e3", value: "hunter2" }, "Filling a field"],
		[{ verb: "snapshot" }, "Reading the page"],
		[{ verb: "go-back" }, "Going back"],
		[{ verb: "close", group: true }, "Closing the tab group"],
		[{ verb: "close" }, "Closing a tab"],
		[{ verb: "close", keptKey: "kept-group-1" }, "Closing a kept tab group"],
		[{ verb: "close", keptAll: true }, "Closing the kept tab groups"],
		[{ verb: "groups" }, "Listing kept tab groups"],
	])("describes %j as %s", (request, step) => {
		expect(pwExtStep(request)).toBe(step);
	});

	it("never repeats a typed value or a secret", () => {
		const step = pwExtStep({ verb: "fill", target: "e3", value: "hunter2", secret: true });

		expect(step).not.toContain("hunter2");
	});

	it("keeps a long label within the step cap", () => {
		const step = pwExtStep({ verb: "click", target: `getByText("${"w".repeat(300)}")` });

		expect(step.length).toBeLessThanOrEqual(PW_EXT_MAX_STEP_CHARS);
	});

	it("drops control characters from a label", () => {
		expect(pwExtStep({ verb: "click", target: 'getByText("Sign\\u0000 \\u202ein")' })).not.toMatch(/[\u0000-\u001f‮]/);
	});

	it("has a plain sentence for every verb", () => {
		const verbs = [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS, ...PW_EXT_WEBMCP_VERBS];

		for (const verb of verbs) {
			const step = pwExtStep({ verb } as PwExtRequest);
			expect(step, verb).toMatch(/^[A-Z]/);
			expect(step.length, verb).toBeGreaterThan(5);
			expect(step.length, verb).toBeLessThanOrEqual(PW_EXT_MAX_STEP_CHARS);
		}
	});
});

describe("validatePwExtRequest step", () => {
	it.each<PwExtRequest>([{ verb: "snapshot" }, { verb: "click", target: "e1" }, { verb: "go-back" }, { verb: "eval", expression: "1" }])(
		"carries step on $verb and leaves it off when absent",
		(request) => {
			expect(validatePwExtRequest({ ...request, step: "Reading the page" })).toEqual({ ...request, step: "Reading the page" });
			expect(validatePwExtRequest(request)).toEqual(request);
		},
	);

	it("carries step next to phiSites", () => {
		const request = { verb: "snapshot" as const, step: "Reading the page", phiSites: ["https://ehr.example.org"] };

		expect(validatePwExtRequest(request)).toEqual(request);
	});

	it.each([
		["a number", 3],
		["empty", ""],
		["too long", "x".repeat(PW_EXT_MAX_STEP_CHARS + 1)],
	])("rejects a step that is %s", (_name, step) => {
		expect(() => validatePwExtRequest({ verb: "snapshot", step })).toThrow(/step/);
	});
});
