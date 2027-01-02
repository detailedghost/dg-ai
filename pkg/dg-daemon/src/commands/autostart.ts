import {
	DgCliError,
	EXIT_GENERAL_FAILURE,
	EXIT_KEYCHAIN_UNREACHABLE,
	EXIT_LAYOUT_BLOCKED,
	EXIT_WSL_NAT_NETWORKING,
} from "@dg/common";
import {
	type AutostartDeps,
	type AutostartKind,
	type AutostartSpec,
	autostartCurrent,
	autostartInstalled,
	autostartManages,
	defaultAutostartDeps,
	ensurePrivateDir,
	firstLine,
	isAlive,
	type DgPaths,
	installAutostart,
	isDaemonLive,
	readPidFile,
	removeAutostart,
	resolveDgPaths,
	rewriteAutostartFile,
	setXdgEnv,
	wslTaskXmlPath,
	type UnitRewrite,
	windowsTaskXmlBytes,
} from "@dg/common/node";
import { assertNotBlocked } from "@dg/common/node/layout";
import { launcherCommand } from "@dg/common/node/program";
import { join } from "node:path";
import { CRASH_NOTICE_COMMAND, GAVE_UP, markStopping } from "../server/crash-notice";

const NAME = "dg-daemon";
const HAND_OVER = "a daemon is already running outside the service manager; run dg daemon restart to hand it over";
const STOP_FIRST = "hint: run dg daemon stop first; the service manager has a shorter stop limit";
const SUPPORTED_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(["linux", "darwin", "win32"]);
const DISTRO_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;

function wslDistro(deps: AutostartDeps): string | undefined {
	return deps.platform === "linux" ? deps.env.WSL_DISTRO_NAME : undefined;
}

const wslTaskName = (distro: string): string => `dg-daemon-wsl-${distro}`;

async function daemonIsLive(paths: DgPaths): Promise<boolean> {
	const handle = readPidFile(paths);
	return handle !== undefined && (await isDaemonLive(handle));
}

function wslTaskArgv(deps: AutostartDeps, spec: AutostartSpec, distro: string, managed: boolean): string[] {
	const head = ["wsl.exe", "-d", distro, "--exec"];
	if (managed) return [...head, "sleep", "infinity"];
	const assignments = [
		...(spec.dgHome ? [`DG_HOME=${spec.dgHome}`] : []),
		...Object.entries(setXdgEnv(deps.env)).map(([key, value]) => `${key}=${value}`),
	];
	return [...head, ...(assignments.length ? ["env", ...assignments] : []), ...spec.argv];
}

async function registerWslTask(
	deps: AutostartDeps,
	paths: DgPaths,
	spec: AutostartSpec,
	distro: string,
	managed: boolean,
): Promise<void> {
	const xmlPath = wslTaskXmlPath(paths);
	const xml = windowsTaskXmlBytes({
		name: NAME,
		argv: wslTaskArgv(deps, spec, distro, managed),
		logPath: join(paths.logDir, "dg-daemon-autostart.log"),
	});
	deps.writeFile(xmlPath, xml, 0o600);
	const converted = await deps.run(["wslpath", "-w", xmlPath]);
	if (converted.code !== 0) throw new Error(`wslpath -w ${xmlPath} failed: ${firstLine(converted.stderr)}`);
	const create = ["schtasks.exe", "/Create", "/TN", wslTaskName(distro), "/XML", converted.stdout.trim(), "/F"];
	const created = await deps.run(create);
	if (created.code !== 0) throw new Error(`${create.join(" ")} failed: ${firstLine(created.stderr)}`);
}

async function enableLinger(deps: AutostartDeps): Promise<void> {
	const linger = await deps.run(["loginctl", "enable-linger"]);
	if (linger.code !== 0) throw new Error(`loginctl enable-linger failed: ${firstLine(linger.stderr)}`);
}

