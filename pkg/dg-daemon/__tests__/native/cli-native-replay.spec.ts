import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { nativeTestBin } from "../utils/daemon-harness";
import { CLI_FILES, replayLive, type Scenario } from "./ws-transcript";

const FOLDER = join(DAEMON_FIXTURE_DIR, "cli");
const NATIVE = nativeTestBin() !== undefined;

const scenarios = (): Scenario[] =>
	CLI_FILES.flatMap((file) => (JSON.parse(readFileSync(join(FOLDER, `${file}.json`), "utf8")) as { scenarios: Scenario[] }).scenarios);

const names = (): string[] => {
	try {
		return scenarios().map((scenario) => scenario.name);
	} catch {
		return [];
	}
};

describe("replaying the cli transcripts from disk against the daemon of DG_DAEMON_TEST_BIN", () => {
	it.each(names())("gives the recorded frames in order for %s", async (name) => {
		const scenario = scenarios().find((candidate) => candidate.name === name) as Scenario & { reducerOnly?: boolean };
		if (scenario.reducerOnly) return;

		await replayLive(scenario, { native: NATIVE });
	}, 120_000);

	it("runs at least one scenario", () => {
		expect(names().length).toBeGreaterThan(0);
	});

	it("keeps each real-binary recv timeout under 500 ms", () => {
		for (const scenario of scenarios() as Array<Scenario & { reducerOnly?: boolean }>) {
			if (scenario.reducerOnly) continue;
			for (const step of scenario.steps) {
				const frame = (step as { frame?: { timeoutMs?: number } }).frame;
				if (frame?.timeoutMs !== undefined) expect(frame.timeoutMs).toBeLessThan(500);
			}
		}
	});
});
