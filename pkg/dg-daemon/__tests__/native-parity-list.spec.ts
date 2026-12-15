import { describe, expect, test } from "bun:test";
import {
	checkNativeParity,
	type ParityInput,
	type ParityProblem,
	realParityInput,
} from "./utils/native-parity-list";

const HARNESS_SPAWNERS = [
	"spawnServe",
	"bootServe",
	"bootWithServices",
	"runDaemonCommand",
	"runStatus",
] as const;

const callOf = (name: string): string => `${name}(dgHome, port);`;

const directDaemonSpawn = (): string =>
	`${["Bun", "spawn"].join(".")}([process.execPath, ENTRY, "serve"], {});`;

const NATIVE_SPEC = "pkg/dg-daemon/__tests__/server/listed-native.spec.ts";
const BUN_ONLY_SPEC = "pkg/dg-daemon/__tests__/server/listed-bun-only.spec.ts";
const PLAIN_SPEC = "pkg/dg-daemon/__tests__/server/plain.spec.ts";
const NEW_SPEC = "pkg/dg-daemon/__tests__/server/new-spawner.spec.ts";

function valid(): ParityInput {
	return {
		lists: {
			native: [NATIVE_SPEC],
			bunOnly: [
				{ path: BUN_ONLY_SPEC, kind: "bun-runtime", reason: "reads the Bun heap" },
			],
		},
		specs: [
			{ path: NATIVE_SPEC, source: callOf("spawnServe") },
			{ path: BUN_ONLY_SPEC, source: callOf("bootServe") },
			{ path: PLAIN_SPEC, source: "expect(1 + 1).toBe(2);" },
		],
		exists: () => true,
	};
}

function problems(change: (input: ParityInput) => void): ParityProblem[] {
	const input = valid();
	change(input);
	return checkNativeParity(input);
}

describe("checkNativeParity on synthetic lists", () => {
	test("accepts lists where every spawning spec is listed once", () => {
		expect(checkNativeParity(valid())).toEqual([]);
	});

	test.each(HARNESS_SPAWNERS)("flags a spec that calls %s and is in neither list", (name) => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: callOf(name) });
		});

		expect(found).toEqual([{ code: "unlisted-spawner", path: NEW_SPEC }]);
	});

	test("flags a spec that starts the daemon entry with a direct spawn and is in neither list", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: directDaemonSpawn() });
		});

		expect(found).toEqual([{ code: "unlisted-direct-spawn", path: NEW_SPEC }]);
	});

	test("accepts a direct daemon spawn that is listed", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: directDaemonSpawn() });
			input.lists.bunOnly.push({ path: NEW_SPEC, kind: "bun-runtime", reason: "injects seams" });
		});

		expect(found).toEqual([]);
	});

	test("ignores a spawn of a program that is not the daemon entry", () => {
		const found = problems((input) => {
			input.specs.push({
				path: NEW_SPEC,
				source: `${["Bun", "spawn"].join(".")}(["git", "status"], {});`,
			});
		});

		expect(found).toEqual([]);
	});

	test("flags a path that is in both lists", () => {
		const found = problems((input) => {
			input.lists.bunOnly.push({ path: NATIVE_SPEC, kind: "bun-runtime", reason: "both" });
		});

		expect(found).toEqual([{ code: "in-both-lists", path: NATIVE_SPEC }]);
	});

	test("flags a native path with no file", () => {
		const found = problems((input) => {
			input.exists = (path) => path !== NATIVE_SPEC;
		});

		expect(found).toContainEqual({ code: "missing-file", path: NATIVE_SPEC });
	});

	test("flags a bunOnly path with no file", () => {
		const found = problems((input) => {
			input.exists = (path) => path !== BUN_ONLY_SPEC;
		});

		expect(found).toContainEqual({ code: "missing-file", path: BUN_ONLY_SPEC });
	});

	test("flags an unknown kind", () => {
		const found = problems((input) => {
			input.lists.bunOnly[0] = { path: BUN_ONLY_SPEC, kind: "later", reason: "x" };
		});

		expect(found).toEqual([{ code: "unknown-kind", path: BUN_ONLY_SPEC }]);
	});

	test.each(["legacy-start", "bun-runtime"])("accepts the %s kind with no slice", (kind) => {
		const found = problems((input) => {
			input.lists.bunOnly[0] = { path: BUN_ONLY_SPEC, kind, reason: "x" };
		});

		expect(found).toEqual([]);
	});

	test.each([undefined, 4, 13, 22, 23])("flags a pending-slice entry with slice %p", (slice) => {
		const found = problems((input) => {
			input.lists.bunOnly[0] = { path: BUN_ONLY_SPEC, kind: "pending-slice", reason: "x", slice };
		});

		expect(found).toEqual([{ code: "pending-slice", path: BUN_ONLY_SPEC }]);
	});

	test("flags every pending-slice entry of a list", () => {
		const found = problems((input) => {
			input.lists.bunOnly.push(
				{ path: PLAIN_SPEC, kind: "pending-slice", reason: "y", slice: 5 },
				{ path: NEW_SPEC, kind: "pending-slice", reason: "z", slice: 6 },
			);
			input.specs.push({ path: NEW_SPEC, source: "expect(1).toBe(1);" });
		});

		expect(found.filter((problem) => problem.code === "pending-slice").map((problem) => problem.path).sort()).toEqual(
			[NEW_SPEC, PLAIN_SPEC].sort(),
		);
	});
});

