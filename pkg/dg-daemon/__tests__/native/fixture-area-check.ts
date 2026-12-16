import { join } from "node:path";
import { expect } from "bun:test";

const SCRIPT = join(import.meta.dir, "..", "..", "..", "..", "scripts", "daemon-fixtures.ts");

export type FixtureCheck = { code: number; stderr: string; stdout: string };

export async function checkFixtureArea(area: string, dir?: string): Promise<FixtureCheck> {
	const args = [process.execPath, SCRIPT, "--check", "--area", area, ...(dir === undefined ? [] : ["--dir", dir])];
	const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { code, stderr, stdout };
}

export function expectAreaUpToDate(result: FixtureCheck): void {
	expect({ code: result.code, stderr: result.code === 0 ? "" : result.stderr.slice(-2000) }).toEqual({ code: 0, stderr: "" });
	expect(result.stdout).toContain("daemon fixtures up to date");
}
