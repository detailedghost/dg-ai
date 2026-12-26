import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTestRunEndTasks } from "./test-run-end";

const fence = mkdtempSync(join(tmpdir(), "dg-test-home-"));

process.env.DG_PATH_FENCE = resolve(tmpdir());
process.env.DG_WINDOWS_HOME = fence;
process.env.HOME = fence;
process.env.DG_HOME = join(fence, ".dg");
process.env.AI_STATE_DIR = join(fence, "ai-state");
process.env.USERPROFILE = fence;
process.env.DG_AUTOSTART = "0";
process.env.DG_PW_BLOOD = "0";
for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) delete process.env[key];

afterAll(() => {
	runTestRunEndTasks();
	rmSync(fence, { recursive: true, force: true });
});
