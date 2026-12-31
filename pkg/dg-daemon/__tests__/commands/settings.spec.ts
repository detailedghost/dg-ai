import { expect, it } from "bun:test";
import { cleanupDgHome, freshDgHome, runDaemonCommand } from "../utils/daemon-harness";

it("dg daemon settings on the Bun daemon refuses with exit 1 and prints no address", async () => {
	const dgHome = freshDgHome();
	try {
		const result = await runDaemonCommand(dgHome, "settings");

		expect(result.exitCode).toBe(1);
		expect(result.stderr.trimEnd().split("\n").at(-1)).toBe("dg daemon: settings need the native daemon.");
		expect(result.stdout).toBe("");
	} finally {
		cleanupDgHome(dgHome);
	}
});
