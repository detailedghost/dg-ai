import { afterEach, describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subprocessEnv } from "./daemon-harness";

const saved = process.env.DG_DB_MIGRATE;

afterEach(() => {
	if (saved === undefined) delete process.env.DG_DB_MIGRATE;
	else process.env.DG_DB_MIGRATE = saved;
});

describe("subprocessEnv", () => {
	const home = join(tmpdir(), "dg-daemon-harness-env-spec");

	it("pins the gate off and the home to the given folder when the outer env has no gate", () => {
		delete process.env.DG_DB_MIGRATE;
		const env = subprocessEnv(home, 4000);
		expect(env.DG_DB_MIGRATE).toBe("0");
		expect(env.DG_HOME).toBe(home);
	});

	it("pins the gate off over any outer value except 1", () => {
		process.env.DG_DB_MIGRATE = "true";
		expect(subprocessEnv(home, 4000).DG_DB_MIGRATE).toBe("0");
	});

	it("keeps the gate on only when the run asks for the move with DG_DB_MIGRATE=1", () => {
		process.env.DG_DB_MIGRATE = "1";
		expect(subprocessEnv(home, 4000).DG_DB_MIGRATE).toBe("1");
	});

	it("lets a spec override the pin through extraEnv", () => {
		delete process.env.DG_DB_MIGRATE;
		expect(subprocessEnv(home, 4000, { DG_DB_MIGRATE: "1" }).DG_DB_MIGRATE).toBe("1");
	});
});
