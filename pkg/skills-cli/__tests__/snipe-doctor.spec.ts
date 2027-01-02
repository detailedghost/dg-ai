import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { noticeTool } from "@dg/common/node";
import { noticeToolCheck } from "../src/doctor/checks";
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
	const WHY = "no desktop notice tool is available";

	function emptyPath(): DoctorContext {
		const empty = join(home.root, "empty-bin");
		mkdirSync(empty);
		return { home: home.root, env: { PATH: empty }, paths: home.paths, memo: (_key: string, make: () => unknown) => make() } as unknown as DoctorContext;
	}

	test("is one of the snipe checks", () => {
		expect(snipeChecks.map((check) => check.id)).toContain("tool-notice");
	});

	test("gives a warning, not a failure, on a machine with no notice tool", async () => {
		const result = await noticeToolCheck(WHY, () => null).run(emptyPath());

		expect(result).toMatchObject({ status: "warn" });
		expect(JSON.stringify(result)).toContain(WHY);
	});

	test.skipIf(noticeTool() === undefined)("accepts the fixed path that a notice uses when the tool is not in PATH", async () => {
		const result = await noticeToolCheck(WHY, () => "/fixed/tool").run(emptyPath());

		expect(result).toMatchObject({ status: "ok" });
		expect(JSON.stringify(result)).toContain("/fixed/tool");
	});
});
