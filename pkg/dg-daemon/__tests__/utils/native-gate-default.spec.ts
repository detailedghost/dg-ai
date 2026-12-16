import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const SETS_NATIVE_ONE = /DG_DAEMON_NATIVE["']?\s*[:=]\s*["']1["']|DG_DAEMON_NATIVE=1/;

describe("the daemon test harness on the default gate", () => {
	it("does not set DG_DAEMON_NATIVE=1 in daemon-harness.ts", () => {
		const source = readFileSync(join(import.meta.dir, "daemon-harness.ts"), "utf8");

		expect(SETS_NATIVE_ONE.test(source)).toBe(false);
	});

	it("does not set DG_DAEMON_NATIVE=1 in scripts/native-daemon-parity.ts", () => {
		const source = readFileSync(join(ROOT, "scripts", "native-daemon-parity.ts"), "utf8");

		expect(SETS_NATIVE_ONE.test(source)).toBe(false);
	});
});
