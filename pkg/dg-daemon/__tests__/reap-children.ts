import { afterAll } from "bun:test";
import { REAP_HOOK_MS, reapChildren } from "./utils/child-registry";

afterAll(async () => {
	const leaked = await reapChildren();
	if (leaked > 0) {
		throw new Error(`${leaked} child process(es) a spec started were still alive at the end of the file`);
	}
}, REAP_HOOK_MS);
