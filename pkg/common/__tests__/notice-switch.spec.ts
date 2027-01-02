import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "../src/node/dg-paths";
import { type DesktopNotice, findNoticeTool, sendDesktopNotice } from "../src/node/notice";
import { sendAutomaticNotice } from "../src/node/notice-switch";

const NOTICE: DesktopNotice = { title: "dg chat", body: "An agent waits." };
const FALLBACK = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

let home: string;
let sent: DesktopNotice[];

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dg-notice-switch-"));
	sent = [];
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function seams() {
	const env = { DG_HOME: home };
	return {
		env,
		paths: resolveDgPaths({ env }),
		send: async (notice: DesktopNotice) => {
			sent.push(notice);
			return "sent" as const;
		},
	};
}

function writeConfig(text: string): void {
	const { configTomlPath } = seams().paths;
	mkdirSync(join(configTomlPath, ".."), { recursive: true });
	writeFileSync(configTomlPath, text);
}

describe("sendAutomaticNotice", () => {
	test("sends the notice when no config file turns notices off", async () => {
		expect(await sendAutomaticNotice(NOTICE, seams())).toBe("sent");
		expect(sent).toEqual([NOTICE]);
	});

	test.each([
		["the switch is off", "[plugins.notify.settings]\nenabled = false\n"],
		["the switch is not a boolean", '[plugins.notify.settings]\nenabled = "flase"\n'],
		["the config is not TOML", "[plugins\n"],
	])("sends nothing when %s", async (_name, text) => {
		writeConfig(text);

		expect(await sendAutomaticNotice(NOTICE, seams())).toBe("off");
		expect(sent).toEqual([]);
	});

	test("shows no real notice under NODE_ENV=test", async () => {
		const { env, paths } = seams();

		expect(await sendAutomaticNotice(NOTICE, { env: { ...env, NODE_ENV: "test" }, paths })).toBe("off");
	});
});

describe("findNoticeTool", () => {
	test("uses the Windows path of PowerShell when a service has no Windows folder in PATH", () => {
		expect(findNoticeTool("powershell.exe", () => null, (path) => path === FALLBACK)).toBe(FALLBACK);
	});

	test("prefers the tool in PATH", () => {
		expect(findNoticeTool("powershell.exe", () => "/fake/powershell.exe", () => true)).toBe("/fake/powershell.exe");
	});

	test("finds nothing when the Windows path is absent, and no fallback for other tools", () => {
		expect(findNoticeTool("powershell.exe", () => null, () => false)).toBeNull();
		expect(findNoticeTool("notify-send", () => null, () => true)).toBeNull();
	});

	test("starts PowerShell by the path that the fallback found", async () => {
		const started: string[] = [];

		const result = await sendDesktopNotice(NOTICE, {
			platform: "linux",
			wsl: true,
			which: () => FALLBACK,
			run: async (command) => {
				started.push(command);
				return { status: 0, stdout: "", stderr: "" };
			},
		});

		expect(result).toBe("sent");
		expect(started).toEqual([FALLBACK]);
	});
});
