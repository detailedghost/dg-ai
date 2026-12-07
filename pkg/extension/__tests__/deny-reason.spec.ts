import { describe, expect, it } from "bun:test";
import { denyReasonSuffix, REASON_MAX_CHARS } from "@/lib/background/deny-reason";

describe("denyReasonSuffix", () => {
	it("is empty with no reason or a blank one", () => {
		expect(denyReasonSuffix(undefined)).toBe("");
		expect(denyReasonSuffix("   ")).toBe("");
	});

	it("quotes the reason after a fixed lead", () => {
		expect(denyReasonSuffix("wrong site")).toBe(' Reason from the user: "wrong site"');
	});

	it("shows control and format characters as escapes", () => {
		const suffix = denyReasonSuffix("a‮b\u0007c\nd");
		expect(suffix).toContain("\\u202e");
		expect(suffix).toContain("\\u0007");
		expect(suffix).toContain("\\u000a");
		expect(suffix).not.toMatch(/[\u0000-\u001f‮]/);
	});

	it("clips the text at 300 characters", () => {
		const suffix = denyReasonSuffix("x".repeat(1_000));
		expect(suffix).toBe(` Reason from the user: "${"x".repeat(REASON_MAX_CHARS)}"`);
	});

	it("shows line and paragraph separators as escapes", () => {
		const suffix = denyReasonSuffix("a\u2028b\u2029c");
		expect(suffix).toContain("\\u2028");
		expect(suffix).toContain("\\u2029");
		expect(suffix).not.toMatch(/[\u2028\u2029]/);
	});

	it("clips before escaping so an escape is never cut", () => {
		const suffix = denyReasonSuffix(`${"x".repeat(REASON_MAX_CHARS - 1)}\u202e`);
		expect(suffix).toBe(` Reason from the user: "${"x".repeat(REASON_MAX_CHARS - 1)}\\u202e"`);
	});

	it("clips by code points so a surrogate pair is never cut", () => {
		const reason = "😀".repeat(REASON_MAX_CHARS + 5);
		expect(denyReasonSuffix(reason)).toBe(` Reason from the user: "${"😀".repeat(REASON_MAX_CHARS)}"`);
	});
});
