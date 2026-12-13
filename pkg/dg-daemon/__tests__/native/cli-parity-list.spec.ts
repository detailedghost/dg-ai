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
	"server/chat-delivery.spec.ts",
	"server/cli-recv-wake.spec.ts",
	"server/session-adopt.spec.ts",
	"server/session-connect.spec.ts",
	"server/upgrade-origin-and-host.spec.ts",
	"session/capability-set.spec.ts",
	"session/frame-security.spec.ts",
	"session/idle-ttl.spec.ts",
	"session/restart.spec.ts",
	"session/session-ttl.spec.ts",
];

describe("native-parity.json after the cli socket slice", () => {
	for (const name of MOVED) {
		it(`lists ${name} as native and no longer as pending slice 9`, () => {
			expect(native.has(rel(name))).toBe(true);
			expect(bunOnly.has(rel(name))).toBe(false);
		});
	}

	it("lists agent-message-retention.spec.ts as bun-runtime because native prunes on the hourly gate", () => {
		const entry = bunOnly.get(rel("server/agent-message-retention.spec.ts"));

		expect(entry?.kind).toBe("bun-runtime");
		expect(native.has(rel("server/agent-message-retention.spec.ts"))).toBe(false);
	});

	it("keeps no pending-slice 9 entry in any directory", () => {
		const left = lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && entry.slice === 9).map((entry) => entry.path);

		expect(left).toEqual([]);
	});

	it("keeps heap-leak.spec.ts pending slice 16 because it drives a job", () => {
		const entry = bunOnly.get(rel("server/heap-leak.spec.ts"));

		expect(entry?.kind).toBe("pending-slice");
		expect(entry?.slice).toBe(16);
		expect(native.has(rel("server/heap-leak.spec.ts"))).toBe(false);
	});

	it("lists each native spec on disk and in one list only", () => {
		for (const path of lists.native) {
			expect(() => readFileSync(join(REPO, path), "utf8")).not.toThrow();
			expect(bunOnly.has(path)).toBe(false);
		}
	});

	it("lists the cli transcript replay spec as native and the cli fixture spec as bun-runtime", () => {
		expect(native.has(rel("native/cli-native-replay.spec.ts"))).toBe(true);
		expect(bunOnly.get(rel("native/cli-fixtures.spec.ts"))?.kind).toBe("bun-runtime");
		expect(native.has(rel("native/cli-fixtures.spec.ts"))).toBe(false);
	});
});
