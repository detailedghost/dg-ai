import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import {
	AgeError,
	assertAge,
	atLeastMin,
	decryptBytes,
	encryptBytes,
	generateIdentity,
	isPqIdentity,
	isPqRecipient,
	parseAgeVersion,
	parseRecipients,
	recipientOf,
} from "../../src/dgdb/age";
import { fakeAge } from "./fake-age";

afterEach(removeTempDirs);

describe("age version gate", () => {
	it("reads versions from age --version output", () => {
		expect(parseAgeVersion("v1.4.0\n")).toEqual([1, 4, 0]);
		expect(parseAgeVersion("1.10.2 (go1.26)")).toEqual([1, 10, 2]);
		expect(parseAgeVersion("none")).toBeUndefined();
	});

	it("accepts 1.4.0 and later and refuses anything older", () => {
		expect(atLeastMin([1, 4, 0])).toBe(true);
		expect(atLeastMin([1, 4, 1])).toBe(true);
		expect(atLeastMin([1, 10, 0])).toBe(true);
		expect(atLeastMin([2, 0, 0])).toBe(true);
		expect(atLeastMin([1, 3, 9])).toBe(false);
		expect(atLeastMin([0, 9, 9])).toBe(false);
	});

	it("assertAge passes on 1.4.0 and throws on 1.3.1 or unreadable output", async () => {
		await assertAge(fakeAge("v1.4.0"));
		await expect(assertAge(fakeAge("v1.3.1"))).rejects.toThrow("1.4.0 or later is required");
		await expect(assertAge(fakeAge("garbage"))).rejects.toThrow(AgeError);
	});
});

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

	it("generateIdentity returns a matching pair and recipientOf reads it back", async () => {
		const run = fakeAge();
		const made = await generateIdentity(run);
		expect(isPqRecipient(made.recipient)).toBe(true);
		expect(isPqIdentity(made.identity)).toBe(true);
		expect(await recipientOf(run, made.identity)).toBe(made.recipient);
	});

	it("never puts the identity on the command line", async () => {
		const run = fakeAge();
		const made = await generateIdentity(run);
		const dir = makeTempDir("dg-age-");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "r.txt");
		writeFileSync(file, made.recipient + "\n");
		const sealed = await encryptBytes(run, new Uint8Array([1, 2, 3]), file);
		expect(Array.from(await decryptBytes(run, sealed, made.identity))).toEqual([1, 2, 3]);
		expect(run.calls.flat().some((arg) => arg.includes("AGE-SECRET-KEY"))).toBe(false);
	});

	it("a wrong identity cannot open the data", async () => {
		const run = fakeAge();
		const a = await generateIdentity(run);
		const b = await generateIdentity(run);
		const dir = makeTempDir("dg-age-");
		const file = join(dir, "r.txt");
		writeFileSync(file, a.recipient + "\n");
		const sealed = await encryptBytes(run, new Uint8Array([9]), file);
		await expect(decryptBytes(run, sealed, b.identity)).rejects.toThrow("age decrypt failed");
	});
});
