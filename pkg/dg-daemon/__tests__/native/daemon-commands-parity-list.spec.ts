import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkNativeParity, realParityInput } from "../utils/native-parity-list";

type Entry = { path: string; kind: string; slice?: number; reason: string };
type Lists = { native: string[]; bunOnly: Entry[] };

const TESTS = join(import.meta.dir, "..");
const lists = JSON.parse(readFileSync(join(TESTS, "native-parity.json"), "utf8")) as Lists;
const rel = (name: string): string => `pkg/dg-daemon/__tests__/${name}`;
const bunOnly = (name: string): Entry | undefined => lists.bunOnly.find((entry) => entry.path === rel(name));

const IN_PROCESS = [
	"commands/start.spec.ts",
	"commands/stop.spec.ts",
	"commands/managed-start-stop.spec.ts",
	"commands/autostart.spec.ts",
	"commands/stop-jobs-listing.spec.ts",
];
const THROUGH_HARNESS = ["commands/origin.spec.ts", "commands/serve-exit-code.spec.ts", "server/status-command.spec.ts"];

describe("native-parity.json after the lifecycle commands slice", () => {
	it.each(IN_PROCESS)("lists %s as bun-runtime and not as native", (name) => {
		expect(bunOnly(name)?.kind).toBe("bun-runtime");
		expect(lists.native).not.toContain(rel(name));
	});

	it.each(THROUGH_HARNESS)("lists %s as native and not in the bun-only list", (name) => {
		expect(lists.native).toContain(rel(name));
		expect(bunOnly(name)).toBeUndefined();
	});

	it("keeps no pending-slice 19 entry", () => {
		expect(lists.bunOnly.filter((entry) => entry.kind === "pending-slice" && entry.slice === 19).map((entry) => entry.path)).toEqual([]);
	});

	it("lists the completion tree spec as native, because the completion verb runs natively", () => {
		expect(lists.native).toContain(rel("completion-tree.spec.ts"));
		expect(bunOnly("completion-tree.spec.ts")).toBeUndefined();
	});

	it("lists the commands replay spec as native", () => {
		expect(lists.native).toContain(rel("native/daemon-commands-native-replay.spec.ts"));
	});

	it("passes the list checker for every spec on disk", () => {
		expect(checkNativeParity(realParityInput())).toEqual([]);
	});

	it("keeps origin.spec.ts on the harness spawner and off a direct Bun entry spawn", () => {
		const source = readFileSync(join(TESTS, "commands", "origin.spec.ts"), "utf8");

		expect(source).toMatch(/runDaemonCommand\s*\(/);
		expect(source).not.toMatch(/Bun\.spawn\(\s*\[[^\]]*\bENTRY\b/);
	});
});
