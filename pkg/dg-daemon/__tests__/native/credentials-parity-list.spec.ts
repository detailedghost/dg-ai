import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Entry = { path: string; kind: string; slice?: number };
type Lists = { native: string[]; bunOnly: Entry[] };

const TESTS = join(import.meta.dir, "..");
const REPO = join(TESTS, "..", "..", "..");
const lists = JSON.parse(readFileSync(join(TESTS, "native-parity.json"), "utf8")) as Lists;
const native = new Set(lists.native);
const bunOnly = new Map(lists.bunOnly.map((entry) => [entry.path, entry]));
const rel = (name: string): string => `pkg/dg-daemon/__tests__/${name}`;

const MOVED = ["server/credentials-frame.spec.ts", "server/secret-intake.spec.ts", "server/service-api.spec.ts"];
const LATER = [
	["server/pw-ext-credential.spec.ts", 13],
	["server/pw-ext-credential-read.spec.ts", 13],
	["server/service-api-refresh.spec.ts", 16],
	["server/job-credentials-route.spec.ts", 16],
] as const;

describe("native-parity.json after the credentials slice", () => {
	for (const name of MOVED) {
		it(`lists ${name} as native and no longer as pending slice 10`, () => {
			expect(native.has(rel(name))).toBe(true);
			expect(bunOnly.has(rel(name))).toBe(false);
		});
	}

	for (const [name, slice] of LATER) {
		it(`keeps ${name} pending slice ${slice} because it uses a later surface`, () => {
			const entry = bunOnly.get(rel(name));

			expect(entry?.kind).toBe("pending-slice");
			expect(entry?.slice).toBe(slice);
			expect(native.has(rel(name))).toBe(false);
		});
	}

	it("keeps no pending-slice 10 entry in any directory", () => {
		const left = lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && entry.slice === 10).map((entry) => entry.path);

		expect(left).toEqual([]);
	});

	it("lists each native spec on disk and in one list only", () => {
		for (const path of lists.native) {
			expect(() => readFileSync(join(REPO, path), "utf8")).not.toThrow();
			expect(bunOnly.has(path)).toBe(false);
		}
	});
});
