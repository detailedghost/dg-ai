import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
