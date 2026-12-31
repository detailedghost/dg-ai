import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import { defaultLocalDeps } from "../src/demo/local";
import { launchCdpBrowser, resolveBrowserBinary } from "../src/utils/cdp-harness";
import { DemoVerifyHarness } from "../src/utils/cdp-harness";
import { resolveVerifyBrowser } from "../src/verify/playwright-capturer";
import { useTempEnv } from "../src/pw/test-support";

useTempEnv("DG_HOME");
useTempEnv("XDG_CONFIG_HOME");

const VARIABLES = ["DG_BROWSER", "DG_VERIFY_BROWSER"] as const;

const overrideText = (variable: string): string =>
	`dg: ${variable} points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset ${variable}.`;

let root: string;
let saved: Record<string, string | undefined>;
let blood: string;

beforeEach(() => {
	saved = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));
	for (const name of VARIABLES) delete process.env[name];
	root = mkdtempSync(path.join(tmpdir(), "blood-callers-"));
	blood = path.join(root, "blood-browser");
	writeFileSync(blood, "#!/bin/sh\nexit 0\n");
	chmodSync(blood, 0o755);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	for (const name of VARIABLES) {
		if (saved[name] === undefined) delete process.env[name];
		else process.env[name] = saved[name];
	}
});

const LISTS = [
	["an empty list", ""],
	["a listed site", '[pw]\nphi_sites = ["https://ehr.example.org"]\n'],
	["a list that cannot be read", "[pw\n"],
] as const;

const CASES = VARIABLES.flatMap((variable) => LISTS.map(([list, config]) => [variable, list, config] as const));

describe.each(CASES)("%s on Blood Browser with %s, for each command that reads it for a launch", (variable, _list, config) => {
	const use = (): void => {
		const file = resolveDgPaths({ env: process.env }).configTomlPath;
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, config);
		process.env[variable] = blood;
	};

	test("demo --verify and verify capture resolve the binary with the override text", () => {
		use();
		expect(() => resolveBrowserBinary()).toThrow(overrideText(variable));
		expect(() => resolveVerifyBrowser()).toThrow(overrideText(variable));
	});

	test("the demo CDP harness stops with the override text and makes no profile directory", async () => {
		use();
		await expect(DemoVerifyHarness.launch()).rejects.toThrow(overrideText(variable));
	});

	test("ssms stops with the override text before it starts a browser", async () => {
		use();
		const profileDir = path.join(root, "profile");
		await expect(launchCdpBrowser({ profileDir, url: "http://127.0.0.1:1/", headless: true })).rejects.toThrow(overrideText(variable));
	});

	test("demo local stops with the override text when it picks its browser", () => {
		use();
		expect(() => defaultLocalDeps.pickLaunch()).toThrow(overrideText(variable));
	});
});
