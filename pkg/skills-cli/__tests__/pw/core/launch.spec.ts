import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { READY_TIMEOUT_MS, startDaemon } from "../../../src/pw/core/launch";
import { ENFORCE_MS } from "../../../src/pw/core/phi-guard";
import { configFile } from "../../../src/utils/phi-config";
import { PROBE_TIMEOUT_MS } from "../../../src/utils/phi-probe";
import { useTempEnv, useTempScratch } from "../../../src/pw/test-support";

const scratch = useTempScratch();
useTempEnv("DG_HOME");

const BROWSER_START_MS = 20_000;

test("a daemon gets the time of the browser start and of each PHI check before it is killed", () => {
	expect(READY_TIMEOUT_MS).toBeGreaterThanOrEqual(BROWSER_START_MS + PROBE_TIMEOUT_MS + ENFORCE_MS);
});

test("a daemon that is killed before it is ready did not check its downloads, and the error says so", async () => {
	mkdirSync(path.dirname(configFile()), { recursive: true });
	writeFileSync(configFile(), '[pw]\nphi_sites = ["https://ehr.test"]\n');
	const spec = { name: "slow", key: "slow", cwd: scratch.dir, outputDir: scratch.dir } as LaunchSpec;
	const failed = await startDaemon(spec, 1).catch((error: Error) => error.message);
	expect(failed).toContain("did not become ready");
	expect(failed).toContain("cannot tell if session 'slow' checked");
});
