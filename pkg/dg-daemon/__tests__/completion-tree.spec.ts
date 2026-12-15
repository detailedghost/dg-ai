import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { completionScript } from "@dg/common/completion";
import { cleanupDgHome, freshDgHome, runDaemonCommand } from "./utils/daemon-harness";

const GENERATOR = join(import.meta.dir, "..", "..", "..", "scripts", "completion-trees.ts");

describe("the dg daemon completion tree", () => {
	test("completion-tree.json matches the registered commands; run bun scripts/completion-trees.ts after a command change", () => {
		const run = Bun.spawnSync([process.execPath, GENERATOR, "--check", "dg-daemon"], { stdout: "pipe", stderr: "pipe" });
		expect(run.stderr.toString()).toBe("");
		expect(run.exitCode).toBe(0);
	}, 30_000);

	test("dg daemon completion prints the dg script", async () => {
		const dgHome = freshDgHome();
		try {
			const run = await runDaemonCommand(dgHome, "completion", "zsh");
			expect(run.stdout).toBe(completionScript("zsh", "dg"));
			expect(run.exitCode).toBe(0);
		} finally {
			cleanupDgHome(dgHome);
		}
	});
});
