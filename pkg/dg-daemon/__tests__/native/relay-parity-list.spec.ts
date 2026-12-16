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

const MOVED = [
	"server/inbox-relay.spec.ts",
	"server/proto-relay.spec.ts",
	"server/pw-ext-relay.spec.ts",
	"server/pw-ext-stop.spec.ts",
	"server/pw-ext-credential.spec.ts",
	"server/pw-ext-credential-read.spec.ts",
	"native/relay-native-replay.spec.ts",
];
const IN_PROCESS = ["server/browser-relay.spec.ts", "server/pw-ext-revoked.spec.ts", "native/relay-fixtures.spec.ts", "native/relay-case-map.spec.ts"];

describe("native-parity.json after the relay slice", () => {
	for (const name of MOVED) {
		it(`lists ${name} as native and no longer as pending slice 13`, () => {
			expect(native.has(rel(name))).toBe(true);
			expect(bunOnly.has(rel(name))).toBe(false);
		});
	}

	for (const name of IN_PROCESS.slice(0, 2)) {
		it(`lists ${name} as bun-runtime because it drives the relay in process`, () => {
			expect(bunOnly.get(rel(name))?.kind).toBe("bun-runtime");
			expect(native.has(rel(name))).toBe(false);
		});
	}

	it("keeps no pending-slice 13 entry in any directory", () => {
		const left = lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && entry.slice === 13).map((entry) => entry.path);

		expect(left).toEqual([]);
	});

	it("lists each native spec on disk and in one list only", () => {
		for (const path of lists.native) {
			expect(() => readFileSync(join(REPO, path), "utf8")).not.toThrow();
			expect(bunOnly.has(path)).toBe(false);
		}
	});
});
