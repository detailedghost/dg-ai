import { afterAll, afterEach } from "bun:test";
import { REAP_HOOK_MS, reapChildren } from "./utils/child-registry";
import { removeAllScratchDirs, sweepOtherFiles } from "./utils/scratch-dirs";

const SCRATCH_HOOK_MS = 60_000;

afterEach(() => sweepOtherFiles());

afterAll(async () => {
	const leaked = await reapChildren();
	if (leaked > 0) {
		throw new Error(`${leaked} child process(es) a spec started were still alive at the end of the file`);
	}
}, REAP_HOOK_MS);

afterAll(removeAllScratchDirs, SCRATCH_HOOK_MS);
