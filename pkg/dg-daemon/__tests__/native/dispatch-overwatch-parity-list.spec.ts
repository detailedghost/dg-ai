import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Entry = { path: string; kind: string; slice?: number };
type Lists = { native: string[]; bunOnly: Entry[] };

const TESTS = join(import.meta.dir, "..");
const REPO = join(TESTS, "..", "..", "..");
const lists = JSON.parse(readFileSync(join(TESTS, "native-parity.json"), "utf8")) as Lists;
const native = new Set(lists.native);
const bunOnly = new Map(lists.bunOnly.map((entry) => [entry.path, entry]));
const rel = (name: string): string => `pkg/dg-daemon/__tests__/${name}`;

const NATIVE = [
	"server/overwatch-frames.spec.ts",
	"server/overwatch-http.spec.ts",
	"server/local-pages.spec.ts",
	"dispatch/command-invocation.spec.ts",
	"dispatch/command-bounds.spec.ts",
	"dispatch/mention-routing.spec.ts",
	"native/overwatch-native-replay.spec.ts",
];

const IN_PROCESS = [
	"dispatch/admission-release.spec.ts",
	"dispatch/exec.spec.ts",
	"dispatch/kill-process-group.spec.ts",
	"dispatch/no-shell-source.spec.ts",
	"store/overwatch-board.spec.ts",
];

describe("native-parity.json after the dispatch and overwatch slice", () => {
	for (const name of NATIVE) {
		it(`lists ${name} as native and in no other list`, () => {
			expect(native.has(rel(name))).toBe(true);
			expect(bunOnly.has(rel(name))).toBe(false);
		});
	}

	for (const name of IN_PROCESS) {
		it(`lists ${name} as bun-runtime because it drives the code in process`, () => {
			expect(bunOnly.get(rel(name))?.kind).toBe("bun-runtime");
			expect(native.has(rel(name))).toBe(false);
		});
	}

	it("keeps no pending-slice entry that names slice 17 or an earlier slice", () => {
		const left = lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && (entry.slice ?? 0) <= 17).map((entry) => entry.path);

		expect(left).toEqual([]);
	});

	it("names a commands slice (18 to 21) in each remaining pending-slice entry", () => {
		for (const entry of lists.bunOnly.filter((item) => item.kind === "pending-slice")) {
			expect(entry.slice).toBeGreaterThanOrEqual(18);
			expect(entry.slice).toBeLessThanOrEqual(21);
		}
	});

	it("lists each native spec on disk", () => {
		for (const path of lists.native) expect(existsSync(join(REPO, path))).toBe(true);
	});
});
