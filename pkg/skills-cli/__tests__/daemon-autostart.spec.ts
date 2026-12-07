import { afterEach, describe, expect, it } from "bun:test";
import type { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import type { AutostartDeps } from "@dg/common/node";
import { programCommand } from "@dg/common/node/program";
import { registerInstall } from "../src/commands/install";
import { autostartEnabled, ensureDaemonAutostart } from "../src/install/daemon-autostart";
import { createContext } from "../src/doctor/runner";
import { daemonAutostartCheck } from "../src/install/doctor";
import { programRun, removeBootstrapDirs, runBootstrap } from "./bootstrap-fixtures";
import { installEnv, runCli, writeReleaseServer } from "./release-fixtures";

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

	it("keeps the hand over hint when a daemon already runs outside the service manager", () => {
		const hint = "a daemon is already running outside the service manager; run dg daemon restart to hand it over";
		const { spawn } = runner({ status: 0, stdout: `autostart installed (systemd): x\n${hint}\n` });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toContain(hint);
	});

	it("reports the last stderr line without the command prefix, and the manual command", () => {
		const { spawn } = runner({ status: 1, stderr: "noise\nautostart install: no user bus\n" });
		const { lines, log } = capture();
		ensureDaemonAutostart({ spawn, log, env: {} });
		expect(lines).toEqual(["autostart: unavailable: no user bus; run dg autostart install to retry"]);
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
	const HOME = "/tmp/dg-autostart-doctor";
	const SYSTEMD_RUN = "/run/systemd/system";

	async function runCheck(
		platform: NodeJS.Platform,
		present: { unit?: boolean; systemd?: boolean; wslTask?: boolean },
		distro?: string,
	) {
		const env = { HOME, DG_HOME: join(HOME, ".dg"), ...(distro ? { WSL_DISTRO_NAME: distro } : {}) };
		const fileExists = (path: string) =>
			path === SYSTEMD_RUN ? !!present.systemd : path.endsWith("dg-daemon-wsl.task.xml") ? !!present.wslTask : !!present.unit;
		const deps = { platform, homeDir: HOME, env, uid: 1000, fileExists } as unknown as AutostartDeps;
		const ctx = createContext({ home: HOME, env, installedVersion: "0.0.0" });
		return daemonAutostartCheck(() => deps).run(ctx);
	}

	it.each([
		["linux", "systemd"],
		["darwin", "launchd"],
		["win32", "task"],
	] as const)("is ok on %s with the %s entry", async (platform, kind) => {
		const result = await runCheck(platform, { unit: true });
		expect(result.status).toBe("ok");
		expect(result.detail).toContain(kind);
	});

	it.each(["darwin", "win32"] as const)("warns with the manual command on %s when no entry exists", async (platform) => {
		expect(await runCheck(platform, {})).toMatchObject({ status: "warn", fix: "dg autostart install" });
	});

	it("warns with the manual command on systemd Linux when no unit exists", async () => {
		expect(await runCheck("linux", { systemd: true })).toMatchObject({ status: "warn", fix: "dg autostart install" });
	});

	it("is ok on WSL without systemd when the logon task file exists", async () => {
		const result = await runCheck("linux", { wslTask: true }, "Ubuntu");
		expect(result.status).toBe("ok");
		expect(result.detail).toContain("wsl task");
	});

	it("warns with the manual command on WSL without systemd and without the task", async () => {
		expect(await runCheck("linux", {}, "Ubuntu")).toMatchObject({ status: "warn", fix: "dg autostart install" });
	});

	it("warns that login start needs systemd on plain Linux without systemd", async () => {
		const result = await runCheck("linux", {});
		expect(result.status).toBe("warn");
		expect(result.fix).toContain("systemd");
		expect(result.fix).not.toBe("dg autostart install");
	});
});

describe("dg install autostart wiring", () => {
	const ENTRY = join(import.meta.dir, "..", "src", "index.ts");

	async function install(args: string[]): Promise<{ code: number; stdout: string }> {
		const directory = mkdtempSync(join(tmpdir(), "dg-autostart-install-"));
		const home = join(directory, "home");
		mkdirSync(home, { recursive: true });
		const log = join(directory, "fetch.log");
		writeFileSync(log, "");
		try {
			const { preload } = writeReleaseServer(directory, log, "9.9.9");
			const result = await runCli(["bun", "--preload", preload, ENTRY, "install", ...args], {
				...installEnv(home),
				DG_AUTOSTART: "0",
			});
			return { code: result.code, stdout: result.stdout };
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}

	it("reaches the autostart step on a CLI-only install", async () => {
		const result = await install(["--cli-only"]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("autostart: skipped");
	});

	it("never reaches the autostart step on an agent-only install", async () => {
		const result = await install(["--agent-only"]);
		expect(result.code).toBe(0);
		expect(result.stdout).not.toContain("autostart:");
	});
});

describe("bootstrap autostart opt-out", () => {
	afterEach(removeBootstrapDirs);

	it.skipIf(process.platform === "win32")("passes --no-autostart on to dg install", async () => {
		const result = await runBootstrap({ args: ["--no-autostart"] });
		expect(programRun(result.stdout)?.args).toEqual(["install", "--no-autostart"]);
	});

	it.skipIf(process.platform === "win32")("passes nothing extra by default", async () => {
		const result = await runBootstrap();
		expect(programRun(result.stdout)?.args).toEqual(["install"]);
	});

	it("passes -NoAutostart to dg install from the PowerShell bootstrap", () => {
		const ps1 = readFileSync(join(import.meta.dir, "..", "bootstrap.ps1"), "utf8");
		expect(ps1).toContain("[switch]$NoAutostart");
		expect(ps1).toContain('if ($NoAutostart.IsPresent) { $installArgs += "--no-autostart" }');
	});
});