function daemonSpec(deps: AutostartDeps, paths: DgPaths): AutostartSpec {
	return {
		name: NAME,
		argv: launcherCommand(paths.dataDir, NAME, ["serve"]),
		dgHome: deps.env.DG_HOME || undefined,
		logPath: join(paths.logDir, "dg-daemon-autostart.log"),
		restartPreventExitStatus: [EXIT_WSL_NAT_NETWORKING, EXIT_KEYCHAIN_UNREACHABLE, EXIT_LAYOUT_BLOCKED],
		gaveUpArgv: launcherCommand(paths.dataDir, NAME, [CRASH_NOTICE_COMMAND, GAVE_UP]),
	};
}

/**
 * At daemon start: rewrites the login unit of this dg home once it still runs the 6.3 bundle, so it runs
 * `<data>/bin/current/dg daemon serve`. It restarts nothing and needs the compiled program on disk.
 */
export async function rewriteDaemonAutostart(deps: AutostartDeps, paths: DgPaths): Promise<UnitRewrite> {
	if (!autostartManages(deps, paths, NAME)) return { status: "absent" };
	const spec = daemonSpec(deps, paths);
	if (!deps.fileExists(spec.argv[0] as string)) return { status: "skipped" };
	return rewriteAutostartFile(deps, paths, spec);
}

/** Clears the run mark when `schtasks /End` stopped the recorded daemon, because that is not a crash. */
function notingTaskEnd(deps: AutostartDeps, paths: DgPaths): AutostartDeps {
	return {
		...deps,
		run: async (argv) => {
			const pid = argv[1] === "/End" ? readPidFile(paths)?.pid : undefined;
			if (pid === undefined || !isAlive(pid)) return deps.run(argv);
			const result = await deps.run(argv);
			const { FORCE_WAIT_MS, waitUntilGone } = await import("./stop");
			if (await waitUntilGone([pid], FORCE_WAIT_MS)) markStopping(paths, pid);
			return result;
		},
	};
}

export type DaemonAutostartResult =
	| { kind: AutostartKind }
	| { kind: "unmanaged"; reason: string; loginTask: boolean };

async function installUnmanaged(
	deps: AutostartDeps,
	paths: DgPaths,
	spec: AutostartSpec,
	distro: string | undefined,
	reason: string,
): Promise<DaemonAutostartResult> {
	if (distro === undefined) return { kind: "unmanaged", reason, loginTask: false };
	try {
		await registerWslTask(deps, paths, spec, distro, false);
	} catch (err) {
		deps.removeFile(wslTaskXmlPath(paths));
		throw new DgCliError(err instanceof Error ? err.message : String(err), EXIT_GENERAL_FAILURE);
	}
	return { kind: "unmanaged", reason, loginTask: true };
}

/** Installs the login unit without printing; throws `DgCliError` with exit code 1. */
export async function installDaemonAutostart(deps: AutostartDeps, paths: DgPaths): Promise<DaemonAutostartResult> {
	if (deps.platform === "win32" && deps.env.DG_HOME) {
		throw new DgCliError("a scheduled task cannot pass DG_HOME; unset DG_HOME, then run the command again", EXIT_GENERAL_FAILURE);
	}
	if (!SUPPORTED_PLATFORMS.has(deps.platform)) {
		throw new DgCliError(`unsupported platform "${deps.platform}"`, EXIT_GENERAL_FAILURE);
	}
	const spec = daemonSpec(deps, paths);
	const program = spec.argv[0] as string;
	if (!deps.fileExists(program)) throw new DgCliError(`${program} is missing; install dg first`, EXIT_GENERAL_FAILURE);
	const distro = wslDistro(deps);
	if (distro !== undefined && !DISTRO_PATTERN.test(distro)) {
		throw new DgCliError(`WSL_DISTRO_NAME "${distro}" is not valid`, EXIT_GENERAL_FAILURE);
	}
	const current = autostartCurrent(deps, paths, spec);
	if ((current === "launchd" || current === "task") && (await daemonIsLive(paths))) return { kind: current };
	ensurePrivateDir(paths.logDir);
	const outcome = await installAutostart(notingTaskEnd(deps, paths), paths, spec).catch((err: unknown) => {
		throw new DgCliError(err instanceof Error ? err.message : String(err), EXIT_GENERAL_FAILURE);
	});
	if (!outcome.ok) {
		if (deps.platform !== "linux") throw new DgCliError(outcome.reason, EXIT_GENERAL_FAILURE);
		return installUnmanaged(deps, paths, spec, distro, outcome.reason);
	}
	if (outcome.kind !== "systemd") return { kind: outcome.kind };
	try {
		await enableLinger(deps);
		if (distro !== undefined) await registerWslTask(deps, paths, spec, distro, true);
	} catch (err) {
		await removeAutostart(deps, paths, NAME);
		deps.removeFile(wslTaskXmlPath(paths));
		throw new DgCliError(err instanceof Error ? err.message : String(err), EXIT_GENERAL_FAILURE);
	}
	return { kind: outcome.kind };
}

