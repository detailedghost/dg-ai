import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { replayLive, type Scenario, WS_FILES } from "./ws-transcript";
import { nativeTestBin } from "../utils/daemon-harness";

const FOLDER = join(DAEMON_FIXTURE_DIR, "ws");
const NATIVE = nativeTestBin() !== undefined;

const scenarios = (): Scenario[] =>
	WS_FILES.flatMap((file) => (JSON.parse(readFileSync(join(FOLDER, `${file}.json`), "utf8")) as { scenarios: Scenario[] }).scenarios);

const names = (): string[] => {
	try {
		return scenarios().map((scenario) => scenario.name);
	} catch {
		return [];
	}
};

describe("replaying the ws transcripts from disk against the daemon of DG_DAEMON_TEST_BIN", () => {
	it.each(names())("gives the recorded frames in order for %s", async (name) => {
		const scenario = scenarios().find((candidate) => candidate.name === name) as Scenario;

		await replayLive(scenario, { native: NATIVE });
	}, 120_000);

	it("runs at least one scenario", () => {
		expect(names().length).toBeGreaterThan(0);
	});
});
