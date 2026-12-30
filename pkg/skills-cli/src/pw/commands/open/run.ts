import path from "node:path";
import { isWSL } from "@dg/common/node";
import { stringFlag, UsageError } from "../../core/args";
import {
	BLOOD_NO_WINDOW_NOTICE,
	BLOOD_START_ERROR,
	type BloodProgram,
	bloodEnabled,
	pickBlood,
	resolveBlood,
} from "../../core/blood";
import {
	blocksSites,
	BrowserMissingError,
	chromiumExecutable,
	type LaunchPick,
	type LaunchSpec,
	launchTarget,
	NO_BLOCK_ENGINE_ERROR,
	pickLaunch,
	type SystemChannel,
	systemBrowserPresent,
} from "../../core/browser";
import { ensurePrivateDir } from "../../core/files";
import { readPhiSites } from "../../../utils/phi-config";
import { launch, releaseKey, runRemote } from "../../core/launch";
import { defaultProfileDir } from "../../core/profiles";
import {
	BROWSERS,
	type BrowserName,
	defaultOutputDir,
	sessionKey,
	socketPathFor,
} from "../../core/registry";
import type { ClientEnv, ClientHandler, ParsedArgs } from "../../core/spec";
import { restoreState } from "../../core/state-restore";
import {
	importLegacyOnce,
	load,
	type StorageState,
	statePathFor,
	validateName,
} from "../../core/states";
import {
	assertSafeProfileDir,
	closeWindowsBrowser,
	exePath,
	isWindowsBrowser,
	isWindowsPath,
	startWindowsBrowser,
	WINDOWS_ONLY_MESSAGE,
	windowsProfileDir,
	wslToWindowsPath,
} from "../../core/windows";

export function parseSessionDepth(
	value: string | undefined,
): number | undefined {
	if (value === undefined) return undefined;
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
		throw new UsageError(
			`Invalid --depth '${value}': use a non-negative integer`,
		);
	return Number(value);
}

function parseBrowser(args: ParsedArgs): BrowserName {
	const browser = stringFlag(args, "browser") ?? "chrome";
	const match = BROWSERS.find((known) => known === browser);
	if (!match)
		throw new UsageError(
			`Unsupported browser '${browser}': use ${BROWSERS.join(", ")}`,
		);
	return match;
}

export const WSL_HEADED_WARNING =
	"experimental: headed browser inside WSL (WSLg)";

export type WslPlan =
	| { mode: "windows" }
	| { mode: "local"; headless: boolean; warning?: string };

export function wslPlan(
	flags: ParsedArgs["flags"],
	windowsBrowserPresent: boolean,
): WslPlan {
	if (flags["windows"] === true) return { mode: "windows" };
	if (flags["wsl-headed"] === true)
		return { mode: "local", headless: false, warning: WSL_HEADED_WARNING };
	if (flags["browser"] !== undefined) return { mode: "local", headless: true };
	return windowsBrowserPresent
		? { mode: "windows" }
		: { mode: "local", headless: true };
}

export type OpenDeps = {
	isWSL(): boolean;
	windowsBrowserPresent(): boolean;
	pickLaunch(): LaunchPick;
	chromiumExecutable(): string | null;
	channelPresent(channel: SystemChannel): boolean;
	startDaemon: typeof launch;
	startWindowsBrowser: typeof startWindowsBrowser;
	closeWindowsBrowser: typeof closeWindowsBrowser;
	windowsProfileDir: typeof windowsProfileDir;
	phiSites(): readonly string[];
	resolveBlood?(): BloodProgram;
	bloodEnabled?(): boolean;
};

const DEFAULT_DEPS: OpenDeps = {
	isWSL,
	windowsBrowserPresent: () =>
		exePath("chrome") !== null || exePath("msedge") !== null,
	pickLaunch: () => pickLaunch(),
	chromiumExecutable: () => chromiumExecutable(),
	channelPresent: (channel) => systemBrowserPresent(channel),
	startDaemon: launch,
	startWindowsBrowser,
	closeWindowsBrowser,
	windowsProfileDir,
	phiSites: () => readPhiSites(),
};

type Seed = { name: string; state: StorageState };

function readSeed(args: ParsedArgs, env: ClientEnv): Seed | undefined {
	const name = stringFlag(args, "from");
	if (name === undefined) return undefined;
	validateName(name);
	importLegacyOnce(env.out);
	return { name, state: load(name) };
}

