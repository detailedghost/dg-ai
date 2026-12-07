import { describe, expect, it } from "bun:test";
import type { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Command } from "commander";
import type { AutostartDeps } from "@dg/common/node";
import { programCommand } from "@dg/common/node/program";
import { registerInstall } from "../src/commands/install";
import { autostartEnabled, ensureDaemonAutostart } from "../src/install/daemon-autostart";
import { createContext } from "../src/doctor/runner";
import { daemonAutostartCheck } from "../src/install/doctor";

type Spawned = { command: string; args: readonly string[] };
type Reply = { status?: number | null; stdout?: string; stderr?: string; error?: Error };

function runner(reply: Reply): { spawn: typeof spawnSync; calls: Spawned[] } {
	const calls: Spawned[] = [];
	const spawn = ((command: string, args: readonly string[]) => {
		calls.push({ command, args });
		return reply;
	}) as unknown as typeof spawnSync;
	return { spawn, calls };
}

function capture(): { lines: string[]; log: (line: string) => void } {
	const lines: string[] = [];
	return { lines, log: (line) => lines.push(line) };
}

const SUCCESS: Reply = { status: 0, stdout: "autostart installed (systemd): the dg daemon starts at login\n" };

describe("ensureDaemonAutostart", () => {
	it("runs dg autostart install and prints its report", () => {
		const { spawn, calls } = runner(SUCCESS);
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		const [command, ...args] = programCommand("dg-daemon", ["autostart", "install"]);
		expect(calls).toEqual([{ command, args }]);
		expect(lines).toEqual(["autostart installed (systemd): the dg daemon starts at login"]);
	});

	it.each([
		["a launchd unit on macOS", "autostart installed (launchd): the dg daemon starts at login"],
		["a scheduled task on Windows", "autostart installed (task): the dg daemon starts at login"],
	])("passes the mechanism through for %s", (_label, line) => {
		const { spawn } = runner({ status: 0, stdout: `${line}\n` });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toEqual([line]);
	});

	it("keeps the hand over hint when a daemon already runs outside the service manager", () => {
		const hint = "a daemon is already running outside the service manager; run dg daemon restart to hand it over";
		const { spawn } = runner({ status: 0, stdout: `autostart installed (systemd): x\n${hint}\n` });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toContain(hint);
	});

	it("reports unavailable with the first reason line and the manual command when there is no systemd", () => {
		const { spawn } = runner({ status: 1, stderr: "autostart install: systemd user manager is not running\n" });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toEqual([
			"autostart: unavailable: systemd user manager is not running; run dg autostart install to retry",
		]);
	});

	it("reports unavailable instead of throwing when the spawn fails", () => {
		const { spawn } = runner({ error: new Error("spawn ENOENT") });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toEqual(["autostart: unavailable: spawn ENOENT; run dg autostart install to retry"]);
	});

	it("reports unavailable when the child is killed by the timeout", () => {
		const { spawn } = runner({ status: null });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines[0]).toStartWith("autostart: unavailable: exit null");
	});

	it("spawns nothing and names the manual command when enabled is false", () => {
		const { spawn, calls } = runner(SUCCESS);
		const { lines, log } = capture();
		ensureDaemonAutostart({ enabled: false, spawn, log, env: {} });
		expect(calls).toEqual([]);
		expect(lines).toEqual(["autostart: skipped; run dg autostart install to start the dg daemon at login"]);
	});

	it("spawns nothing when DG_AUTOSTART is 0", () => {
		const { spawn, calls } = runner(SUCCESS);
		ensureDaemonAutostart({ spawn, log: () => {}, env: { DG_AUTOSTART: "0" } });
		expect(calls).toEqual([]);
	});

	it("runs the same command on each run, so a second install adds no second entry of its own", () => {
		const { spawn, calls } = runner(SUCCESS);
		ensureDaemonAutostart({ spawn, log: () => {}, env: {} });
		ensureDaemonAutostart({ spawn, log: () => {}, env: {} });
		expect(calls[1]).toEqual(calls[0]);
	});
});

describe("autostartEnabled", () => {
	it("is on by default and off for the flag or DG_AUTOSTART=0", () => {
		expect(autostartEnabled(undefined, {})).toBe(true);
		expect(autostartEnabled(true, {})).toBe(true);
		expect(autostartEnabled(false, {})).toBe(false);
		expect(autostartEnabled(undefined, { DG_AUTOSTART: "0" })).toBe(false);
		expect(autostartEnabled(undefined, { DG_AUTOSTART: "1" })).toBe(true);
	});
});

describe("dg install --no-autostart", () => {
	function parsed(argv: string[]): { autostart?: boolean } {
		let seen: { autostart?: boolean } = {};
		const program = new Command().exitOverride();
		registerInstall(program);
		const install = program.commands.find((command) => command.name() === "install");
		install?.action((_target: string | undefined, opts: { autostart?: boolean }) => {
			seen = opts;
		});
		program.parse(["node", "dg", "install", ...argv]);
		return seen;
	}

	it("sets autostart to false with the flag and leaves it on without it", () => {
		expect(parsed(["--no-autostart"]).autostart).toBe(false);
		expect(parsed([]).autostart).toBe(true);
	});

	it("documents the flag in the install help", () => {
		const program = new Command();
		registerInstall(program);
		const help = program.commands.find((command) => command.name() === "install")?.helpInformation() ?? "";
		expect(help).toContain("--no-autostart");
		expect(help).toContain("DG_AUTOSTART=0");
	});
});

describe("daemonAutostartCheck", () => {
	async function runCheck(platform: NodeJS.Platform, entryExists: boolean) {
		const home = "/tmp/dg-autostart-doctor";
		const env = { HOME: home, DG_HOME: join(home, ".dg") };
		const deps = { platform, homeDir: home, env, uid: 1000, fileExists: () => entryExists } as unknown as AutostartDeps;
		const ctx = createContext({ home, env, installedVersion: "0.0.0" });
		return daemonAutostartCheck(() => deps).run(ctx);
	}

	it.each([
		["linux", "systemd"],
		["darwin", "launchd"],
		["win32", "task"],
	] as const)("is ok on %s with the %s entry", async (platform, kind) => {
		const result = await runCheck(platform, true);
		expect(result.status).toBe("ok");
		expect(result.detail).toContain(kind);
	});

	it.each(["linux", "darwin", "win32"] as const)("warns with the manual command on %s when no entry exists", async (platform) => {
		expect(await runCheck(platform, false)).toMatchObject({ status: "warn", fix: "dg autostart install" });
	});
});
