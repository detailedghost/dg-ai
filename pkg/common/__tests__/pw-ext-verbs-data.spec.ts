import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPwExtModuleVerb, validatePwExtRequest } from "../src/pw-ext-format";
import * as input from "../src/pw-ext-verbs/input";
import * as navigation from "../src/pw-ext-verbs/navigation";
import * as page from "../src/pw-ext-verbs/page";
import * as pointer from "../src/pw-ext-verbs/pointer";
import * as storage from "../src/pw-ext-verbs/storage";

const COMMON = join(import.meta.dir, "..");
const DATA_FILE = join(COMMON, "data", "pw-ext-verbs.json");
const MODULE_NAMES = ["input", "navigation", "page", "pointer", "storage"] as const;
type ModuleName = (typeof MODULE_NAMES)[number];

const MODULES = { input, navigation, page, pointer, storage } as const;

const EXPORTS_BEFORE_THE_MOVE = {
	input: { VERBS: ["check", "uncheck", "type", "keydown", "keyup"] },
	navigation: { VERBS: ["go-back", "go-forward", "reload"] },
	page: { EVAL_MAX_BYTES: 16384, RESIZE_MAX: 10000, RESIZE_MIN: 200, VERBS: ["eval", "tab-select", "resize"] },
	pointer: {
		POINTER_BUTTONS: ["left", "middle", "right"],
		POINTER_MAX_COORD: 100000,
		VERBS: ["hover", "dblclick", "drag", "mousedown", "mouseup", "mousemove", "mousewheel"],
	},
	storage: {
		VERBS: [
			"localstorage-set",
			"localstorage-delete",
			"localstorage-clear",
			"sessionstorage-set",
			"sessionstorage-delete",
			"sessionstorage-clear",
		],
	},
} as const;

const FUNCTION_EXPORTS_BEFORE_THE_MOVE = {
	input: ["validate"],
	navigation: ["validate"],
	page: ["validate"],
	pointer: ["requireAt", "validate"],
	storage: ["storageActionOf", "storageAreaOf", "validate"],
} as const;

const ALLOWED_KEYS_BEFORE_THE_MOVE: Record<ModuleName, Record<string, string[]>> = {
	input: {
		check: ["tabId", "target"],
		uncheck: ["tabId", "target"],
		type: ["tabId", "text", "submit", "trusted"],
		keydown: ["tabId", "key"],
		keyup: ["tabId", "key"],
	},
	navigation: { "go-back": ["tabId"], "go-forward": ["tabId"], reload: ["tabId"] },
	page: { eval: ["expression", "tabId"], "tab-select": ["tabId"], resize: ["width", "height", "tabId"] },
	pointer: {
		hover: ["tabId", "target", "trusted", "at"],
		dblclick: ["tabId", "target", "trusted", "at"],
		drag: ["tabId", "target", "to"],
		mousemove: ["tabId", "x", "y"],
		mousedown: ["tabId", "button"],
		mouseup: ["tabId", "button"],
		mousewheel: ["tabId", "dx", "dy", "target", "trusted", "at"],
	},
	storage: {
		"localstorage-set": ["tabId", "key", "value"],
		"localstorage-delete": ["tabId", "key", "value"],
		"localstorage-clear": ["tabId", "key", "value"],
		"sessionstorage-set": ["tabId", "key", "value"],
		"sessionstorage-delete": ["tabId", "key", "value"],
		"sessionstorage-clear": ["tabId", "key", "value"],
	},
};

type VerbModuleData = {
	verbs: string[];
	allowedKeys: Record<string, string[]>;
	constants: Record<string, unknown>;
};

const readData = (): Record<string, VerbModuleData> => JSON.parse(readFileSync(DATA_FILE, "utf8"));
const withoutVerb = (keys: readonly string[]): string[] => keys.filter((key) => key !== "verb").sort();

describe("pw-ext verb module exports", () => {
	for (const name of MODULE_NAMES) {
		test(`${name} keeps the data exports and the function exports of before the move`, () => {
			const module = MODULES[name] as Record<string, unknown>;
			const data = Object.fromEntries(Object.entries(module).filter(([, value]) => typeof value !== "function"));
			const functions = Object.keys(module).filter((key) => typeof module[key] === "function");

			expect(data).toEqual(EXPORTS_BEFORE_THE_MOVE[name]);
			expect(functions.sort()).toEqual([...FUNCTION_EXPORTS_BEFORE_THE_MOVE[name]]);
		});
	}
});