export type DaemonStarter = (paths: DgPaths) => Promise<unknown>;

export async function cmdAutostartInstall(
	deps: AutostartDeps = defaultAutostartDeps(),
	start: DaemonStarter = async (paths) => (await import("./start")).startDaemon(paths, { autostart: deps }),
): Promise<void> {
	const paths = resolveDgPaths();
	assertNotBlocked(paths, "daemon");
	const wasInstalled = autostartInstalled(deps, paths, NAME) !== undefined;
	const wasLive = await daemonIsLive(paths);
	const wrap = (err: unknown): never => {
		if (!(err instanceof DgCliError)) throw err;
		throw new DgCliError(`autostart install: ${err.message}`, EXIT_GENERAL_FAILURE);
	};
	const result = await installDaemonAutostart(deps, paths).catch(wrap);
	if (result.kind !== "unmanaged") {
		console.log(`autostart installed (${result.kind}): the dg daemon starts at login`);
		if (wasLive && !wasInstalled) console.log(HAND_OVER);
		return;
	}
	await start(paths).catch(wrap);
	console.log(
		result.loginTask
			? `autostart installed (wsl task): no systemd (${result.reason}); the dg daemon starts at Windows login and now runs`
			: `autostart unavailable: no systemd (${result.reason}); the dg daemon now runs for this session only`,
	);
}

export async function cmdAutostartRemove(deps: AutostartDeps = defaultAutostartDeps()): Promise<void> {
	const paths = resolveDgPaths();
	const distro = wslDistro(deps);
	const hasWslTask = distro !== undefined && deps.fileExists(wslTaskXmlPath(paths));
	const installed = autostartInstalled(deps, paths, NAME);
	if (installed && (await daemonIsLive(paths))) console.log(STOP_FIRST);
	const result = await removeAutostart(notingTaskEnd(deps, paths), paths, NAME);
	if (distro !== undefined && DISTRO_PATTERN.test(distro) && (result === "removed" || hasWslTask)) {
		await deps.run(["schtasks.exe", "/Delete", "/TN", wslTaskName(distro), "/F"]);
		deps.removeFile(wslTaskXmlPath(paths));
	}
	console.log(result === "removed" ? "autostart removed" : "autostart: not installed");
}

export async function cmdAutostartStatus(
	options: { json?: boolean } = {},
	deps: AutostartDeps = defaultAutostartDeps(),
): Promise<void> {
	const paths = resolveDgPaths();
	const kind = autostartInstalled(deps, paths, NAME);
	const wslTask = wslDistro(deps) === undefined ? undefined : deps.fileExists(wslTaskXmlPath(paths));
	if (options.json) {
		console.log(JSON.stringify({ installed: kind !== undefined, kind: kind ?? null, ...(wslTask === undefined ? {} : { wslTask }) }));
		return;
	}
	console.log(kind ? `autostart: installed (${kind})` : "autostart: not installed");
	if (wslTask !== undefined) console.log(`wsl task: ${wslTask ? "installed" : "not installed"}`);
}
