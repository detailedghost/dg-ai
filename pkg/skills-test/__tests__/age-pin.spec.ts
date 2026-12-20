import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../common/__tests__/utils/temp-dirs";
import { AGE_PINS, AGE_VERSION, checkAge, installAge, run } from "../../../scripts/pin-age";
import { REPO_ROOT, readRepoFile } from "./test-support";

afterEach(removeTempDirs);

const ASSET = "age-fake.tar.gz";

function fakeRelease(): { bytes: Buffer; pin: string } {
	const root = makeTempDir("age-pin-src-");
	mkdirSync(join(root, "age"));
	for (const name of ["age", "age-keygen", "age-inspect"]) writeFileSync(join(root, "age", name), `#!/bin/sh\necho ${name}\n`, { mode: 0o755 });
	writeFileSync(join(root, "age", "LICENSE"), "license");
	const archive = join(root, ASSET);
	const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", root, "age"]);
	expect(tar.exitCode).toBe(0);
	const bytes = readFileSync(archive);
	return { bytes, pin: createHash("sha256").update(bytes).digest("hex") };
}

const deps = (bytes: Buffer, pin: string) => ({
	fetch: (async () => new Response(new Uint8Array(bytes))) as unknown as typeof fetch,
	pins: { "linux-x64": pin },
	assets: { "linux-x64": ASSET },
});

describe("pin-age", () => {
	test("pins one real 64-hex SHA-256 for linux-x64 and names the version", () => {
		expect(AGE_VERSION).toBe("1.4.0");
		expect(AGE_PINS["linux-x64"]).toMatch(/^[0-9a-f]{64}$/);
	});

	test("install places age and age-keygen as executables when the checksum matches", async () => {
		const { bytes, pin } = fakeRelease();
		const dir = join(makeTempDir("age-pin-out-"), "bin");
		const placed = await installAge("linux-x64", dir, deps(bytes, pin));
		expect(placed.map((p) => p.slice(dir.length + 1)).sort()).toEqual(["age", "age-keygen"]);
		expect(readdirSync(dir).sort()).toEqual(["age", "age-keygen"]);
		for (const file of placed) expect(statSync(file).mode & 0o111).not.toBe(0);
	});

	test("a changed byte makes install throw and place no file", async () => {
		const { bytes, pin } = fakeRelease();
		const tampered = Buffer.from(bytes);
		tampered[tampered.length - 1] ^= 1;
		const dir = join(makeTempDir("age-pin-out-"), "bin");
		await expect(installAge("linux-x64", dir, deps(tampered, pin))).rejects.toThrow(/pinned .*, downloaded /);
		expect(existsSync(dir)).toBe(false);
	});

	test("the command line exits 1 for a changed byte and 0 for a match", async () => {
		const { bytes, pin } = fakeRelease();
		const tampered = Buffer.from(bytes);
		tampered[tampered.length - 1] ^= 1;
		const out = makeTempDir("age-pin-out-");
		expect(await run(["--install", join(out, "bad"), "--platform", "linux-x64"], deps(tampered, pin))).toBe(1);
		expect(existsSync(join(out, "bad"))).toBe(false);
		expect(await run(["--install", join(out, "good"), "--platform", "linux-x64"], deps(bytes, pin))).toBe(0);
		expect(readdirSync(join(out, "good")).sort()).toEqual(["age", "age-keygen"]);
	});

	test("install refuses a platform with no pin", async () => {
		const { bytes, pin } = fakeRelease();
		await expect(installAge("plan9-mips", makeTempDir("age-pin-out-"), deps(bytes, pin))).rejects.toThrow(/no pinned age 1.4.0 for plan9-mips/);
	});

	test("check reports a differing pin and nothing for a matching one", async () => {
		const { bytes, pin } = fakeRelease();
		expect(await checkAge(deps(bytes, pin))).toEqual([]);
		expect(await checkAge(deps(bytes, "0".repeat(64)))).toEqual([expect.stringContaining("linux-x64: pinned 000")]);
		expect(await run(["--check"], deps(bytes, "0".repeat(64)))).toBe(1);
		expect(await run(["--check"], deps(bytes, pin))).toBe(0);
	});
});

describe("age-interop spec gate", () => {
	const spec = join(REPO_ROOT, "pkg", "dg-daemon", "__tests__", "dgdb", "age-interop.spec.ts");

	function runSpec(extra: Record<string, string>) {
		const empty = makeTempDir("age-pin-path-");
		const env: Record<string, string> = { PATH: empty, HOME: empty, DG_HOME: join(empty, "dg"), ...extra };
		const result = Bun.spawnSync([process.execPath, "test", spec], { cwd: REPO_ROOT, env });
		return { code: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
	}

	test("fails with a line that names age 1.4.0 when DG_REQUIRE_AGE=1 and age is missing", () => {
		const result = runSpec({ DG_REQUIRE_AGE: "1" });
		expect(result.code).not.toBe(0);
		expect(result.text).toContain("1.4.0");
	});

	test("skips when DG_REQUIRE_AGE is unset and age is missing", () => {
		const result = runSpec({});
		expect(result.code).toBe(0);
		expect(result.text).toMatch(/skip/);
	});
});

describe("workflows", () => {
	const install = "bun scripts/pin-age.ts --install";

	test.each(["native.yml", "dg-daemon-blt.yml"])("%s installs the pinned age and requires it", (file) => {
		const text = readRepoFile(".github", "workflows", file);
		expect(text).toContain(install);
		expect(text).toContain("DG_AGE_DIR");
		expect(text).toMatch(/DG_REQUIRE_AGE(: "1"|=1)/);
	});

	test("age-pin.yml runs --check on changes to the script and itself", () => {
		const text = readRepoFile(".github", "workflows", "age-pin.yml");
		expect(text).toContain("scripts/pin-age.ts");
		expect(text).toContain(".github/workflows/age-pin.yml");
		expect(text).toContain("bun scripts/pin-age.ts --check");
	});
});
