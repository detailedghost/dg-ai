import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, readRepoFile, removeTempDirs, REPO_ROOT } from "./test-support";
import { parseWorkflow } from "./workflow-support";

afterEach(removeTempDirs);

const FIXTURE_SCRIPT = /^daemon-.+-fixtures\.ts$/;

function unregistered(scriptsDir: string, registryText: string): string[] {
	return readdirSync(scriptsDir)
		.filter((name) => FIXTURE_SCRIPT.test(name))
		.filter((name) => !registryText.includes(`./${name.replace(/\.ts$/, "")}"`))
		.sort();
}

function missing(paths: string[], required: readonly string[]): string[] {
	return required.filter((path) => !paths.includes(path));
}

const REGISTRY = readRepoFile("scripts", "daemon-fixtures.ts");

describe("the scripts/daemon-fixtures.ts registry", () => {
	test("holds every scripts/daemon-*-fixtures.ts file", () => {
		expect(unregistered(join(REPO_ROOT, "scripts"), REGISTRY)).toEqual([]);
	});

	test("fails for a scripts/daemon-*-fixtures.ts file with no registry entry", () => {
		const dir = makeTempDir("daemon-registry-");
		mkdirSync(dir, { recursive: true });
		for (const name of readdirSync(join(REPO_ROOT, "scripts")).filter((n) => FIXTURE_SCRIPT.test(n))) writeFileSync(join(dir, name), "");
		writeFileSync(join(dir, "daemon-orphan-fixtures.ts"), "");
		expect(unregistered(dir, REGISTRY)).toEqual(["daemon-orphan-fixtures.ts"]);
	});

	test("native.yml runs the registry and the schema snapshot with --check", () => {
		const runs = (parseWorkflow("native.yml").jobs.native?.steps ?? []).map((s) => s.run ?? "");
		expect(runs).toContain("bun scripts/daemon-fixtures.ts --check");
		expect(runs).toContain("bun scripts/daemon-schema-snapshot.ts --check");
		expect(runs.some((run) => run.includes("dotnet test --solution Dg.slnx"))).toBe(true);
	});
});

describe("the native.yml pull_request paths filter", () => {
	const DAEMON_PATHS = [
		"native/**",
		"scripts/daemon-*.ts",
		"scripts/native-daemon-*.ts",
		"scripts/ram-budget.ts",
		"scripts/ram-budget/**",
		"pkg/common/fixtures/daemon/**",
		"pkg/dg-daemon/**",
		".github/workflows/native.yml",
	] as const;
	const paths = (parseWorkflow("native.yml").on.pull_request as { paths: string[] }).paths;

	test("lists every daemon path", () => {
		expect(missing(paths, DAEMON_PATHS)).toEqual([]);
	});

	test.each(DAEMON_PATHS)("fails when %s is removed", (path) => {
		expect(missing(
			paths.filter((p) => p !== path),
			DAEMON_PATHS,
		)).toEqual([path]);
	});

	test("matches the smoke script and a new fixture script through the globs", () => {
		const matches = (file: string) => paths.some((p) => new Bun.Glob(p).match(file));
		expect(matches("scripts/native-daemon-smoke.ts")).toBe(true);
		expect(matches("scripts/daemon-newarea-fixtures.ts")).toBe(true);
		expect(matches("native/budgets/native-daemon-ram-linux-x64.json")).toBe(true);
	});
});
