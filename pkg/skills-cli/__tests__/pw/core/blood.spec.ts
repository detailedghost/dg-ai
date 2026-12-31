import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DgCliError } from "@dg/common";
import type { Page } from "playwright-core";
import {
	BloodInvalidError,
	BloodMissingError,
	bloodEnabled,
	bloodStartCheck,
	resolveBlood,
	versionOf,
} from "../../../src/pw/core/blood";

let root: string;
let env: Record<string, string>;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "blood-spec-"));
	mkdirSync(path.join(root, "config"));
	env = { DG_HOME: root };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const writeConfig = (text: string) => writeFileSync(path.join(root, "config", "config.toml"), text);

function program(name: string, body: string): string {
	const file = path.join(root, name);
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
	return file;
}

const caught = (fn: () => unknown): Error => {
	try {
		fn();
	} catch (error) {
		return error as Error;
	}
	throw new Error("expected a throw");
};

describe("bloodEnabled", () => {
	test("is true with no variable and no file", () => {
		expect(bloodEnabled(env)).toBe(true);
	});

	test("DG_PW_BLOOD=0 beats blood = true in the file", () => {
		writeConfig("[pw]\nblood = true\n");
		expect(bloodEnabled({ ...env, DG_PW_BLOOD: "0" })).toBe(false);
	});

	test("DG_PW_BLOOD=1 beats blood = false in the file", () => {
		writeConfig("[pw]\nblood = false\n");
		expect(bloodEnabled({ ...env, DG_PW_BLOOD: "1" })).toBe(true);
		expect(bloodEnabled(env)).toBe(false);
	});

	test("is false and silent for a config file that cannot be parsed when no variable is set", () => {
		writeConfig("[pw\nblood = ");
		expect(bloodEnabled(env)).toBe(false);
	});

	test("is false and silent for a config file that cannot be opened when no variable is set", () => {
		writeConfig("[pw]\nblood = true\n");
		const file = path.join(root, "config", "config.toml");
		chmodSync(file, 0o000);
		try {
			expect(bloodEnabled(env)).toBe(false);
		} finally {
			chmodSync(file, 0o600);
		}
	});

	test("throws the config error for a variable that is not a boolean word", () => {
		const error = caught(() => bloodEnabled({ ...env, DG_PW_BLOOD: "maybe" }));
		expect(error).toBeInstanceOf(DgCliError);
		expect(error.message).toBe("dg config: DG_PW_BLOOD must be true or false (or 1, 0, yes, no, on, off). Next: fix or unset DG_PW_BLOOD.");
	});
});

