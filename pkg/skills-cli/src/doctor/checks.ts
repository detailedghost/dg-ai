import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { legacyExtensionDirs } from "../utils/extension-files";
import {
	createCredentialClient,
	EXIT_KEYCHAIN_UNREACHABLE,
	isDaemonLive,
	readDaemonStartFailure,
	readDgTomlFor,
	readPidFile,
	readSessionFiles,
	sha256File,
	SessionResolutionError,
	sessionsForCwd,
	skillsInstallDest,
} from "@dg/common/node";
import { DgCliError, EXIT_PROTOCOL_MISMATCH, describeError } from "@dg/common";
import { findNoticeTool, noticeTool } from "@dg/common/node";
import {
	allowRuleFor,
	connectedExtensionVersion,
	CLI_PATH,
	hasLegacyAllowRule,
	LEGACY_CLI_PATH,
	hasAllowRule,
	installedPlugins,
	isOlder,
	readAllowRules,
	toolVersion,
	unslopInstalled,
	whichBinary,
} from "./probes";
import {
	type CheckResult,
	type DoctorCheck,
	type DoctorContext,
	fail,
	ok,
	warn,
} from "./types";

type ToolInstall = Partial<Record<NodeJS.Platform | "any", string>>;

const INSTALL_TOOL: Record<string, ToolInstall> = {
	git: {
		linux: "sudo apt-get install -y git",
		darwin: "brew install git",
		win32: "winget install Git.Git",
	},
	gh: {
		linux: "sudo apt-get install -y gh",
		darwin: "brew install gh",
		win32: "winget install GitHub.cli",
	},
	glab: {
		linux: "brew install glab",
		darwin: "brew install glab",
		win32: "winget install GLab.GLab",
	},
	bun: {
		linux: "curl -fsSL https://bun.sh/install | bash",
		darwin: "curl -fsSL https://bun.sh/install | bash",
		win32: 'powershell -c "irm bun.sh/install.ps1 | iex"',
	},
	claude: { any: "npm install -g @anthropic-ai/claude-code" },
	codex: { any: "npm install -g @openai/codex" },
	copilot: { any: "npm install -g @github/copilot" },
	"wl-paste": { linux: "sudo apt-get install -y wl-clipboard" },
	"wl-copy": { linux: "sudo apt-get install -y wl-clipboard" },
	xclip: { linux: "sudo apt-get install -y xclip" },
};

export const PLUGIN_INSTALL = "claude plugin install dg@detailedghost";
export const PLUGIN_UPDATE = `${CLI_PATH} update`;
const DAEMON_START = "dg agent start";

export function keychainFix(platform: NodeJS.Platform = process.platform): string {
	const unlock =
		platform === "linux"
			? "unlock the wallet or start ksecretd (or another org.freedesktop.secrets provider)"
			: platform === "darwin"
				? "unlock the login keychain"
				: "sign in as the Windows user that made the dg key";
	return `${unlock}, then run dg daemon autostart install`;
}
const LOAD_EXTENSION = "open the browser with the DeeGee extension loaded; it links to the daemon on its own";

export interface ToolSpec {
	tool: string;
	min?: string;
}

function installHint(tool: string, platform: NodeJS.Platform): string | null {
	const entry = INSTALL_TOOL[tool];
	return entry?.[platform] ?? entry?.any ?? null;
}

function noHint(tool: string): string {
	return `install ${tool} for this platform and put it on PATH`;
}

export function installCommand(
	tool: string,
	platform: NodeJS.Platform = process.platform,
): string {
	return installHint(tool, platform) ?? noHint(tool);
}

export function upgradeCommand(
	tool: string,
	platform: NodeJS.Platform = process.platform,
): string {
	const install = installHint(tool, platform);
	if (!install) return noHint(tool);
	return install
		.replace("sudo apt-get install -y ", "sudo apt-get install --only-upgrade -y ")
		.replace("brew install ", "brew upgrade ")
		.replace("winget install ", "winget upgrade ");
}

export function isCliOnly(ctx: DoctorContext): boolean {
	try {
		return readDgTomlFor(ctx.paths, { env: ctx.env, homeDir: ctx.home }).install.cli_only;
	} catch {
		return false;
	}
}

/** Warns when a file that moved into config.toml changed after the move, since dg no longer reads it. */
export const migratedSourcesCheck: DoctorCheck = {
	id: "migrated-sources",
	run: (ctx) => {
		if (!existsSync(ctx.paths.configTomlPath)) return ok("no config.toml yet; nothing has moved");
		let migrated: Record<string, string>;
		try {
			migrated = readDgTomlFor(ctx.paths, { env: ctx.env, homeDir: ctx.home }).meta.migrated;
		} catch (error) {
			return fail(describeError(error), "dg config edit");
		}
		const changed = Object.entries(migrated)
			.filter(([path, sum]) => existsSync(path) && sha256File(path) !== sum)
			.map(([path]) => path);
		if (!changed.length) return ok("no moved config file changed after the move");
		return warn(
			`${changed.join(", ")} changed after the move into config.toml, and dg no longer reads ${changed.length === 1 ? "it" : "them"}`,
			"dg config edit",
		);
	},
};

