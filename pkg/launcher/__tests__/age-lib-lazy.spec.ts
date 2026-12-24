import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(60_000);

const ENTRY = join(import.meta.dir, "..", "src", "dg.ts");
const PRELOAD = join(import.meta.dir, "load-log-preload.ts");

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function loadedBy(args: string[]): string[] {
	const home = mkdtempSync(join(tmpdir(), "dg-age-lazy-"));
	dirs.push(home);
	const log = join(home, "loaded.log");
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(home, "config"),
		XDG_DATA_HOME: join(home, "data"),
		XDG_STATE_HOME: join(home, "state"),
		DG_HOME: join(home, "dg"),
		DG_PATH_FENCE: home,
		DG_KEY_SOURCE: "file",
		DG_JIT: "1",
		DG_LOAD_LOG: log,
	};
	const run = Bun.spawnSync([process.execPath, "--preload", PRELOAD, ENTRY, ...args], { env, stdout: "ignore", stderr: "ignore" });
	expect(run.exitCode).toBe(0);
	return readFileSync(log, "utf8").split("\n").filter(Boolean).map((path) => path.replaceAll("\\", "/"));
}

describe("the age library loads on demand", () => {
	test.each([[["--version"]], [["--help"]]])("dg %p does not load age-lib or age-encryption", (args) => {
		const loaded = loadedBy(args);
		expect(loaded.length).toBeGreaterThan(0);
		expect(loaded.filter((path) => /\/dgdb\/age-lib\.ts$|\/node_modules\/age-encryption\//.test(path))).toEqual([]);
	});
});