describe("checkNativeParity native command specs", () => {
	const COMMAND_SPEC = "pkg/dg-daemon/__tests__/commands/listed-native-command.spec.ts";
	const bunEntrySpawn = (): string =>
		`${["Bun", "spawn"].join(".")}([process.execPath, ENTRY, "job", "list"], {});`;

	test("flags a native command spec that spawns the Bun entry for a CLI call", () => {
		const found = problems((input) => {
			input.lists.native.push(COMMAND_SPEC);
			input.specs.push({ path: COMMAND_SPEC, source: bunEntrySpawn() });
		});

		expect(found).toEqual([{ code: "native-bun-spawn", path: COMMAND_SPEC }]);
	});

	test("accepts a native command spec that calls runCli", () => {
		const found = problems((input) => {
			input.lists.native.push(COMMAND_SPEC);
			input.specs.push({ path: COMMAND_SPEC, source: callOf("runCli") });
		});

		expect(found).toEqual([]);
	});

	test("accepts a Bun-only command spec that spawns the Bun entry", () => {
		const found = problems((input) => {
			input.lists.bunOnly.push({ path: COMMAND_SPEC, kind: "bun-runtime", reason: "in process" });
			input.specs.push({ path: COMMAND_SPEC, source: bunEntrySpawn() });
		});

		expect(found).toEqual([]);
	});

	test("accepts a native spec outside the commands directory that spawns the Bun entry", () => {
		const found = problems((input) => {
			input.specs.push({ path: NATIVE_SPEC, source: bunEntrySpawn() });
		});

		expect(found).toEqual([]);
	});
});

const HELPER = "pkg/dg-daemon/__tests__/utils/boot-helper.ts";
const OTHER_HELPER = "pkg/dg-daemon/__tests__/utils/other-helper.ts";
const HARNESS = "pkg/dg-daemon/__tests__/utils/daemon-harness.ts";
const IMPORTS_HELPER = `import { boot } from "../utils/boot-helper";\nboot();`;

