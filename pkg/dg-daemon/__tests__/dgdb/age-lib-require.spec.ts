import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SPEC = join(import.meta.dir, "age-interop.spec.ts");

describe("the DG_REQUIRE_AGE switch", () => {
	const run = (env: Record<string, string>) => {
		const empty = mkdtempSync(join(tmpdir(), "age-none-"));
		try {
			const result = Bun.spawnSync([process.execPath, "test", SPEC], {
				cwd: join(import.meta.dir, "..", ".."),
				env: { ...process.env, DG_AGE_DIR: empty, ...env },
				stdout: "pipe",
				stderr: "pipe",
			});
			return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	};

	it("fails with a line that holds 1.4.0 when age is required and missing", () => {
		const result = run({ DG_REQUIRE_AGE: "1" });
		expect(result.code).not.toBe(0);
		expect(result.output).toContain("1.4.0");
	});

	it("skips the real-age cases when age is missing and not required", () => {
		const result = run({ DG_REQUIRE_AGE: "" });
		expect(result.code).toBe(0);
		expect(result.output).toContain("skip");
	});
});