async function launchSeeded(
	spec: LaunchSpec,
	url: string | undefined,
	env: ClientEnv,
	seed: Seed | undefined,
	deps: OpenDeps,
	onFailure?: () => Promise<unknown>,
): Promise<number> {
	if (!seed) return deps.startDaemon(spec, url, env, onFailure);
	if (spec.scratch) {
		return deps.startDaemon(
			{ ...spec, storageState: statePathFor(seed.name) },
			url,
			env,
			onFailure,
		);
	}
	const opened = await deps.startDaemon(spec, undefined, env, onFailure);
	if (opened !== 0) return opened;
	const restored = await restoreState(spec, seed.name, env);
	if (restored !== 0 || !url) return restored;
	return runRemote(spec, ["goto", url], env);
}

function baseSpec(
	args: ParsedArgs,
	env: ClientEnv,
	key: string,
	scratch: boolean,
): Omit<LaunchSpec, "browser" | "mode" | "profileDir"> {
	const out = stringFlag(args, "out");
	const outputDir = out ? path.resolve(env.cwd, out) : defaultOutputDir();
	ensurePrivateDir(outputDir);
	const depth = parseSessionDepth(stringFlag(args, "depth"));
	return {
		name: args.session,
		key,
		socketPath: socketPathFor(key),
		cwd: env.cwd,
		outputDir,
		headless: args.flags["headless"] === true,
		scratch,
		codegen: args.codegen,
		...(depth === undefined ? {} : { snapshotDepth: depth }),
	};
}

function windowsProfileOverride(
	args: ParsedArgs,
	env: ClientEnv,
): string | undefined {
	const profile = stringFlag(args, "profile");
	if (!profile) return undefined;
	const windowsProfile = isWindowsPath(profile)
		? profile
		: wslToWindowsPath(path.resolve(env.cwd, profile));
	assertSafeProfileDir(windowsProfile);
	return windowsProfile;
}

export const WINDOWS_PHI_ERROR = (reason: string): string =>
	`pw open does not start the Windows browser while [pw] phi_sites lists a site or cannot be read. Reason: ${reason}. This browser cannot start with an empty page cache, so a page of a listed site that it stored before could still open. Next: open a browser in WSL (pw open --browser=chrome, or add --wsl-headed to see it), or use pw --ext.`;

function windowsPhiRead(deps: OpenDeps): { sites: readonly string[]; refusal?: undefined } | { refusal: string } {
	try {
		const sites = deps.phiSites();
		return sites.length > 0 ? { refusal: WINDOWS_PHI_ERROR("it lists a site") } : { sites };
	} catch (error) {
		const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
		return { refusal: WINDOWS_PHI_ERROR(reason.slice(0, 200)) };
	}
}

async function openWindows(
	args: ParsedArgs,
	env: ClientEnv,
	browser: BrowserName,
	deps: OpenDeps,
): Promise<number> {
	if (!isWindowsBrowser(browser)) throw new UsageError(WINDOWS_ONLY_MESSAGE);
	const phi = windowsPhiRead(deps);
	if (phi.refusal !== undefined) {
		env.err(`### Error\n${phi.refusal}`);
		return 1;
	}
	if (args.flags["scratch"] === true)
		throw new UsageError("--windows does not support --scratch");
	const profileOverride = windowsProfileOverride(args, env);
	const seed = readSeed(args, env);

	const key = sessionKey({ name: args.session, scratch: false });
	const refused = await releaseKey(
		{ key, scratch: false },
		env,
		deps.closeWindowsBrowser,
	);
	if (refused !== null) return refused;
	const base = baseSpec(args, env, key, false);

	const launchSites = phi.sites;
	let windows: Awaited<ReturnType<OpenDeps["startWindowsBrowser"]>>;
	try {
		const profileDir =
			profileOverride ?? (await deps.windowsProfileDir(args.session));
		windows = await deps.startWindowsBrowser({
			browser,
			profileDir,
			headless: args.flags["headless"] === true,
			phiSites: launchSites,
		});
	} catch (error) {
		env.err(
			`### Error\n${error instanceof Error ? error.message : String(error)}`,
		);
		return 1;
	}

	const spec: LaunchSpec = {
		...base,
		mode: "cdp",
		browser: windows.browser,
		profileDir: windows.profileDir,
		cdpUrl: windows.cdpUrl,
		winPid: windows.winPid,
		launchSites,
	};
	return launchSeeded(spec, args.positionals[0], env, seed, deps, () =>
		deps.closeWindowsBrowser(windows.profileDir),
	);
}