describe("pw-ext-verbs.json", () => {
	test("the file exists", () => {
		expect(existsSync(DATA_FILE)).toBe(true);
	});

	test("it holds the five modules and nothing else", () => {
		expect(Object.keys(readData()).sort()).toEqual([...MODULE_NAMES].sort());
	});

	for (const name of MODULE_NAMES) {
		test(`${name} holds the verbs, the allowed keys and the constants and nothing else`, () => {
			const entry = readData()[name];
			expect(Object.keys(entry).sort()).toEqual(["allowedKeys", "constants", "verbs"]);
			expect(entry.verbs).toEqual([...MODULES[name].VERBS]);
			expect(Object.keys(entry.allowedKeys)).toEqual(entry.verbs);
			expect(Object.fromEntries(Object.entries(entry.allowedKeys).map(([verb, keys]) => [verb, withoutVerb(keys)]))).toEqual(
				Object.fromEntries(
					Object.entries(ALLOWED_KEYS_BEFORE_THE_MOVE[name]).map(([verb, keys]) => [verb, [...keys].sort()]),
				),
			);
		});
	}

	test("the constants are the named constants of the modules and no verb list", () => {
		const data = readData();
		const expected = (name: ModuleName) =>
			Object.fromEntries(Object.entries(EXPORTS_BEFORE_THE_MOVE[name]).filter(([key]) => key !== "VERBS"));
		for (const name of MODULE_NAMES) expect(data[name].constants).toEqual(expected(name));
		expect(Object.keys(data.page.constants).sort()).toEqual(["EVAL_MAX_BYTES", "RESIZE_MAX", "RESIZE_MIN"]);
		expect(Object.keys(data.pointer.constants).sort()).toEqual(["POINTER_BUTTONS", "POINTER_MAX_COORD"]);
	});

	test("every verb of the file is routed to a module validator", () => {
		for (const { verbs } of Object.values(readData())) {
			for (const verb of verbs) expect(isPwExtModuleVerb(verb), verb).toBe(true);
		}
	});

	test("every verb of the file has a check in TS that raises something other than an unsupported verb", () => {
		for (const { verbs } of Object.values(readData())) {
			for (const verb of verbs) {
				let message = "";
				try {
					validatePwExtRequest({ verb, unknownProbeField: 1 });
				} catch (error) {
					message = (error as Error).message;
				}
				expect(message, verb).not.toBe("");
				expect(message, verb).not.toMatch(/not a supported verb|not an? \w+ verb/);
			}
		}
	});

	test("the module sources read the file and no longer hold the verb lists", () => {
		for (const name of MODULE_NAMES) {
			const source = readFileSync(join(COMMON, "src", "pw-ext-verbs", `${name}.ts`), "utf8");
			expect(source, name).toContain("pw-ext-verbs.json");
			expect(source, name).not.toMatch(/VERBS\s*=\s*\[/);
		}
	});

	test("the file sits where the extension alias for pw-ext-verbs reaches it", () => {
		const config = readFileSync(join(COMMON, "..", "extension", "wxt.config.ts"), "utf8");
		expect(config).toContain(`"@dg/common/pw-ext-verbs": resolve(__dirname, "../common/src/pw-ext-verbs")`);
		expect(existsSync(join(COMMON, "src", "pw-ext-verbs", "..", "..", "data", "pw-ext-verbs.json"))).toBe(true);
	});
});

describe("modules built from a changed pw-ext-verbs.json", () => {
	const roots: string[] = [];
	afterAll(() => {
		for (const root of roots) rmSync(root, { recursive: true, force: true });
	});

	function runWithChangedData(change: (data: Record<string, VerbModuleData>) => void, script: string): unknown {
		const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "pw-ext-verbs-"));
		roots.push(root);
		const common = join(root, "pkg", "common");
		mkdirSync(join(common, "data"), { recursive: true });
		cpSync(join(COMMON, "src"), join(common, "src"), { recursive: true });
		const data = readData();
		change(data);
		writeFileSync(join(common, "data", "pw-ext-verbs.json"), JSON.stringify(data));
		const entry = join(root, "probe.ts");
		writeFileSync(entry, script);
		const run = Bun.spawnSync(["bun", entry], { cwd: root, stdout: "pipe", stderr: "pipe" });
		expect(run.stderr.toString()).toBe("");
		return JSON.parse(run.stdout.toString());
	}

	test("an added allowed key of a verb is accepted by the validator", () => {
		const outcome = runWithChangedData(
			(data) => data.navigation.allowedKeys.reload?.push("extra"),
			`import { validate } from "./pkg/common/src/pw-ext-verbs/navigation";
let outcome = "accepted";
try { validate({ verb: "reload", extra: 1 }); } catch (error) { outcome = (error as Error).message; }
console.log(JSON.stringify(outcome));`,
		);
		expect(outcome).toBe("accepted");
	});

	test("a changed constant changes the export and the validator", () => {
		const outcome = runWithChangedData(
			(data) => {
				data.page.constants.RESIZE_MAX = 300;
			},
			`import { RESIZE_MAX, validate } from "./pkg/common/src/pw-ext-verbs/page";
let message = "accepted";
try { validate({ verb: "resize", width: 400, height: 400 }); } catch (error) { message = (error as Error).message; }
console.log(JSON.stringify({ RESIZE_MAX, message }));`,
		);
		expect(outcome).toEqual({
			RESIZE_MAX: 300,
			message: "pw-ext page request.width must be a whole number between 200 and 300",
		});
	});

	test("a verb removed from the file is no longer a verb of the module", () => {
		const outcome = runWithChangedData(
			(data) => {
				data.navigation.verbs = ["go-back", "go-forward"];
				delete data.navigation.allowedKeys.reload;
			},
			`import { VERBS } from "./pkg/common/src/pw-ext-verbs/navigation";
console.log(JSON.stringify(VERBS));`,
		);
		expect(outcome).toEqual(["go-back", "go-forward"]);
	});
});