describe("versionOf", () => {
	test("gives the version of a program whose first line is blood-browser X.Y.Z", () => {
		expect(versionOf(program("ok", "echo 'blood-browser 0.1.1'"))).toBe("0.1.1");
	});

	test.each([
		["another name", "echo 'Chromium 151.0.0.0'"],
		["no version", "echo 'blood-browser'"],
		["two numbers", "echo 'blood-browser 0.1'"],
		["no output", "true"],
		["exit code 1", "echo 'blood-browser 0.1.1'; exit 1"],
	])("gives nothing for %s", (_name, body) => {
		expect(versionOf(program("bad", body))).toBeUndefined();
	});

	test("gives nothing for a program that runs longer than 2 seconds", () => {
		const started = Date.now();
		expect(versionOf(program("slow", "trap '' TERM; sleep 8; echo 'blood-browser 0.1.1'"))).toBeUndefined();
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	test("gives nothing for a path that does not exist", () => {
		expect(versionOf(path.join(root, "absent"))).toBeUndefined();
	});
});

describe("resolveBlood", () => {
	const fakes = (overrides: Partial<Parameters<typeof resolveBlood>[0]> = {}) => ({
		env: {},
		platform: "linux" as const,
		home: "/home/p",
		which: () => null,
		exists: () => false,
		versionOf: () => "0.1.1",
		...overrides,
	});

	test("returns the path and the version of the program", () => {
		const found = resolveBlood(fakes({ which: () => "/usr/bin/blood-browser" }));
		expect(found).toEqual({ path: "/usr/bin/blood-browser", version: "0.1.1" });
	});

	test("finds the real version of a real fake program", () => {
		const file = program("blood-browser", "echo 'blood-browser 0.1.1'");
		expect(resolveBlood({ env: { DG_BLOOD_BROWSER: file } })).toEqual({ path: file, version: "0.1.1" });
	});

	test("a relative DG_BLOOD_BROWSER names the file in the working folder for the check, the version and the launch", () => {
		const file = path.resolve("my-browser");
		const probed: string[] = [];
		const found = resolveBlood(fakes({ env: { DG_BLOOD_BROWSER: "my-browser" }, exists: (name) => name === file, versionOf: (name) => (probed.push(name), "0.1.1") }));
		expect([found.path, probed]).toEqual([file, [file]]);
	});

	test("uses only DG_BLOOD_BROWSER when it is set, and ignores a second program on PATH", () => {
		const found = resolveBlood(fakes({ env: { DG_BLOOD_BROWSER: "/opt/b" }, exists: (file) => file === "/opt/b", which: () => "/usr/bin/blood-browser" }));
		expect(found.path).toBe("/opt/b");
	});

	test("uses the file in the home folder when nothing is set and PATH has none", () => {
		const found = resolveBlood(fakes({ exists: (file) => file === "/home/p/.local/bin/blood-browser" }));
		expect(found.path).toBe("/home/p/.local/bin/blood-browser");
	});

	test("lists the four lines of the search when there is no program", () => {
		const error = caught(() => resolveBlood(fakes()));
		expect(error).toBeInstanceOf(BloodMissingError);
		expect(error).not.toBeInstanceOf(BloodInvalidError);
		expect(error.message.split("\n")).toEqual([
			"Blood Browser not found. Tried:",
			"  DG_BLOOD_BROWSER (unset)",
			"  blood-browser on PATH",
			"  /home/p/.local/bin/blood-browser",
			"dg does not download Blood Browser. Next: ask the person to install it from https://bloodbrowser.context.dev/ , or set DG_BLOOD_BROWSER to the path of the blood-browser program.",
		]);
		expect((error as BloodMissingError).exitCode).toBe(3);
	});

	test("names the path when DG_BLOOD_BROWSER points at no file", () => {
		const error = caught(() => resolveBlood(fakes({ env: { DG_BLOOD_BROWSER: "/nope" } })));
		expect(error).toBeInstanceOf(BloodInvalidError);
		expect(error.message).toBe("DG_BLOOD_BROWSER is set to /nope, but no file is there. Next: correct the path or unset DG_BLOOD_BROWSER.");
	});

	test("names the wrong program and does not fall through to another one", () => {
		const error = caught(() =>
			resolveBlood(fakes({ which: () => "/usr/bin/blood-browser", exists: () => true, versionOf: () => undefined })),
		);
		expect(error).toBeInstanceOf(BloodInvalidError);
		expect(error.message).toBe(
			"/usr/bin/blood-browser is not Blood Browser: the first line of its --version output is not 'blood-browser <version>'. Next: set DG_BLOOD_BROWSER to the blood-browser program, or remove the other program from PATH.",
		);
		expect((error as BloodMissingError).exitCode).toBe(3);
	});

	test("has no Windows build and looks nothing up first", () => {
		const looked: string[] = [];
		const error = caught(() =>
			resolveBlood(
				fakes({
					platform: "win32",
					which: (name) => (looked.push(name), null),
					exists: (file) => (looked.push(file), false),
				}),
			),
		);
		expect(error).toBeInstanceOf(BloodMissingError);
		expect(error.message).toBe("Blood Browser has no Windows build. Next: use --browser=chrome, chromium or msedge, or run dg in WSL.");
		expect(looked).toEqual([]);
	});
});

describe("bloodStartCheck", () => {
	const page = (outcomes: Array<"pass" | Error>) => {
		const calls: string[] = [];
		const fake = {
			ariaSnapshot: async () => {
				calls.push("ariaSnapshot");
				const outcome = outcomes.shift();
				if (outcome instanceof Error) throw outcome;
				return "- page";
			},
			goto: async (url: string) => {
				calls.push(`goto ${url}`);
				return null;
			},
		};
		return { page: fake as unknown as Page, calls };
	};

	test("makes no goto call when the first snapshot passes", async () => {
		const { page: fake, calls } = page(["pass"]);
		await bloodStartCheck(fake);
		expect(calls).toEqual(["ariaSnapshot"]);
	});

	test("loads about:blank one time and passes when the second snapshot passes", async () => {
		const { page: fake, calls } = page([new RangeError("Page memory limit exceeded"), "pass"]);
		await bloodStartCheck(fake);
		expect(calls).toEqual(["ariaSnapshot", "goto about:blank", "ariaSnapshot"]);
	});

	test("rejects with the first line of the error when both snapshots throw", async () => {
		const { page: fake } = page([new RangeError("Page memory limit exceeded"), new RangeError("Page memory limit exceeded")]);
		await expect(bloodStartCheck(fake)).rejects.toThrow("Blood Browser start check failed: RangeError: Page memory limit exceeded");
	});

	test("rejects with the start check prefix when the about:blank load throws", async () => {
		const { page: fake } = page([new RangeError("Page memory limit exceeded")]);
		(fake as unknown as { goto: () => Promise<never> }).goto = async () => {
			throw new Error("page.goto: Target crashed");
		};
		await expect(bloodStartCheck(fake)).rejects.toThrow("Blood Browser start check failed: Error: page.goto: Target crashed");
	});
});