export function bootstrapCommand(
	ctx: DoctorContext,
	platform: NodeJS.Platform = process.platform,
): string {
	const base = "https://github.com/detailedghost/dg-ai/releases/latest/download";
	const cliOnly = isCliOnly(ctx);
	if (platform === "win32") {
		if (!cliOnly) return `irm ${base}/bootstrap.ps1 | iex`;
		return `& ([scriptblock]::Create((irm ${base}/bootstrap.ps1))) -CliOnly`;
	}
	const script = `curl -fsSL ${base}/bootstrap.sh | sh`;
	return cliOnly ? `${script} -s -- --cli-only` : script;
}

interface ToolProbe {
	spec: ToolSpec;
	version: string | null;
}

function probeTool(spec: ToolSpec, ctx: DoctorContext): ToolProbe | null {
	return ctx.memo(`tool:${spec.tool}`, () => {
		const binary = whichBinary(spec.tool, ctx.env);
		if (!binary) return null;
		return { spec, version: toolVersion(binary) };
	});
}

function describeTool(probe: ToolProbe, min?: string): string {
	const version = probe.version ?? "unknown version";
	return `${probe.spec.tool} ${version}${min ? ` (needs ${min} or newer)` : ""}`;
}

export function toolCheck(
	spec: ToolSpec,
	options: { required: boolean; why: string; installFix?: string },
): DoctorCheck {
	const level = options.required ? fail : warn;
	return {
		id: `tool-${spec.tool}`,
		run(ctx) {
			const probe = probeTool(spec, ctx);
			if (!probe)
				return level(
					`${spec.tool} was not found on PATH; ${options.why}`,
					options.installFix ?? installCommand(spec.tool),
				);
			if (spec.min && probe.version === null)
				return warn(
					`${spec.tool} is installed but its version could not be read`,
					`${spec.tool} --version`,
				);
			if (spec.min && probe.version && isOlder(probe.version, spec.min))
				return level(
					`${spec.tool} ${probe.version} is older than ${spec.min}; ${options.why}`,
					upgradeCommand(spec.tool),
				);
			return ok(describeTool(probe, spec.min));
		},
	};
}

/** Warns when the desktop notice tool of this platform is missing. */
export function noticeToolCheck(why: string, find: typeof findNoticeTool = findNoticeTool): DoctorCheck {
	return {
		id: "tool-notice",
		run(ctx) {
			const tool = noticeTool();
			if (!tool) return warn(why);
			const fallback = find(tool, () => null);
			if (fallback && !probeTool({ tool }, ctx)) return ok(fallback);
			return anyToolCheck("tool-notice", [{ tool }], { required: false, why }).run(ctx);
		},
	};
}

export function anyToolCheck(
	id: string,
	specs: ToolSpec[],
	options: { required: boolean; why: string },
): DoctorCheck {
	const level = options.required ? fail : warn;
	const names = specs.map((spec) => spec.tool).join(" or ");
	return {
		id,
		run(ctx) {
			const tooOld: string[] = [];
			const found = specs.flatMap((spec) => {
				const probe = probeTool(spec, ctx);
				if (!probe) return [];
				if (spec.min && probe.version && isOlder(probe.version, spec.min)) {
					tooOld.push(spec.tool);
					return [];
				}
				return [describeTool(probe, spec.min)];
			});
			if (found.length > 0) return ok(found.join(", "));
			const first = specs[0]?.tool ?? "";
			if (tooOld.length > 0)
				return level(
					`${tooOld.join(" and ")} too old; ${options.why}`,
					upgradeCommand(tooOld[0] ?? first),
				);
			return level(
				`none of ${names} was found; ${options.why}`,
				installCommand(first),
			);
		},
	};
}

export const gitCheck = (min?: string): DoctorCheck =>
	toolCheck({ tool: "git", min }, { required: true, why: "this command runs git" });

export const vcsCliCheck = (required = true): DoctorCheck =>
	anyToolCheck("tool-vcs-cli", [{ tool: "gh" }, { tool: "glab" }], {
		required,
		why: "this command talks to GitHub or GitLab",
	});

