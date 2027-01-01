import { describe, expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

const MODULE = fileURLToPath(new URL("../src/node/process.ts", import.meta.url));

describe("writeStdout with a closed reader", () => {
	it("rejects the write and prints no uncaught error", async () => {
		const script = `
			import { writeStdout } from ${JSON.stringify(MODULE)};
			await Bun.sleep(300);
			try { await writeStdout("x".repeat(100000) + "\\n"); console.error("resolved"); }
			catch (e) { console.error("caught " + e.code); }
			await Bun.sleep(300);
		`;
		const child = Bun.spawn(["sh", "-c", `"$0" -e "$1" | true`, process.execPath, script], { stdout: "ignore", stderr: "pipe" });

		const stderr = await new Response(child.stderr).text();
		await child.exited;

		expect(stderr).toBe("caught EPIPE\n");
	});

	it("adds no listener per write", async () => {
		const script = `
			import { writeStdout } from ${JSON.stringify(MODULE)};
			for (let n = 0; n < 500; n++) await writeStdout("x\\n");
			console.error("listeners " + process.stdout.listenerCount("error"));
		`;
		const child = Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "pipe" });

		const stderr = await new Response(child.stderr).text();
		await child.exited;

		expect(stderr).toBe("listeners 1\n");
	});
});
