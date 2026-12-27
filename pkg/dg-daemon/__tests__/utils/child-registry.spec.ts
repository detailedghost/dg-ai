import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { REAP_HOOK_MS, reapChildren, trackChild } from "./child-registry";

const IGNORES_SIGTERM = `process.on("SIGTERM", () => {}); console.log("ready"); setTimeout(() => process.exit(0), 60000);`;

function running(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	if (process.platform !== "linux") return true;
	try {
		return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ENOENT";
	}
}

async function ready(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
	await (proc.stdout as ReadableStream<Uint8Array>).getReader().read();
}

describe("reapChildren", () => {
	it("ends a tracked child that ignores SIGTERM and counts it as leaked", async () => {
		const child = trackChild(Bun.spawn([process.execPath, "-e", IGNORES_SIGTERM], { stdout: "pipe" }));
		await ready(child);

		const leaked = await reapChildren({ settleMs: 50, graceMs: 200 });

		expect(leaked).toBeGreaterThanOrEqual(1);
		expect(child.signalCode).toBe("SIGKILL");
	});

	it("does not count a child that stops on its own during the settle wait", async () => {
		const child = trackChild(Bun.spawn([process.execPath, "-e", `setTimeout(() => process.exit(0), 100);`]));

		const leaked = await reapChildren({ settleMs: 3000, graceMs: 200 });

		expect(leaked).toBe(0);
		expect(child.exitCode).toBe(0);
	});

	it("ends a child that stops on SIGTERM without escalating to SIGKILL", async () => {
		const child = trackChild(Bun.spawn([process.execPath, "-e", `console.log("ready"); setTimeout(() => {}, 60000);`], { stdout: "pipe" }));
		await ready(child);

		await reapChildren({ settleMs: 50, graceMs: 2000 });

		expect(child.signalCode).toBe("SIGTERM");
	});

	it("kills the descendants of a child that it has to SIGKILL", async () => {
		const grandchild = `setTimeout(() => process.exit(0), 20000); process.on("SIGTERM", () => {});`;
		const parent = `
			process.on("SIGTERM", () => {});
			const child = Bun.spawn([process.execPath, "-e", ${JSON.stringify(grandchild)}], { detached: true, stdout: "ignore" });
			console.log(child.pid);
			setInterval(() => {}, 1000);`;
		const child = trackChild(Bun.spawn([process.execPath, "-e", parent], { stdout: "pipe" }));
		const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
		const pid = Number(new TextDecoder().decode((await reader.read()).value).trim());

		expect(Number.isInteger(pid) && pid > 1).toBe(true);
		try {
			await reapChildren({ settleMs: 50, graceMs: 200 });

			const deadline = Date.now() + 2000;
			let gone = !running(pid);
			while (!gone && Date.now() < deadline) {
				await Bun.sleep(20);
				gone = !running(pid);
			}
			expect(child.signalCode).toBe("SIGKILL");
			expect(gone).toBe(true);
		} finally {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
	});

	it("kills the descendant of a child that exits on SIGTERM", async () => {
		const parent = `
			const child = Bun.spawn([process.execPath, "-e", 'process.on("SIGTERM", () => {}); setTimeout(() => process.exit(0), 20000);'], { detached: true, stdout: "ignore" });
			console.log(child.pid);
			setInterval(() => {}, 1000);`;
		const child = trackChild(Bun.spawn([process.execPath, "-e", parent], { stdout: "pipe" }));
		const pid = Number(new TextDecoder().decode((await (child.stdout as ReadableStream<Uint8Array>).getReader().read()).value).trim());

		expect(Number.isInteger(pid) && pid > 1).toBe(true);
		try {
			await reapChildren({ settleMs: 50, graceMs: 2000 });

			const deadline = Date.now() + 2000;
			let gone = !running(pid);
			while (!gone && Date.now() < deadline) {
				await Bun.sleep(20);
				gone = !running(pid);
			}
			expect(child.signalCode).toBe("SIGTERM");
			expect(gone).toBe(true);
		} finally {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
	});

	it("finishes a default reap of a child that ignores SIGTERM inside its hook timeout", async () => {
		const child = trackChild(Bun.spawn([process.execPath, "-e", IGNORES_SIGTERM], { stdout: "pipe" }));
		await ready(child);
		const started = Date.now();

		const leaked = await reapChildren();

		expect(leaked).toBeGreaterThanOrEqual(1);
		expect(child.signalCode).toBe("SIGKILL");
		expect(Date.now() - started).toBeLessThan(REAP_HOOK_MS);
	}, REAP_HOOK_MS);
});