export function skillFilesCheck(skills: string[]): DoctorCheck {
	return {
		id: "skill-files",
		run(ctx) {
			const plugins = installedPlugins(ctx.home);
			const roots = [
				...plugins.map((plugin) => plugin.skillsDir),
				skillsInstallDest(ctx.env, ctx.home),
			];
			const missing = skills.filter(
				(skill) => !roots.some((root) => existsSync(join(root, skill, "SKILL.md"))),
			);
			if (missing.length === 0) return ok(`skill files found for ${skills.join(", ")}`);
			return fail(
				`skill files missing for ${missing.join(", ")}`,
				plugins.length > 0 ? PLUGIN_UPDATE : PLUGIN_INSTALL,
			);
		},
	};
}

export function allowRuleCheck(sub: string): DoctorCheck {
	return {
		id: "allow-rule",
		run(ctx) {
			const rule = allowRuleFor(sub);
			const allowed = readAllowRules(ctx.home);
			if ("error" in allowed)
				return warn(
					`cannot read ~/.claude/settings.json: ${allowed.error}`,
					"jq . ~/.claude/settings.json",
				);
			if (hasAllowRule(allowed.rules, sub))
				return ok(`allow rule present for ${CLI_PATH} ${sub}`);
			if (hasLegacyAllowRule(allowed.rules, sub))
				return warn(
					`~/.claude/settings.json has only the old ${LEGACY_CLI_PATH} allow rule for ${sub}; skills now call ${CLI_PATH}`,
					rule,
				);
			return warn(
				`~/.claude/settings.json has no allow rule for ${CLI_PATH} ${sub}, so Claude asks before each call`,
				rule,
			);
		},
	};
}

export function noAllowRuleCheck(sub: string): DoctorCheck {
	return {
		id: `no-${sub}-allow-rule`,
		run(ctx) {
			const allowed = readAllowRules(ctx.home);
			if ("error" in allowed)
				return warn(
					`cannot read ~/.claude/settings.json: ${allowed.error}`,
					"jq . ~/.claude/settings.json",
				);
			if (hasAllowRule(allowed.rules, sub))
				return warn(
					`~/.claude/settings.json allows ${CLI_PATH} ${sub}, so Claude runs arbitrary page code without asking`,
					`remove ${allowRuleFor(sub)}, Bash(${CLI_PATH}:*), Bash and Bash(*) from permissions.allow in ~/.claude/settings.json`,
				);
			return ok(`no allow rule covers ${CLI_PATH} ${sub}, so Claude asks before each call`);
		},
	};
}

type CredentialNames =
	| { names: string[] }
	| { error: string; fix?: string };

function credentialListFailure(error: unknown): { error: string; fix?: string } {
	const message = describeError(error);
	if (error instanceof SessionResolutionError) return { error: message, fix: DAEMON_START };
	if (error instanceof DgCliError && error.exitCode === EXIT_PROTOCOL_MISMATCH)
		return { error: message, fix: `${CLI_PATH} install` };
	return { error: message };
}

function keychainSymptom(message: string): boolean {
	if (message.includes("keychain is locked or not running")) return true;
	if (message.includes("keychain service is unreachable or locked")) return true;
	return message.includes("OS keychain holds the age identity but cannot be reached");
}

function stoppedDaemon(ctx: DoctorContext): { detail: string; fix: string } | undefined {
	const recorded = readDaemonStartFailure(ctx.paths);
	if (!recorded) return undefined;
	if (recorded.exitCode !== EXIT_KEYCHAIN_UNREACHABLE && !keychainSymptom(recorded.message))
		return undefined;
	const reason = keychainSymptom(recorded.message)
		? recorded.message
		: "the keychain is locked or not running";
	return {
		detail: `dg daemon is not running: the keychain is locked or not running (${reason})`,
		fix: keychainFix(),
	};
}

function storedCredentialNames(ctx: DoctorContext): Promise<CredentialNames> {
	return ctx.memo("credential-names", async () => {
		const handle = readPidFile(ctx.paths);
		if (!handle || !(await ctx.memo("daemon-live", () => isDaemonLive(handle)))) {
			const stopped = stoppedDaemon(ctx);
			if (stopped) return { error: stopped.detail, fix: stopped.fix };
			return { error: handle ? "dg daemon is not answering" : "dg daemon is not running", fix: DAEMON_START };
		}
		const client = createCredentialClient({ paths: ctx.paths, env: ctx.env });
		try {
			return { names: (await client.list()).map((entry) => entry.name) };
		} catch (error) {
			return credentialListFailure(error);
		} finally {
			client.close();
		}
	});
}

export const credentialStoreCheck: DoctorCheck = {
	id: "credential-store",
	async run(ctx) {
		const stored = await storedCredentialNames(ctx);
		if ("error" in stored)
			return warn(`cannot list credentials: ${stored.error}`, stored.fix);
		return ok(`credential store lists ${stored.names.length} credential(s)`);
	},
};