function refuseBloodFlags(args: ParsedArgs): void {
	if (stringFlag(args, "profile") !== undefined)
		throw new UsageError("--browser=blood does not take --profile: dg puts no profile into Blood Browser.");
	if (stringFlag(args, "from") !== undefined)
		throw new UsageError("--browser=blood does not take --from: dg puts no saved login into Blood Browser.");
	if (args.flags["wsl-headed"] === true)
		throw new UsageError("--browser=blood does not take --wsl-headed: Blood Browser has no window.");
}

function listedSites(deps: OpenDeps): number {
	try {
		return deps.phiSites().length;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

async function openBlood(
	args: ParsedArgs,
	env: ClientEnv,
	deps: OpenDeps,
	picked: boolean,
): Promise<number> {
	if (!picked) {
		(deps.resolveBlood ?? resolveBlood)();
		if (listedSites(deps) !== 0) {
			env.err(BLOOD_START_ERROR);
			return 1;
		}
		if (args.flags["headless"] !== true) env.err(BLOOD_NO_WINDOW_NOTICE);
	}
	const key = sessionKey({ name: args.session, scratch: true });
	const refused = await releaseKey({ key, scratch: true }, env, deps.closeWindowsBrowser);
	if (refused !== null) return refused;
	const spec: LaunchSpec = {
		...baseSpec(args, env, key, true),
		headless: true,
		mode: "local",
		browser: "blood",
		profileDir: null,
		...(picked ? { fallback: true as const } : {}),
	};
	return deps.startDaemon(spec, args.positionals[0], env);
}

function localTarget(
	args: ParsedArgs,
	env: ClientEnv,
	deps: OpenDeps,
): Pick<LaunchSpec, "browser" | "executablePath"> {
	if (stringFlag(args, "browser") === undefined)
		return launchTarget(deps.pickLaunch());
	const browser = parseBrowser(args);
	if (browser === "chrome" || browser === "msedge") {
		if (deps.channelPresent(browser)) return { browser };
		const target = launchTarget(deps.pickLaunch());
		env.err(
			`${browser} not found, using ${target.executablePath ?? target.browser}`,
		);
		return target;
	}
	if (browser !== "chromium") return { browser };
	const executablePath = deps.chromiumExecutable();
	if (!executablePath) throw new BrowserMissingError();
	return { browser, executablePath };
}

export async function runOpen(
	args: ParsedArgs,
	env: ClientEnv,
	deps: OpenDeps = DEFAULT_DEPS,
): Promise<number> {
	let headless = args.flags["headless"] === true;
	if (args.flags["windows"] === true)
		return openWindows(args, env, parseBrowser(args), deps);
	if (stringFlag(args, "browser") === "blood") {
		refuseBloodFlags(args);
		return openBlood(args, env, deps, false);
	}
	if (deps.isWSL()) {
		const plan = wslPlan(
			args.flags,
			args.flags["scratch"] !== true && deps.windowsBrowserPresent(),
		);
		if (plan.mode === "windows")
			return openWindows(args, env, parseBrowser(args), deps);
		if (plan.warning) env.err(plan.warning);
		headless = plan.headless;
	}
	const blood = pickBlood(args, headless, {
		env: process.env,
		bloodEnabled: deps.bloodEnabled ?? (() => bloodEnabled()),
		phiSites: deps.phiSites,
		resolveBlood: deps.resolveBlood ?? (() => resolveBlood()),
	});
	if (blood) return openBlood(args, env, deps, true);
	const sites = deps.phiSites();
	const target = localTarget(args, env, deps);
	if (sites.length > 0 && !blocksSites(target.browser)) {
		env.err(`### Error\n${NO_BLOCK_ENGINE_ERROR}`);
		return 1;
	}
	const seed = readSeed(args, env);

	const scratch = args.flags["scratch"] === true;
	const key = sessionKey({ name: args.session, scratch });
	const refused = await releaseKey(
		{ key, scratch },
		env,
		deps.closeWindowsBrowser,
	);
	if (refused !== null) return refused;

	const profileDir = scratch
		? null
		: path.resolve(
				env.cwd,
				stringFlag(args, "profile") ?? defaultProfileDir(args.session),
			);
	if (profileDir) ensurePrivateDir(profileDir);
	const spec: LaunchSpec = {
		...baseSpec(args, env, key, scratch),
		headless,
		mode: "local",
		profileDir,
		...target,
	};
	return launchSeeded(spec, args.positionals[0], env, seed, deps);
}

const open: ClientHandler = (args, env) => runOpen(args, env);

export default open;
