import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";

export const PARITY_KINDS = ["pending-slice", "legacy-start", "bun-runtime"] as const;

export type BunOnlyEntry = { path: string; kind: string; reason: string; slice?: number };
export type ParityLists = { native: string[]; bunOnly: BunOnlyEntry[] };
export type SourceFile = { path: string; source: string };
export type ParityInput = {
	lists: ParityLists;
	specs: SourceFile[];
	helpers?: SourceFile[];
	exists(path: string): boolean;
};
export type ParityProblem = {
	code: "unlisted-spawner" | "unlisted-direct-spawn" | "in-both-lists" | "missing-file" | "unknown-kind" | "bad-slice" | "native-bun-spawn";
	path: string;
};

const FIRST_PENDING_SLICE = 4;
const LAST_PENDING_SLICE = 22;
const HARNESS_CALL =
	/(?<!function\s+)\b(?:spawnServe|bootServe|bootWithServices|runDaemonCommand|runStatus|startWithSession|runCli|runCliWithoutDgHome)\s*\(/;
const DIRECT_SPAWN = /\bBun\.spawn(?:Sync)?\(\s*\[[^\]]*\bENTRY\b/;
const IMPORT = /\bfrom\s+"(\.{1,2}\/[^"]+)"/g;
const COMMANDS_DIR = "/__tests__/commands/";
const BUN_ENTRY_SPAWN = /process\.execPath,\s*ENTRY\b/;
const HARNESS_FILE = "daemon-harness.ts";
const SELF_FILE = "native-parity-list.ts";

const callsHarness = (source: string): boolean => HARNESS_CALL.test(source);
const spawnsDirectly = (source: string): boolean => DIRECT_SPAWN.test(source);

function importsOf(file: SourceFile, byPath: Map<string, SourceFile>): SourceFile[] {
	const found: SourceFile[] = [];
	for (const match of file.source.matchAll(IMPORT)) {
		const base = posix.join(posix.dirname(file.path), match[1] as string);
		const target = byPath.get(`${base}.ts`) ?? byPath.get(posix.join(base, "index.ts"));
		if (target) found.push(target);
	}
	return found;
}

function startsThroughHelper(spec: SourceFile, helpers: SourceFile[]): boolean {
	const usable = helpers.filter(
		(helper) => !helper.path.endsWith(`/${HARNESS_FILE}`) && !helper.path.endsWith(`/${SELF_FILE}`),
	);
	const byPath = new Map(usable.map((helper) => [helper.path, helper]));
	const seen = new Set<string>();
	const walk = (file: SourceFile): boolean => {
		for (const next of importsOf(file, byPath)) {
			if (seen.has(next.path)) continue;
			seen.add(next.path);
			if (callsHarness(next.source) || spawnsDirectly(next.source) || walk(next)) return true;
		}
		return false;
	};
	return walk(spec);
}

const validSlice = (slice: number | undefined): boolean =>
	slice !== undefined && Number.isInteger(slice) && slice >= FIRST_PENDING_SLICE && slice <= LAST_PENDING_SLICE;

export function checkNativeParity(input: ParityInput): ParityProblem[] {
	const problems: ParityProblem[] = [];
	const { native, bunOnly } = input.lists;
	const bunPaths = new Set(bunOnly.map((entry) => entry.path));
	const listed = new Set([...native, ...bunPaths]);

	for (const path of listed) {
		if (!input.exists(path)) problems.push({ code: "missing-file", path });
	}
	for (const path of new Set(native)) {
		if (bunPaths.has(path)) problems.push({ code: "in-both-lists", path });
	}
	for (const entry of bunOnly) {
		if (!(PARITY_KINDS as readonly string[]).includes(entry.kind)) {
			problems.push({ code: "unknown-kind", path: entry.path });
		} else if (entry.kind === "pending-slice" && !validSlice(entry.slice)) {
			problems.push({ code: "bad-slice", path: entry.path });
		}
	}
	const nativePaths = new Set(native);
	for (const spec of input.specs) {
		if (nativePaths.has(spec.path) && spec.path.includes(COMMANDS_DIR) && BUN_ENTRY_SPAWN.test(spec.source)) {
			problems.push({ code: "native-bun-spawn", path: spec.path });
		}
		if (listed.has(spec.path)) continue;
		if (callsHarness(spec.source) || startsThroughHelper(spec, input.helpers ?? [])) {
			problems.push({ code: "unlisted-spawner", path: spec.path });
		} else if (spawnsDirectly(spec.source)) {
			problems.push({ code: "unlisted-direct-spawn", path: spec.path });
		}
	}
	return problems;
}

const TESTS_DIR = resolve(import.meta.dir, "..");
const REPO_ROOT = resolve(TESTS_DIR, "..", "..", "..");
export const PARITY_LISTS_PATH = join(TESTS_DIR, "native-parity.json");

function sourcesUnder(dir: string): SourceFile[] {
	const found: SourceFile[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules") found.push(...sourcesUnder(full));
		} else if (entry.name.endsWith(".ts")) {
			found.push({ path: relative(REPO_ROOT, full).split(sep).join("/"), source: readFileSync(full, "utf8") });
		}
	}
	return found;
}

export function readParityLists(): ParityLists {
	return JSON.parse(readFileSync(PARITY_LISTS_PATH, "utf8")) as ParityLists;
}

export function realParityInput(): ParityInput {
	const files = sourcesUnder(TESTS_DIR);
	return {
		lists: readParityLists(),
		specs: files.filter((file) => file.path.endsWith(".spec.ts")),
		helpers: files.filter((file) => !file.path.endsWith(".spec.ts")),
		exists: (path) => existsSync(join(REPO_ROOT, path)),
	};
}
