import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Lists = { native: string[]; bunOnly: { path: string; kind: string; slice?: number }[] };

const TESTS = join(import.meta.dir, "..");
const REPO = join(TESTS, "..", "..", "..");
const lists = JSON.parse(readFileSync(join(TESTS, "native-parity.json"), "utf8")) as Lists;
const native = new Set(lists.native);
const bunOnly = new Map(lists.bunOnly.map((entry) => [entry.path, entry]));

const CLI_HELPERS = ["connectCli", "cliSocket", "runDaemonCommand", "spawnSession"];
const rel = (name: string): string => `pkg/dg-daemon/__tests__/${name}`;
const source = (name: string): string => readFileSync(join(REPO, rel(name)), "utf8");
const usesCli = (name: string): boolean => CLI_HELPERS.some((helper) => source(name).includes(helper));

describe("native-parity.json after the ws chat slice", () => {
	it("lists the friendly-name spec as native because it needs only /start, a /ws session list and in-process token resolution", () => {
		const name = "server/session-friendly-name.spec.ts";

		expect(usesCli(name)).toBe(false);
		expect(native.has(rel(name))).toBe(true);
		expect(bunOnly.has(rel(name))).toBe(false);
	});

	it("lists the ws fixture spec as bun-runtime and the transcript replay spec as native, and the replay starts a native process through the harness", () => {
		const fixtures = rel("native/ws-fixtures.spec.ts");
		const replay = rel("native/ws-native-replay.spec.ts");

		expect(bunOnly.get(fixtures)?.kind).toBe("bun-runtime");
		expect(native.has(fixtures)).toBe(false);
		expect(native.has(replay)).toBe(true);
		expect(bunOnly.has(replay)).toBe(false);
		expect(source("native/ws-native-replay.spec.ts")).toContain("replayLive");
		expect(source("native/ws-transcript.ts")).toContain("spawnServe");
	});

	it("lists the connect handshake spec as native or bun-runtime when it spawns the daemon", () => {
		const name = "server/connect-handshake.spec.ts";
		const listed = native.has(rel(name)) || bunOnly.get(rel(name))?.kind === "bun-runtime";

		expect(source(name).includes("spawnServe") ? listed : true).toBe(true);
	});
});
