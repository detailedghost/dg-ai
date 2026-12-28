import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { wait } from "../async";
import { DgCliError, EXIT_GENERAL_FAILURE, EXIT_KEYCHAIN_UNREACHABLE } from "../errors";
import type { DaemonHandle } from "../index";
import type { DgPaths } from "./dg-paths";
import { isDaemonLive, readPidFile } from "./pidfile";
import { compiledProgramPath, GROUP_WORDS, isCompiled, launcherCommand, programCommand, siblingProgramPath } from "./program";
import { checkWslNetworking } from "./wsl-guard";

const POLL_MS = 100;
export const STARTUP_TIMEOUT_MS = 15_000;
export const DAEMON_START_FAILURE_FILE = "start-failure";
export { EXIT_KEYCHAIN_UNREACHABLE };
const TIMEOUT_TEXT = "dg daemon did not become healthy within the startup timeout";

export type DaemonStartFailure = { exitCode: number; message: string };

/** The reason the daemon wrote before it exited, when the file is one the daemon produced. */
export function readDaemonStartFailure(
	paths: Pick<DgPaths, "daemonDir">,
): DaemonStartFailure | undefined {
	let text: string;
	try {
		text = readFileSync(join(paths.daemonDir, DAEMON_START_FAILURE_FILE), "utf8");
	} catch {
		return undefined;
	}
	const split = text.indexOf("\n");
	if (split <= 0) return undefined;
	const exitCode = Number(text.slice(0, split));
	const message = text.slice(split + 1).trim();
	if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255 || message.length === 0)
		return undefined;
	return { exitCode, message };
}

/** Drops a reason from an earlier attempt so this start is judged on its own. */
export function forgetDaemonStartFailure(paths: Pick<DgPaths, "daemonDir">): void {
	rmSync(join(paths.daemonDir, DAEMON_START_FAILURE_FILE), { force: true });
}

function startupError(recorded: DaemonStartFailure): DgCliError {
	return new DgCliError(
		`${TIMEOUT_TEXT} (${recorded.message})`,
		recorded.exitCode === EXIT_KEYCHAIN_UNREACHABLE
			? recorded.exitCode
			: EXIT_GENERAL_FAILURE,
	);
}

export type EnsureDaemonSeams = {
	daemonArgv?: () => string[];
	launcherRoot?: () => string | undefined;
	siblingDir?: () => string | undefined;
	spawn?: typeof spawn;
	timeoutMs?: number;
};

export async function waitForFreshDaemon(
	paths: DgPaths,
	timeoutMs: number,
): Promise<DaemonHandle> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const recorded = readDaemonStartFailure(paths);
		if (recorded) throw startupError(recorded);
		const handle = readPidFile(paths);
		if (handle && (await isDaemonLive(handle))) return handle;
		await wait(POLL_MS);
	}
	const recorded = readDaemonStartFailure(paths);
	if (recorded) throw startupError(recorded);
	throw new DgCliError(TIMEOUT_TEXT, EXIT_GENERAL_FAILURE);
}

/** The layout root of a compiled dg-core at `<root>/bin/<version>/dg-core`; undefined in a source checkout. */
function compiledLauncherRoot(): string | undefined {
	if (!isCompiled()) return undefined;
	const bin = dirname(dirname(process.execPath));
	return basename(bin) === "bin" ? dirname(bin) : undefined;
}

/** The directory of a compiled dg-core, where the pair layout keeps dg; undefined in a source checkout. */
function compiledSiblingDir(): string | undefined {
	return isCompiled() ? dirname(process.execPath) : undefined;
}

function isRegularFile(path: string): boolean {
	return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function daemonArgv(seams: EnsureDaemonSeams): string[] {
	if (seams.daemonArgv) return seams.daemonArgv();
	const root = (seams.launcherRoot ?? compiledLauncherRoot)();
	if (root !== undefined) {
		return existsSync(compiledProgramPath(root))
			? launcherCommand(root, "dg-daemon", ["serve"])
			: programCommand("dg-daemon", ["serve"]);
	}
	const dir = (seams.siblingDir ?? compiledSiblingDir)();
	const sibling = dir === undefined ? undefined : siblingProgramPath(dir);
	return sibling !== undefined && isRegularFile(sibling)
		? [sibling, ...GROUP_WORDS["dg-daemon"], "serve"]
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
	forgetDaemonStartFailure(paths);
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
