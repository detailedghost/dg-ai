import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DOCTOR_REGISTRY } from "../src/doctor/registry";
import type { DoctorContext } from "../src/doctor/types";
import { snipeChecks } from "../src/snipe/doctor";
import { type TempHome, tempHome } from "./snipe-fixtures";

let home: TempHome;

beforeEach(() => {
	home = tempHome();
});

afterEach(() => home.cleanup());

describe("dg doctor snipe", () => {
	test("is registered with the extension checks and an allow-rule check", () => {
		expect(DOCTOR_REGISTRY.snipe).toBe(snipeChecks);
		expect(snipeChecks.map((check) => check.id)).toContain("allow-rule");
		expect(snipeChecks.length).toBeGreaterThan(1);
	});

	test("proposes the allow rule Bash(dg snipe:*) when none is set", async () => {
		const allowRule = snipeChecks.find((check) => check.id === "allow-rule");
		const context = { home: home.root, env: home.env, paths: home.paths } as DoctorContext;

		const result = await allowRule?.run(context);

		expect(result).toMatchObject({ status: "warn", fix: "Bash(dg snipe:*)" });
	});
});

describe("dg doctor snipe notice tool", () => {
	test("lists tool-notice as a warning, not a failure, on a machine with no notice tool", async () => {
		const check = snipeChecks.find((item) => item.id === "tool-notice");
		const empty = join(home.root, "empty-bin");
		mkdirSync(empty);
		const context = { home: home.root, env: { PATH: empty }, paths: home.paths, memo: (_key: string, make: () => unknown) => make() } as unknown as DoctorContext;

		const result = await check?.run(context);

		expect(check).toBeDefined();
		expect(result).toMatchObject({ status: "warn" });
		expect(JSON.stringify(result)).toContain("no desktop notice tool is available, so a run sends only the phone alert");
	});
});
