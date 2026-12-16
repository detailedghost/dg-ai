import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

type BunOnly = { path: string; kind: string; reason: string; slice?: number };
type Lists = { native: string[]; bunOnly: BunOnly[] };

const ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const lists = JSON.parse(readFileSync(join(import.meta.dir, "..", "native-parity.json"), "utf8")) as Lists;

const COMMANDS = "pkg/dg-daemon/__tests__/commands/";
const MUST_RUN_NATIVE = [
	`${COMMANDS}job-add-git.spec.ts`,
	`${COMMANDS}job-add-local.spec.ts`,
	`${COMMANDS}job-local-change.spec.ts`,
	`${COMMANDS}job-local-headless.spec.ts`,
	`${COMMANDS}job-update-git.spec.ts`,
	`${COMMANDS}job-credential-env.spec.ts`,
	`${COMMANDS}job-setup-refresh.spec.ts`,
	"pkg/dg-daemon/__tests__/jobs/job-add-plugin-manifest.spec.ts",
];
const NATIVE_OR_TERMINAL_ONLY = [
	`${COMMANDS}job-enable-wizard.spec.ts`,
	`${COMMANDS}job-setup.spec.ts`,
	`${COMMANDS}job-source.spec.ts`,
	`${COMMANDS}job-verbs.spec.ts`,
];

const entryOf = (path: string): BunOnly | undefined => lists.bunOnly.find((entry) => entry.path === path);

describe("native-parity.json after the job source verbs land", () => {
	it("leaves no pending-slice entry that names slice 21 or an earlier slice", () => {
		const stale = lists.bunOnly.filter(
			(entry) => entry.kind === "pending-slice" && (entry.slice ?? 0) <= 21,
		);

		expect(stale).toEqual([]);
	});

	it.each(MUST_RUN_NATIVE)("runs %s against the native binary", (path) => {
		expect(lists.native).toContain(path);
		expect(entryOf(path)).toBeUndefined();
	});

	it.each(NATIVE_OR_TERMINAL_ONLY)("runs %s natively or lists it as bun-runtime, never as pending", (path) => {
		const entry = entryOf(path);

		if (entry === undefined) {
			expect(lists.native).toContain(path);
		} else {
			expect(entry.kind).toBe("bun-runtime");
			expect(entry.reason).toContain("unit test");
		}
	});

	it("keeps no spec in both lists", () => {
		const both = lists.bunOnly.filter((entry) => lists.native.includes(entry.path));

		expect(both).toEqual([]);
	});

	it("points every listed path at a file that exists", () => {
		const paths = [...lists.native, ...lists.bunOnly.map((entry) => entry.path)];

		expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
	});
});
