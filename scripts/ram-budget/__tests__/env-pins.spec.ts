import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fencedEnv } from "../../native-ram-budget";
import { smokeEnv } from "../../native-daemon-smoke";

const roots: string[] = [];
const root = (): string => {
	const made = mkdtempSync(join(tmpdir(), "env-pins-"));
	roots.push(made);
	return made;
};
const saved = process.env.DG_DB_MIGRATE;

afterEach(() => {
	for (const made of roots.splice(0)) rmSync(made, { recursive: true, force: true });
	if (saved === undefined) delete process.env.DG_DB_MIGRATE;
	else process.env.DG_DB_MIGRATE = saved;
});

describe("daemon harness environments pin the gate", () => {
	test("native-ram-budget fencedEnv pins the gate off and keeps DG_HOME inside its root", () => {
		const base = root();
		const env = fencedEnv(base);
		expect(env.DG_DB_MIGRATE).toBe("0");
		expect(env.DG_HOME).toBe(join(base, "dg"));
	});

	test("smokeEnv pins the gate off for a pass with no live home, whatever the outer env says", () => {
		process.env.DG_DB_MIGRATE = "1";
		const base = root();
		const env = smokeEnv(base, 4000);
		expect(env.DG_DB_MIGRATE).toBe("0");
		expect(env.DG_HOME).toBe(join(base, "dg"));
	});

	test("smokeEnv turns the gate on for the live passes", () => {
		delete process.env.DG_DB_MIGRATE;
		const env = smokeEnv(root(), 4000, { identity: "/nowhere", pass: { number: 1, runtime: "native" } } as never);
		expect(env.DG_DB_MIGRATE).toBe("1");
	});
});