export const sessionCheck: DoctorCheck = {
	id: "session",
	run(ctx) {
		const records = readSessionFiles(ctx.paths.sessionsDir);
		const pinned = ctx.env.DG_SESSION_ID;
		if (pinned)
			return records.some((record) => record.sessionId === pinned || record.friendlyName === pinned)
				? ok("the DG_SESSION_ID session is live")
				: warn("the DG_SESSION_ID session is not live", DAEMON_START);
		const matches = sessionsForCwd(records);
		if (matches.length === 1) return ok("one live session matches this directory");
		if (matches.length === 0)
			return warn("no live session is registered for this directory", DAEMON_START);
		return warn(
			`${matches.length} sessions match this directory`,
			"pass --session <id> or set DG_SESSION_ID",
		);
	},
};

export const daemonCheck: DoctorCheck = {
	id: "daemon",
	async run(ctx): Promise<CheckResult> {
		const handle = readPidFile(ctx.paths);
		const stopped = stoppedDaemon(ctx);
		if (!handle)
			return fail(stopped?.detail ?? "dg daemon is not running", stopped?.fix ?? DAEMON_START);
		const live = await ctx.memo("daemon-live", () => isDaemonLive(handle));
		if (live) return ok(`dg daemon answers on port ${handle.port}`);
		if (stopped) return fail(stopped.detail, stopped.fix);
		return fail(`dg daemon is not answering on port ${handle.port}`, DAEMON_START);
	},
};

function pinnedOrigin(ctx: DoctorContext): string | null {
	try {
		const config: unknown = JSON.parse(readFileSync(ctx.paths.daemonConfigPath, "utf8"));
		const pinned = (config as { pinnedOrigin?: unknown } | null)?.pinnedOrigin;
		return typeof pinned === "string" && pinned.length > 0 ? pinned : null;
	} catch {
		return null;
	}
}

export const pairingCheck: DoctorCheck = {
	id: "extension-paired",
	async run(ctx) {
		const origin = pinnedOrigin(ctx);
		if (origin) {
			const handle = readPidFile(ctx.paths);
			const live =
				handle && (await ctx.memo("daemon-live", () => isDaemonLive(handle)));
			const version =
				handle && live
					? await ctx.memo("connected-extension-version", () =>
							connectedExtensionVersion(handle),
						)
					: null;
			return version
				? ok(`paired with ${origin} and connected (extension v${version})`)
				: warn(
						`paired, not responding: ${origin} is pinned but the extension has not contacted the daemon; load or reload it in the browser`,
						"open chrome://extensions and reload dg-ai-extension",
					);
		}
		return warn(
			"no extension has connected to the daemon yet; open the extension to check",
			LOAD_EXTENSION,
		);
	},
};

function unlessCliOnly(check: DoctorCheck): DoctorCheck {
	return {
		id: check.id,
		run: (ctx) =>
			isCliOnly(ctx)
				? warn(
						"skipped: this CLI-only install has no daemon or extension",
						`${CLI_PATH} install`,
					)
				: check.run(ctx),
	};
}

export const cliOnlyCheck: DoctorCheck = {
	id: "extension-installed",
	run(ctx) {
		const legacy = ctx.memo("legacy-extension-dirs", () =>
			legacyExtensionDirs(ctx.extensionDgDirs?.() ?? [ctx.paths.legacyHome]),
		);
		if (legacy.length > 0)
			return warn(
				`the retired dg-ai-browser-batch extension is still on disk (${legacy.join(", ")}), so two extensions may load`,
				`${CLI_PATH} install`,
			);
		return isCliOnly(ctx)
			? warn(
					"this is a CLI-only install, so extension features are off",
					`${CLI_PATH} install`,
				)
			: ok("the extension is part of this install");
	},
};

export const extensionChecks: DoctorCheck[] = [
	cliOnlyCheck,
	unlessCliOnly(daemonCheck),
	unlessCliOnly(pairingCheck),
];

export function extOnly(check: DoctorCheck): DoctorCheck {
	return {
		id: check.id,
		async run(ctx) {
			const result = await check.run(ctx);
			if (result.status !== "fail" && result.status !== "warn") return result;
			if (result.detail.includes("keychain is locked or not running")) return result;
			return { status: "info", detail: `--ext only: ${result.detail}` };
		},
	};
}

export const extOnlyChecks = extensionChecks.map(extOnly);

/** Keeps the daemon check for a local-default command whose extension and pairing are needed only with --ext. */
export const localDaemonChecks: DoctorCheck[] = [
	extOnly(cliOnlyCheck),
	unlessCliOnly(daemonCheck),
	extOnly(unlessCliOnly(pairingCheck)),
];

export const unslopCheck: DoctorCheck = {
	id: "unslop",
	run(ctx) {
		return unslopInstalled(ctx.home)
			? ok("unslop is installed")
			: warn(
					"unslop is not installed, so polish skips its prose pass",
					"dg install --with-recommended",
				);
	},
};
