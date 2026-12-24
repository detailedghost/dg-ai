import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGE_TEXT, ageOps } from "../../src/dgdb/age";
import { bytesToHex, hexToBytes, pqIdentityLine, withBadChecksum } from "./pq-line";

type Vector = { name: string; writer: string; seed: string; fileHex: string; plainHex?: string; error?: keyof typeof AGE_TEXT; dekError?: string };
type AgeFixture = { texts: Record<string, string>; testOnlySeeds: Record<string, string>; testOnlyKeyHex: string; vectors: Vector[] };

const FIXTURE = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "dgdb", "age.json");
const fixture: AgeFixture = JSON.parse(readFileSync(FIXTURE, "utf8"));

const NAMES = [
	"age-one",
	"age-second",
	"typage-one",
	"typage-second",
	"unknown-first",
	"unknown-long-body",
	"unknown-48-body",
	"no-match",
	"no-match-two",
	"bad-pq-stanza",
	"bad-pq-after-match",
	"first-stanza-changed",
	"mac-changed",
	"payload-changed",
	"payload-cut",
	"bad-version",
	"not-age",
	"empty",
	"plain-31",
	"plain-33",
	"plain-4097",
	"bad-checksum",
	"bad-checksum-not-age",
];

describe("age.json", () => {
	it("holds exactly the vectors of the plan", () => {
		expect(fixture.vectors.map((vector) => vector.name)).toEqual(NAMES);
	});

	it("holds the five texts of AGE_TEXT", () => {
		expect(fixture.texts).toEqual({ ...AGE_TEXT });
	});

	it("holds a 32-byte test key and low-entropy test seeds, and no identity text", () => {
		expect(fixture.testOnlyKeyHex).toHaveLength(64);
		expect(Object.values(fixture.testOnlySeeds).every((seed) => seed.length === 64)).toBe(true);
		expect(readFileSync(FIXTURE, "utf8")).not.toContain("AGE-SECRET-KEY-");
	});

	it("gives each vector either a plaintext or an error text key", () => {
		for (const vector of fixture.vectors) {
			expect(vector.plainHex === undefined).toBe(vector.error !== undefined);
			if (vector.error) expect(fixture.texts).toHaveProperty(vector.error);
			if (vector.dekError) expect(vector.plainHex).toBeDefined();
		}
	});
});

describe("ageOps.unwrap on the vectors", () => {
	for (const vector of fixture.vectors) {
		it(`gives the result of ${vector.name}`, async () => {
			const seedLine = pqIdentityLine(hexToBytes(vector.seed));
			const identity = vector.name.startsWith("bad-checksum") ? withBadChecksum(seedLine) : seedLine;
			const call = ageOps.unwrap(hexToBytes(vector.fileHex), identity);
			if (vector.error) {
				await expect(call.then(() => "opened", (error: Error) => error.message)).resolves.toBe(fixture.texts[vector.error]);
			} else {
				expect(bytesToHex(await call)).toBe(vector.plainHex as string);
			}
		});
	}

	it("opens the 32-byte test key for the one-recipient and two-recipient files of both writers", async () => {
		for (const name of ["age-one", "age-second", "typage-one", "typage-second", "unknown-first", "unknown-long-body", "unknown-48-body", "bad-pq-after-match"]) {
			const vector = fixture.vectors.find((candidate) => candidate.name === name) as Vector;
			expect(vector.plainHex).toBe(fixture.testOnlyKeyHex);
		}
	});

	it("opens plaintexts of 31, 33 and 4,097 bytes and keeps the wrong-length key for the data-key reader", () => {
		const sizes = Object.fromEntries(["plain-31", "plain-33", "plain-4097"].map((name) => {
			const vector = fixture.vectors.find((candidate) => candidate.name === name) as Vector;
			return [name, [(vector.plainHex as string).length / 2, vector.dekError]];
		}));
		expect(sizes).toEqual({ "plain-31": [31, "wrongLength"], "plain-33": [33, "wrongLength"], "plain-4097": [4097, "wrongLength"] });
	});

	it("checks the identity before the data", async () => {
		const bad = withBadChecksum(pqIdentityLine(hexToBytes(fixture.testOnlySeeds.a)));
		await expect(ageOps.unwrap(new Uint8Array(), bad)).rejects.toThrow(AGE_TEXT.badIdentity);
	});
});
