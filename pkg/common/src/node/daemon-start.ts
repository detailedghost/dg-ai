import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { wait } from "../async";
import { DgCliError, EXIT_GENERAL_FAILURE } from "../errors";
import type { DaemonHandle } from "../index";
import type { DgPaths } from "./dg-paths";
import { isDaemonLive, readPidFile } from "./pidfile";
import { compiledProgramPath, isCompiled, launcherCommand, programCommand } from "./program";
import { checkWslNetworking } from "./wsl-guard";

const POLL_MS = 100;
export const STARTUP_TIMEOUT_MS = 15_000;

export type EnsureDaemonSeams = {
	daemonArgv?: () => string[];
	launcherRoot?: () => string | undefined;
	spawn?: typeof spawn;
	timeoutMs?: number;
};

export async function waitForFreshDaemon(
	paths: DgPaths,
	timeoutMs: number,
): Promise<DaemonHandle> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const handle = readPidFile(paths);
		if (handle && (await isDaemonLive(handle))) return handle;
		await wait(POLL_MS);
	}
	throw new DgCliError(
		"dg daemon did not become healthy within the startup timeout",
		EXIT_GENERAL_FAILURE,
	);
}

/** The layout root of a compiled dg-core at `<root>/bin/<version>/dg-core`; undefined in a source checkout. */
function compiledLauncherRoot(): string | undefined {
	if (!isCompiled()) return undefined;
	const bin = dirname(dirname(process.execPath));
	return basename(bin) === "bin" ? dirname(bin) : undefined;
}

function daemonArgv(seams: EnsureDaemonSeams): string[] {
	if (seams.daemonArgv) return seams.daemonArgv();
	const root = (seams.launcherRoot ?? compiledLauncherRoot)();
	return root !== undefined && existsSync(compiledProgramPath(root))
		? launcherCommand(root, "dg-daemon", ["serve"])
		: programCommand("dg-daemon", ["serve"]);
}

/** Returns the live daemon, spawning one when none runs; `started` marks a spawn by this call. */
export async function ensureDaemonRunning(
	paths: DgPaths,
	seams: EnsureDaemonSeams = {},
): Promise<{ handle: DaemonHandle; started: boolean }> {
	const existing = readPidFile(paths);
	if (existing && (await isDaemonLive(existing))) {
		return { handle: existing, started: false };
	}
	await checkWslNetworking();
	const argv = daemonArgv(seams);
	const child = (seams.spawn ?? spawn)(argv[0], argv.slice(1), {
		detached: true,
		stdio: "ignore",
		windowsHide: process.platform === "win32",
		env: process.env,
	});
	child.unref();
	const handle = await waitForFreshDaemon(
		paths,
		seams.timeoutMs ?? STARTUP_TIMEOUT_MS,
	);
	return { handle, started: true };
}
