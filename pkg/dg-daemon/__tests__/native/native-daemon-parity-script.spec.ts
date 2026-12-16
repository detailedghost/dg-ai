import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "native-daemon-parity.ts");

let work: string;

beforeEach(() => {
	work = mkdtempSync(join(tmpdir(), "dg-parity-script-"));
});

afterEach(() => {
	rmSync(work, { recursive: true, force: true });
});

async function layOut(extra: string[]): Promise<{ code: number; layout: string; stdout: string; stderr: string }> {
	const fakeDg = join(work, "published-dg");
	writeFileSync(fakeDg, "#!/bin/sh\nexit 0\n");
	chmodSync(fakeDg, 0o755);
	const layout = join(work, "layout");
	const child = Bun.spawn([process.execPath, SCRIPT, "--dg", fakeDg, "--layout", layout, "--layout-only", ...extra], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { code, layout, stdout, stderr };
}

async function callShim(shim: string, args: string[]): Promise<void> {
	const child = Bun.spawn([shim, ...args], { stdout: "ignore", stderr: "ignore", env: { ...process.env, PATH: process.env.PATH ?? "" } });
	await child.exited;
}

describe("native-daemon-parity.ts --shim-log", () => {
	it("makes the dg-core shim append the first two words of each call to the named file", async () => {
		const log = join(work, "calls.log");

		const { code, layout } = await layOut(["--shim-log", log]);
		await callShim(join(layout, "dg-core"), ["probe-one", "alpha", "extra"]);
		await callShim(join(layout, "dg-core"), ["probe-two", "beta"]);

		expect(code).toBe(0);
		expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["probe-one alpha", "probe-two beta"]);
	});

	it("keeps the call log in the layout when the option is not given", async () => {
		const { code, layout } = await layOut([]);
		await callShim(join(layout, "dg-core"), ["probe-one", "alpha"]);

		expect(code).toBe(0);
		expect(readFileSync(join(layout, "dg-core-calls.log"), "utf8").trim()).toBe("probe-one alpha");
		expect(existsSync(join(work, "calls.log"))).toBe(false);
	});
});
