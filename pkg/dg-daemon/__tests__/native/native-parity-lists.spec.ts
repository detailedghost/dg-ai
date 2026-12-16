import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

type BunOnly = { path: string; kind: string; reason: string; slice?: number };
type Lists = { native: string[]; bunOnly: BunOnly[] };

const ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const lists = JSON.parse(readFileSync(join(import.meta.dir, "..", "native-parity.json"), "utf8")) as Lists;

const PRESTART = "pkg/dg-daemon/__tests__/prestart.spec.ts";
const SINGLE_INSTANCE = "pkg/dg-daemon/__tests__/server/single-instance.spec.ts";
const ACTIVE_RECORD = "pkg/dg-daemon/__tests__/native/active-daemon-record.spec.ts";

const entryOf = (path: string): BunOnly | undefined => lists.bunOnly.find((entry) => entry.path === path);

describe("native-parity.json after the one-shot lands", () => {
	it("leaves no bunOnly entry that is pending on the prestart one-shot", () => {
		expect(lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && entry.slice === 5)).toEqual([]);
	});

	it("lists prestart.spec.ts as bun-runtime, because it injects Bun seams", () => {
		expect(entryOf(PRESTART)?.kind).toBe("bun-runtime");
		expect(lists.native).not.toContain(PRESTART);
	});

	it("lists single-instance.spec.ts as bun-runtime, because it asserts the Bun order and the port fallback", () => {
		expect(entryOf(SINGLE_INSTANCE)?.kind).toBe("bun-runtime");
		expect(lists.native).not.toContain(SINGLE_INSTANCE);
	});

	it("runs the active-daemon record spec against the native binary", () => {
		expect(lists.native).toContain(ACTIVE_RECORD);
		expect(entryOf(ACTIVE_RECORD)).toBeUndefined();
	});

	it("points every listed path at a file that exists", () => {
		const paths = [...lists.native, ...lists.bunOnly.map((entry) => entry.path)];

		expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
	});
});