describe("checkNativeParity edge cases", () => {
	test.each(["startWithSession", "runCli", "runCliWithoutDgHome"])(
		"flags a spec that calls %s and is in neither list",
		(name) => {
			const found = problems((input) => {
				input.specs.push({ path: NEW_SPEC, source: callOf(name) });
			});

			expect(found).toEqual([{ code: "unlisted-spawner", path: NEW_SPEC }]);
		},
	);

	test("does not take a function declaration named like a harness spawner for a call", () => {
		const found = problems((input) => {
			input.specs.push({
				path: NEW_SPEC,
				source: "export async function spawnServe(dgHome: string) { return dgHome; }",
			});
		});

		expect(found).toEqual([]);
	});

	test("flags a spec that spawns the daemon entry synchronously and is in neither list", () => {
		const found = problems((input) => {
			input.specs.push({
				path: NEW_SPEC,
				source: `${["Bun", "spawnSync"].join(".")}([process.execPath, ENTRY, "status"], {});`,
			});
		});

		expect(found).toEqual([{ code: "unlisted-direct-spawn", path: NEW_SPEC }]);
	});

	test("flags a spec that starts a daemon only through an imported helper", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: IMPORTS_HELPER });
			input.helpers = [{ path: HELPER, source: callOf("bootServe") }];
		});

		expect(found).toEqual([{ code: "unlisted-spawner", path: NEW_SPEC }]);
	});

	test("follows a chain of imported helpers to a harness call", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: IMPORTS_HELPER });
			input.helpers = [
				{ path: HELPER, source: `import { x } from "./other-helper";` },
				{ path: OTHER_HELPER, source: callOf("spawnServe") },
			];
		});

		expect(found).toEqual([{ code: "unlisted-spawner", path: NEW_SPEC }]);
	});

	test("ends on helpers that import each other", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: IMPORTS_HELPER });
			input.helpers = [
				{ path: HELPER, source: `import { x } from "./other-helper";` },
				{ path: OTHER_HELPER, source: `import { x } from "./boot-helper";` },
			];
		});

		expect(found).toEqual([]);
	});

	test("does not count the harness file itself as a spawning helper", () => {
		const found = problems((input) => {
			input.specs.push({
				path: NEW_SPEC,
				source: `import { allocatePort } from "../utils/daemon-harness";\nallocatePort();`,
			});
			input.helpers = [{ path: HARNESS, source: callOf("spawnServe") }];
		});

		expect(found).toEqual([]);
	});

	test("ignores an imported helper that starts no daemon", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: IMPORTS_HELPER });
			input.helpers = [{ path: HELPER, source: "export const boot = () => 1;" }];
		});

		expect(found).toEqual([]);
	});

	test("accepts a spec that starts a daemon through a helper when it is listed", () => {
		const found = problems((input) => {
			input.specs.push({ path: NEW_SPEC, source: IMPORTS_HELPER });
			input.helpers = [{ path: HELPER, source: callOf("bootServe") }];
			input.lists.native.push(NEW_SPEC);
		});

		expect(found).toEqual([]);
	});

	test("resolves a helper imported as a directory index", () => {
		const found = problems((input) => {
			input.specs.push({
				path: NEW_SPEC,
				source: `import { boot } from "../utils/boot-dir";\nboot();`,
			});
			input.helpers = [
				{ path: "pkg/dg-daemon/__tests__/utils/boot-dir/index.ts", source: callOf("bootServe") },
			];
		});

		expect(found).toEqual([{ code: "unlisted-spawner", path: NEW_SPEC }]);
	});

	test("reports a missing file once for each listed path", () => {
		const found = problems((input) => {
			input.exists = () => false;
		});

		expect(found.map((problem) => problem.path).sort()).toEqual([BUN_ONLY_SPEC, NATIVE_SPEC].sort());
		expect(found.every((problem) => problem.code === "missing-file")).toBe(true);
	});

	test("reports an unknown kind without also reporting a bad slice", () => {
		const found = problems((input) => {
			input.lists.bunOnly[0] = { path: BUN_ONLY_SPEC, kind: "later", reason: "x", slice: 99 };
		});

		expect(found).toEqual([{ code: "unknown-kind", path: BUN_ONLY_SPEC }]);
	});

	test("reports a path listed twice in native once as in neither conflict", () => {
		const found = problems((input) => {
			input.lists.native.push(NATIVE_SPEC);
		});

		expect(found).toEqual([]);
	});

	test("reports a path in both lists once even when the bunOnly entry repeats", () => {
		const found = problems((input) => {
			input.lists.bunOnly.push(
				{ path: NATIVE_SPEC, kind: "bun-runtime", reason: "a" },
				{ path: NATIVE_SPEC, kind: "bun-runtime", reason: "b" },
			);
		});

		expect(found.filter((problem) => problem.code === "in-both-lists")).toEqual([
			{ code: "in-both-lists", path: NATIVE_SPEC },
		]);
	});
});

describe("checkNativeParity on the repository lists", () => {
	test("finds no problem in native-parity.json and the specs under pkg/dg-daemon/__tests__", () => {
		expect(checkNativeParity(realParityInput())).toEqual([]);
	});

	test("holds no pending-slice entry and only legacy-start or bun-runtime kinds in bunOnly", () => {
		const input = realParityInput();

		expect(input.lists.bunOnly.length).toBeGreaterThan(0);
		expect(input.lists.bunOnly.filter((entry) => entry.kind !== "legacy-start" && entry.kind !== "bun-runtime")).toEqual([]);
	});

	test("reads at least one native entry and at least one spec", () => {
		const input = realParityInput();

		expect(input.lists.native.length).toBeGreaterThan(0);
		expect(input.specs.length).toBeGreaterThan(0);
	});

	test("does not take this spec for a spawning spec", () => {
		const input = realParityInput();
		const self = input.specs.find((spec) =>
			spec.path.endsWith("native-parity-list.spec.ts"),
		);

		expect(self).toBeDefined();
		expect(
			checkNativeParity({ ...input, lists: { native: [], bunOnly: [] }, specs: [self!] }),
		).toEqual([]);
	});
});
