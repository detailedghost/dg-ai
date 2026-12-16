import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";

const OVERWATCH = join(DAEMON_FIXTURE_DIR, "overwatch");
const DISPATCH = join(DAEMON_FIXTURE_DIR, "dispatch");

const REQUIRED_OVERWATCH = [
	"set-broadcasts-state-to-extension",
	"set-then-result-carries-fresh-board",
	"remove-lane",
	"merged-today",
	"launch-times",
	"snapshot-empty-board",
	"open-ok",
	"open-no-extension",
	"open-no-answer-times-out",
	"open-result-from-page-refused",
	"lane-cap-100",
	"http-board-get",
	"http-action-success",
	"http-action-unknown-lane",
	"http-foreign-host",
	"http-foreign-origin",
];

const jsonFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "manifest.json") : []);

describe("the overwatch fixture area", () => {
	it("holds transcript files whose scenarios cover every required name once", () => {
		const names = jsonFiles(OVERWATCH).flatMap((file) =>
			(JSON.parse(readFileSync(join(OVERWATCH, file), "utf8")) as { scenarios: { name: string }[] }).scenarios.map((scenario) => scenario.name),
		);

		expect(names.length).toBeGreaterThan(0);
		expect(new Set(names).size).toBe(names.length);
		for (const required of REQUIRED_OVERWATCH) expect(names).toContain(required);
	});
});

describe("the dispatch fixture area", () => {
	type Case = {
		name: string;
		child: "printenv" | "argv-probe";
		hostEnv: Record<string, string>;
		manifest: unknown[];
		label: string;
		params: Record<string, unknown>;
		expect: { argv: string[]; env: Record<string, string | null>; result: { ok: boolean; output?: string; error?: string } };
	};
	const cases = (): Case[] =>
		jsonFiles(DISPATCH).flatMap((file) => (JSON.parse(readFileSync(join(DISPATCH, file), "utf8")) as { cases?: Case[] }).cases ?? []);

	it("records at least one case with the child argv, the child environment and the command result", () => {
		expect(cases().length).toBeGreaterThan(0);
		for (const item of cases()) {
			expect(["printenv", "argv-probe"]).toContain(item.child);
			expect(Array.isArray(item.expect.argv)).toBe(true);
			expect(typeof item.expect.env).toBe("object");
			expect(typeof item.expect.result.ok).toBe("boolean");
		}
	});

	it("has one case where a host variable is unset so the child environment has no such key", () => {
		const absent = cases().filter((item) => Object.values(item.expect.env).some((value) => value === null));

		expect(absent.length).toBeGreaterThan(0);
	});

	it("reads the environment only from printenv cases, because a shell probe adds PWD, SHLVL and _", () => {
		for (const item of cases()) {
			if (item.child === "argv-probe") expect(item.expect.env).toEqual({});
			else expect(item.manifest[0]).toMatchObject({ argv: ["printenv"] });
		}
	});
});
