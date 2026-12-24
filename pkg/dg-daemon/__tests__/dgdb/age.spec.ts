import { describe, expect, it } from "bun:test";
import { isPqIdentity, isPqRecipient, parseRecipients } from "../../src/dgdb/age";

describe("post-quantum only", () => {
	it("tells post-quantum keys from legacy ones", () => {
		expect(isPqRecipient("age1pq1" + "q".repeat(60))).toBe(true);
		expect(isPqRecipient("age1" + "q".repeat(58))).toBe(false);
		expect(isPqRecipient("age1pq1short")).toBe(false);
		expect(isPqIdentity("AGE-SECRET-KEY-PQ-1" + "Q".repeat(30))).toBe(true);
		expect(isPqIdentity("AGE-SECRET-KEY-1" + "Q".repeat(30))).toBe(false);
	});

	it("parses a recipients file and refuses a legacy line", () => {
		const pq = "age1pq1" + "q".repeat(60);
		expect(parseRecipients("# note\n\n" + pq + "\n" + pq + "\n")).toEqual([pq]);
		expect(() => parseRecipients("age1" + "q".repeat(58) + "\n")).toThrow("age1pq1");
	});
});
