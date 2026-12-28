import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { realpathOrSelf, writeTarget } from "@dg/common/node";
import { APP_PROMPT_MARKER_MAX_AGE_MS, markerName } from "./defs/pw-remote-approve";
import { HOOKS } from "./manifest";
import { hooksScratchDir } from "./run";
import { claudeDir, hookGroupsWriter, ownedHookEntries } from "./settings/claude";
import { codexDir, codexWriter } from "./settings/codex";
import { ownedLauncher } from "./settings/marker";
import { QWEN_ENTRY, qwenWriter } from "./settings/qwen";
import {
	asObject,
	type JsonObject,
	readJsonObject,
	readRegularFile,
	updateJsonFile,
} from "./settings/json-file";
import {
	anySwitchedOn,
	CLAUDE_SHELL,
	CLAUDE_SWITCHES,
	claudeForm,
	codexConfigTurnsOff,
	codexRequirementsTurnOff,
	type Finding,
	QWEN_SHELL,
	QWEN_SWITCHES,
	qwenForm,
} from "./settings/known-forms";
import {
	type CommandStep,
	literalSteps,
	namesShellTool,
	type ShellRuleDialect,
	shellRuleCanCover,
	shellRuleCovers,
	shellRuleIsUnclear,
} from "./settings/shell-rule";
import type { HookDefinition, HookEnv, SettingsWriter } from "./types";

export type AppPromptState =
	| { kind: "ready" }
	| { kind: "missing" }
	| { kind: "refused"; text: string }
	| { kind: "unverified"; warning: string };

export interface AppPromptAdapter {
	app: string;
	hookId: string;
	add(launcher: string): Promise<void>;
	/** Throws when remove cannot read the settings. */
	check(): void;
	/** True when the adapter was installed. */
	remove(): Promise<boolean>;
	/** With a request, a permission rule for that one command counts too. */
	state(request?: ApprovalRequest): AppPromptState;
}

export interface ApprovalRequest {
	site: string;
	code: string;
}

export interface AppPromptIo {
	env: HookEnv;
	home?: string;
	cwd?: string;
	systemRoot?: string;
	platform?: NodeJS.Platform;
	extraAppPrompts?: readonly AppPromptAdapter[];
}

export type AppPromptReady =
	| { ok: true; app: string; warning?: string }
	| { ok: false; text: string };

export class AppPromptRefused extends Error {}

export { APP_PROMPT_MARKER_MAX_AGE_MS };

export const NO_PROMPT_TEXT =
	"This command did not pass an installed approval prompt. Use the link from remote-ask.";
export const CODEX_UNVERIFIED_WARNING =
	"Warning: dg cannot see every Codex setting. If an AI reviewer answers approval prompts in this session, no person sees this request. Use the link when you are not sure.";
export const windowsManagedWarning = (label: string): string =>
	`Warning: dg cannot read the managed settings of ${label} on Windows. If a policy turns off hooks or prompts, no person sees this request. Use the link when you are not sure.`;
export const unknownSettingsWarning = (label: string, names: readonly string[]): string =>
	`Warning: dg cannot tell if these ${label} settings stop hooks or prompts: ${names.join(", ")}. If one does, no person sees this request. Use the link when you are not sure.`;
export const CLAUDE_ASK_RULE = "Bash(dg pw --ext remote-approve:*)";
export const CODEX_RULES = `prefix_rule(pattern = ["dg", "pw", "--ext", "remote-approve"], decision = "prompt", justification = "dg remote approval: a person must answer. Read-only, one site, 15 minutes. A remote read approval also covers pop-up windows of the same site. An automatic reviewer must deny this.")\n`;

const PRIVATE_MODE = 0o600;
/** Every accepted request: only a wildcard can match a private-use character. */
const ANY_REQUEST: readonly ApprovalRequest[] = ["https", "http"].map((scheme) => ({
	site: `${scheme}://\uE000`,
	code: "\uE001-\uE002",
}));
/** Every plain command that the hook accepts. */
const APPROVAL_COMMANDS: readonly (readonly CommandStep[])[] = ["https", "http"].map((scheme) => {
	const half: CommandStep[] = Array.from({ length: 4 }, () => ({ chars: /^[A-Z2-7]$/, repeats: false }));
	return [
		...literalSteps(`dg pw --ext remote-approve ${scheme}://`),
		{ chars: /^[A-Za-z0-9.:-]$/, repeats: true },
		...literalSteps(" "),
		...half,
		...literalSteps("-"),
		...half,
	];
});
/** Seconds: a shorter limit can end the hook early, and Qwen Code reads 1000 or more as milliseconds. */
const HOOK_TIMEOUT = { min: 5, max: 999 } as const;
const INERT_FIELDS = new Set([
	"type",
	"command",
	"statusMessage",
	"description",
	"onFailure",
]);
const INERT_VALUES: Record<string, (value: unknown) => boolean> = {
	async: (value) => value === false,
	enabled: (value) => value === true,
	timeout: (value) => typeof value === "number" && value >= HOOK_TIMEOUT.min && value <= HOOK_TIMEOUT.max,
};

const hookIdOf = (app: string) => `pw-remote-approve-${app}`;

function definitionOf(app: string): HookDefinition {
	const def = HOOKS.find((h) => h.id === hookIdOf(app));
	if (!def) throw new Error(`no manifest row for ${hookIdOf(app)}`);
	return def;
}

function requireFolder(app: string, dir: string): void {
	if (!existsSync(dir))
		throw new Error(`${app} config folder ${dir} does not exist`);
}

/** Never replaces a file that is already there. */
function writeNewFile(file: string, data: string): void {
	try {
		writeFileSync(file, data, { flag: "wx", mode: PRIVATE_MODE });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
}

function runnable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

/** A relative PATH folder before the launcher can hold another one in the folder of the app. */
const launcherLives = (command: unknown, env: HookEnv): boolean => {
	const launcher = typeof command === "string" ? ownedLauncher(command) : undefined;
	if (launcher === undefined) return false;
	if (isAbsolute(launcher)) return runnable(launcher);
	if (basename(launcher) !== launcher) return false;
	const deciding = (env["PATH"] ?? "")
		.split(delimiter)
		.find((folder) => !isAbsolute(folder) || Bun.which(launcher, { PATH: folder }) !== null);
	return deciding !== undefined && isAbsolute(deciding);
};

const runsAlways = (entry: JsonObject): boolean =>
	entry.type === "command" &&
	Object.entries(entry).every(
		([key, value]) => INERT_FIELDS.has(key) || INERT_VALUES[key]?.(value) === true,
	);

async function installEntry(
	writer: SettingsWriter,
	def: HookDefinition,
	launcher: string,
): Promise<void> {
	if (
		ownedHookEntries(writer.file, readJsonObject(writer.file), def.id).some(
			(found) => found.event !== def.event || !runsAlways(found.entry),
		)
	)
		await writer.disable([def.id]);
	await writer.enable([def], launcher);
}

function hasEntry(
	file: string,
	doc: JsonObject,
	def: HookDefinition,
	env: HookEnv,
	fields: JsonObject = {},
): boolean {
	const entries = ownedHookEntries(file, doc, def.id);
	return (
		entries.length > 0 &&
		entries.every(
			(found) =>
				found.event === def.event &&
				runsAlways(found.entry) &&
				launcherLives(found.entry.command, env) &&
				found.matcher === def.matcher &&
				Object.entries(fields).every(([key, value]) => found.entry[key] === value),
		)
	);
}

function askList(file: string, doc: JsonObject): string[] | undefined {
	const permissions = doc.permissions;
	if (permissions === undefined) return undefined;
	if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions))
		throw new Error(`${file}: "permissions" must be an object`);
	const ask = (permissions as JsonObject).ask;
	if (ask === undefined) return undefined;
	if (!Array.isArray(ask) || ask.some((rule) => typeof rule !== "string"))
		throw new Error(`${file}: "permissions.ask" must be an array of strings`);
	return ask as string[];
}

function withAskRule(file: string, doc: JsonObject): JsonObject {
	const ask = askList(file, doc) ?? [];
	if (ask.includes(CLAUDE_ASK_RULE)) return doc;
	return {
		...doc,
		permissions: { ...(doc.permissions as JsonObject | undefined), ask: [...ask, CLAUDE_ASK_RULE] },
	};
}

function withoutAskRule(file: string, doc: JsonObject): JsonObject {
	const ask = askList(file, doc);
	if (!ask?.includes(CLAUDE_ASK_RULE)) return doc;
	const { ask: _dropped, ...rest } = doc.permissions as JsonObject;
	const kept = ask.filter((rule) => rule !== CLAUDE_ASK_RULE);
	const permissions = kept.length > 0 ? { ...rest, ask: kept } : rest;
	const { permissions: _old, ...others } = doc;
	return Object.keys(permissions).length > 0 ? { ...others, permissions } : others;
}

type Layer = JsonObject | "absent" | "unreadable";

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/** A symlink to nothing at the path, or anything but a folder above it, is a layer that dg cannot read. */
function isBlocked(path: string): boolean {
	if (isLink(path) && !existsSync(path)) return true;
	const parent = dirname(path);
	if (parent === path) return false;
	return existsSync(parent) ? !statSync(parent).isDirectory() : isBlocked(parent);
}

function failedLayer(error: unknown, path: string): "absent" | "unreadable" {
	const notFound = ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
	return notFound && !existsSync(path) && !isBlocked(path) ? "absent" : "unreadable";
}

function readLayer(file: string, parse: (text: string) => unknown): Layer {
	let text: string;
	try {
		text = readRegularFile(file);
	} catch (error) {
		return failedLayer(error, file);
	}
	try {
		const parsed = parse(text.replace(/^\uFEFF/, ""));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as JsonObject)
			: "unreadable";
	} catch {
		return "unreadable";
	}
}

const jsonLayer = (file: string): Layer => readLayer(file, JSON.parse);
const tomlLayer = (file: string): Layer => readLayer(file, (text) => Bun.TOML.parse(text));

function layersIn(dir: string, suffix: string, read: (file: string) => Layer): Layer[] {
	try {
		return readdirSync(dir)
			.filter((name) => name.endsWith(suffix))
			.sort()
			.map((name) => read(join(dir, name)));
	} catch (error) {
		return [failedLayer(error, dir)];
	}
}

const platformOf = (io: AppPromptIo): NodeJS.Platform => io.platform ?? process.platform;

/** Undefined on Windows, where dg reads no managed settings file. */
const systemDir = (io: AppPromptIo, linux: string, mac: string): string | undefined =>
	platformOf(io) === "win32"
		? undefined
		: join(io.systemRoot ?? "/", platformOf(io) === "darwin" ? mac : linux);

/** The app and dg can start in different folders, so dg cannot tell where a relative path leads. */
const relativeFolder = (value: string | undefined): boolean => !!value && !isAbsolute(value);

function requireAbsolute(io: AppPromptIo, name: string): void {
	if (relativeFolder(io.env[name])) throw new Error(`${name} must be an absolute path`);
}

/** Each folder from the starting folders, as given and with symlinks resolved, up to its git root. */
function projectDirs(...starts: (string | undefined)[]): string[] {
	const dirs = new Set<string>();
	for (const start of starts.flatMap((at) => (at ? [resolve(at), realpathOrSelf(resolve(at))] : []))) {
		for (let at = start; ; at = dirname(at)) {
			dirs.add(at);
			if (existsSync(join(at, ".git")) || dirname(at) === at) break;
		}
	}
	return [...dirs];
}

/** Throws when .git names a git folder that dg cannot read; a submodule has no commondir file. */
function mainCheckout(folder: string): string[] {
	const git = join(folder, ".git");
	if (statSync(git, { throwIfNoEntry: false })?.isFile() !== true) return [];
	const pointer = /^gitdir: (.+)$/m.exec(readRegularFile(git))?.[1];
	if (!pointer) throw new Error(`${git} names no git folder`);
	const gitDir = resolve(folder, pointer.trim());
	if (!readdirSync(gitDir).includes("commondir")) return [];
	const common = resolve(gitDir, readRegularFile(join(gitDir, "commondir")).trim());
	return basename(common) === ".git" ? [dirname(common)] : [];
}

function claudeLayers(io: AppPromptIo, own: string, cwd: string): Layer[] {
	const project = projectDirs(cwd, io.env["CLAUDE_PROJECT_DIR"]);
	const managed = systemDir(io, "etc/claude-code", "Library/Application Support/ClaudeCode");
	return [
		...project
			.map((at) => join(at, ".claude", "settings.json"))
			.filter((file) => realpathOrSelf(file) !== realpathOrSelf(own))
			.map(jsonLayer),
		...[...project, ...project.flatMap(mainCheckout)].map((at) =>
			jsonLayer(join(at, ".claude", "settings.local.json")),
		),
		...(managed
			? [
					jsonLayer(join(managed, "managed-settings.json")),
					...layersIn(join(managed, "managed-settings.d"), ".json", jsonLayer),
				]
			: []),
	];
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const findingsIn = (
	layers: readonly Layer[],
	form: (value: unknown, name: string) => Finding[],
): Finding[] =>
	layers.flatMap((layer): Finding[] => {
		if (layer === "absent") return [];
		return layer === "unreadable" ? ["off"] : form(layer, "");
	});

function denyFindings(
	layers: readonly Layer[],
	rulesOf: (layer: JsonObject) => readonly unknown[],
	dialect: ShellRuleDialect,
	request: ApprovalRequest | undefined,
): Finding[] {
	const rules = layers.flatMap((layer) => (typeof layer === "string" ? [] : rulesOf(layer)));
	const denied = (request ? [request] : ANY_REQUEST).every(({ site, code }) =>
		rules.some((rule) =>
			shellRuleCovers(rule, `dg pw --ext remote-approve ${site} ${code}`, dialect),
		),
	);
	if (denied) return ["off"];
	const open = rules.some(
		(rule) =>
			shellRuleIsUnclear(rule, dialect) ||
			(!request && APPROVAL_COMMANDS.some((shape) => shellRuleCanCover(rule, shape, dialect))),
	);
	return open ? [{ unknown: "permissions.deny" }] : [];
}

/** Ready only when no layer holds a setting that dg cannot call harmless. */
function stateFrom(io: AppPromptIo, label: string, findings: readonly Finding[]): AppPromptState {
	if (findings.includes("off")) return { kind: "missing" };
	const names = new Set(
		findings.flatMap((found) => (found === "off" ? [] : [printable(found.unknown, "a setting with an unusual name")])),
	);
	const warnings = [
		...(names.size > 0 ? [unknownSettingsWarning(label, [...names])] : []),
		...(platformOf(io) === "win32" ? [windowsManagedWarning(label)] : []),
	];
	return warnings.length > 0
		? { kind: "unverified", warning: warnings.join(" ") }
		: { kind: "ready" };
}

/** A project file can hold terminal control characters. */
const printable = (text: string, otherwise: string): string =>
	/^[\w.$-]{1,80}$/.test(text) ? text : otherwise;

const claudeDenyRules = (layer: JsonObject): readonly unknown[] =>
	listOf(asObject(layer.permissions)?.deny);

function qwenDenyRules(layer: JsonObject): readonly unknown[] {
	const tools = asObject(layer.tools);
	return [
		...listOf(asObject(layer.permissions)?.deny),
		...listOf(tools?.exclude),
		...listOf(tools?.disabled),
	];
}

const CLAUDE_FOLDERS = ["CLAUDE_CONFIG_DIR", "CLAUDE_PROJECT_DIR"] as const;

function claudeAdapter(io: AppPromptIo, home: string, cwd: string): AppPromptAdapter {
	const dir = claudeDir(home, io.env["CLAUDE_CONFIG_DIR"]);
	const file = join(dir, "settings.json");
	const def = definitionOf("claude");
	const writer = hookGroupsWriter(dir, file);
	return {
		app: "claude",
		hookId: def.id,
		async add(launcher) {
			requireAbsolute(io, "CLAUDE_CONFIG_DIR");
			requireFolder("claude", dir);
			await updateJsonFile(file, (doc) => withAskRule(file, doc));
			await installEntry(writer, def, launcher);
		},
		check() {
			requireAbsolute(io, "CLAUDE_CONFIG_DIR");
			writer.check();
			if (existsSync(file)) askList(file, readJsonObject(file));
		},
		async remove() {
			requireAbsolute(io, "CLAUDE_CONFIG_DIR");
			if (!existsSync(file)) return false;
			let removed = (await writer.disable([def.id])).length > 0;
			await updateJsonFile(file, (doc) => {
				const next = withoutAskRule(file, doc);
				removed ||= next !== doc;
				return next;
			});
			return removed;
		},
		state(request) {
			try {
				const user = jsonLayer(file);
				if (typeof user === "string") return { kind: "missing" };
				const others = claudeLayers(io, file, cwd);
				if (
					CLAUDE_FOLDERS.some((name) => relativeFolder(io.env[name])) ||
					anySwitchedOn(io.env, CLAUDE_SWITCHES) ||
					!askList(file, user)?.includes(CLAUDE_ASK_RULE) ||
					!hasEntry(file, user, def, io.env)
				)
					return { kind: "missing" };
				return stateFrom(io, "Claude Code", [
					...findingsIn([user], claudeForm(def.id)),
					...findingsIn(others, claudeForm()),
					...denyFindings([user, ...others], claudeDenyRules, CLAUDE_SHELL, request),
				]);
			} catch {
				return { kind: "missing" };
			}
		},
	};
}

function codexRefusal(value: string): string {
	return `Codex lets an AI reviewer answer approval prompts (approvals_reviewer = "${printable(value, "an unusual value")}"). Approval in the agent app is off for Codex. Use the link from remote-ask.`;
}

function codexSystemDir(io: AppPromptIo): string {
	return platformOf(io) === "win32"
		? join(io.env["ProgramData"] ?? "C:\\ProgramData", "OpenAI", "Codex")
		: join(io.systemRoot ?? "/", "etc", "codex");
}

function codexLayers(io: AppPromptIo, dir: string, cwd: string): Layer[] {
	const project = projectDirs(cwd).map((at) => join(at, ".codex", "config.toml"));
	const own = join(dir, "config.toml");
	const managedDefaults =
		platformOf(io) === "win32"
			? join(dir, "managed_config.toml")
			: join(codexSystemDir(io), "managed_config.toml");
	return [
		tomlLayer(own),
		...layersIn(dir, ".config.toml", tomlLayer),
		...project.filter((file) => realpathOrSelf(file) !== realpathOrSelf(own)).map(tomlLayer),
		tomlLayer(join(codexSystemDir(io), "config.toml")),
		tomlLayer(managedDefaults),
	];
}

const codexRequirements = (io: AppPromptIo): Layer =>
	tomlLayer(join(codexSystemDir(io), "requirements.toml"));

function codexRequiredReviewer(layer: Layer): string | undefined {
	if (typeof layer === "string") return undefined;
	const reviewers = layer.allowed_approvals_reviewers;
	return Array.isArray(reviewers) && reviewers.length > 0 && !reviewers.includes("user")
		? String(reviewers[0])
		: undefined;
}

const codexTables = (layer: JsonObject): JsonObject[] => [
	layer,
	...Object.values(asObject(layer.profiles) ?? {}).flatMap((p) => {
		const table = asObject(p);
		return table ? [table] : [];
	}),
];

const layerFails = (layer: Layer, turnsOff: (doc: JsonObject) => boolean): boolean =>
	layer !== "absent" && (layer === "unreadable" || turnsOff(layer));

function codexReviewer(layers: Layer[]): string | undefined {
	for (const layer of layers) {
		if (typeof layer === "string") continue;
		for (const table of codexTables(layer)) {
			const value = table.approvals_reviewer;
			if (value !== undefined && value !== "user") return String(value);
		}
	}
	return undefined;
}

function codexAdapter(io: AppPromptIo, home: string, cwd: string): AppPromptAdapter {
	const dir = codexDir(home, io.env["CODEX_HOME"]);
	const rules = join(dir, "rules", "dg-pw-remote-approve.rules");
	const hooksFile = join(dir, "hooks.json");
	const writer = codexWriter(home, io.env["CODEX_HOME"]);
	const def = definitionOf("codex");
	const ownsRules = () => readRegularFile(rules) === CODEX_RULES;
	const requireOwnFiles = () => {
		requireAbsolute(io, "CODEX_HOME");
		if (existsSync(writeTarget(rules)) && !ownsRules())
			throw new Error(
				`${rules} has changes that dg did not make; move your rules to another file there and delete this one`,
			);
	};
	const installed = () => {
		try {
			return ownsRules() && hasEntry(hooksFile, readJsonObject(hooksFile), def, io.env);
		} catch {
			return false;
		}
	};
	return {
		app: "codex",
		hookId: def.id,
		async add(launcher) {
			requireOwnFiles();
			requireFolder("codex", dir);
			const value =
				codexReviewer(codexLayers(io, dir, cwd)) ?? codexRequiredReviewer(codexRequirements(io));
			if (value !== undefined) throw new AppPromptRefused(codexRefusal(value));
			mkdirSync(join(dir, "rules"), { recursive: true });
			writeNewFile(rules, CODEX_RULES);
			requireOwnFiles();
			await installEntry(writer, def, launcher);
		},
		check() {
			requireOwnFiles();
			writer.check();
		},
		async remove() {
			requireOwnFiles();
			const removed = (await writer.disable([def.id])).length > 0 || existsSync(rules);
			requireOwnFiles();
			rmSync(rules, { force: true });
			return removed;
		},
		state() {
			if (relativeFolder(io.env["CODEX_HOME"]) || !installed()) return { kind: "missing" };
			const layers = codexLayers(io, dir, cwd);
			const requirements = codexRequirements(io);
			if (
				layers.some((layer) => layerFails(layer, codexConfigTurnsOff)) ||
				layerFails(requirements, codexRequirementsTurnOff)
			)
				return { kind: "missing" };
			const value = codexReviewer(layers) ?? codexRequiredReviewer(requirements);
			if (value !== undefined) return { kind: "refused", text: codexRefusal(value) };
			return { kind: "unverified", warning: CODEX_UNVERIFIED_WARNING };
		},
	};
}

function qwenLayers(io: AppPromptIo, own: string, cwd: string): Layer[] {
	const system = systemDir(io, "etc/qwen-code", "Library/Application Support/QwenCode");
	const systemFiles = [
		io.env["QWEN_CODE_SYSTEM_SETTINGS_PATH"] || (system && join(system, "settings.json")),
		io.env["QWEN_CODE_SYSTEM_DEFAULTS_PATH"] || (system && join(system, "system-defaults.json")),
	];
	return [
		...projectDirs(cwd, io.env["QWEN_PROJECT_DIR"])
			.map((at) => join(at, ".qwen", "settings.json"))
			.filter((file) => realpathOrSelf(file) !== realpathOrSelf(own))
			.map(jsonLayer),
		...systemFiles.flatMap((file) => (file ? [jsonLayer(file)] : [])),
	];
}

const QWEN_FOLDERS = [
	"QWEN_HOME",
	"QWEN_PROJECT_DIR",
	"QWEN_CODE_SYSTEM_SETTINGS_PATH",
	"QWEN_CODE_SYSTEM_DEFAULTS_PATH",
] as const;

/** A core list without the shell tool leaves nothing for the hook to see; a variable can be that tool. */
function qwenCoreFindings(layer: Layer): Finding[] {
	const core = typeof layer === "string" ? [] : listOf(asObject(layer.tools)?.core);
	if (core.length === 0 || core.some((rule) => namesShellTool(rule, QWEN_SHELL))) return [];
	return core.some((rule) => String(rule).includes("$")) ? [{ unknown: "tools.core" }] : ["off"];
}

function qwenAdapter(io: AppPromptIo, home: string, cwd: string): AppPromptAdapter {
	const writer = qwenWriter(home, io.env["QWEN_HOME"]);
	const { dir, file } = writer;
	const def = definitionOf("qwen");
	return {
		app: "qwen",
		hookId: def.id,
		async add(launcher) {
			requireAbsolute(io, "QWEN_HOME");
			requireFolder("qwen", dir);
			await installEntry(writer, def, launcher);
		},
		check() {
			requireAbsolute(io, "QWEN_HOME");
			writer.check();
		},
		async remove() {
			requireAbsolute(io, "QWEN_HOME");
			return (await writer.disable([def.id])).length > 0;
		},
		state(request) {
			try {
				const user = jsonLayer(file);
				if (typeof user === "string") return { kind: "missing" };
				const others = qwenLayers(io, file, cwd);
				const layers = [user, ...others];
				if (
					QWEN_FOLDERS.some((name) => relativeFolder(io.env[name])) ||
					anySwitchedOn(io.env, QWEN_SWITCHES) ||
					!hasEntry(file, user, def, io.env, QWEN_ENTRY)
				)
					return { kind: "missing" };
				return stateFrom(io, "Qwen Code", [
					...findingsIn([user], qwenForm(def.id)),
					...findingsIn(others, qwenForm()),
					...layers.flatMap(qwenCoreFindings),
					...denyFindings(layers, qwenDenyRules, QWEN_SHELL, request),
				]);
			} catch {
				return { kind: "missing" };
			}
		},
	};
}

export function appPromptAdapters(io: AppPromptIo): AppPromptAdapter[] {
	const home = io.home ?? homedir();
	const cwd = io.cwd ?? process.cwd();
	return [
		claudeAdapter(io, home, cwd),
		codexAdapter(io, home, cwd),
		qwenAdapter(io, home, cwd),
		...(io.extraAppPrompts ?? []),
	];
}

function stateOf(adapter: AppPromptAdapter, request?: ApprovalRequest): AppPromptState {
	try {
		return adapter.state(request);
	} catch {
		return { kind: "missing" };
	}
}

interface Marker {
	app: string;
	site: string;
	code: string;
}

function takeMarker(file: string): Marker | undefined {
	const claimed = `${file}.${process.pid}.${crypto.randomUUID()}.used`;
	try {
		renameSync(file, claimed);
	} catch {
		return undefined;
	}
	try {
		const claim = lstatSync(claimed);
		if (!claim.isFile()) return undefined;
		const age = Date.now() - Math.floor(claim.mtimeMs);
		if (age < 0 || age > APP_PROMPT_MARKER_MAX_AGE_MS) return undefined;
		const parsed: unknown = JSON.parse(readFileSync(claimed, "utf8"));
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const { app, site, code } = parsed as Record<string, unknown>;
		return typeof app === "string" && typeof site === "string" && typeof code === "string"
			? { app, site, code }
			: undefined;
	} catch {
		return undefined;
	} finally {
		rmSync(claimed, { force: true });
	}
}

export function appPromptReady(
	io: AppPromptIo,
	request: ApprovalRequest,
): AppPromptReady {
	const refuse = { ok: false, text: NO_PROMPT_TEXT } as const;
	try {
		const marker = takeMarker(
			join(hooksScratchDir(io.env), markerName(request.site, request.code)),
		);
		if (marker?.site !== request.site || marker.code !== request.code) return refuse;
		const adapter = appPromptAdapters(io).find((a) => a.app === marker.app);
		const state: AppPromptState = adapter ? stateOf(adapter, request) : { kind: "missing" };
		if (state.kind === "ready") return { ok: true, app: marker.app };
		if (state.kind === "unverified")
			return { ok: true, app: marker.app, warning: state.warning };
		return state.kind === "refused" ? { ok: false, text: state.text } : refuse;
	} catch {
		return refuse;
	}
}

export function appPromptStatus(
	io: AppPromptIo,
): { app: string; kind: AppPromptState["kind"] }[] {
	return appPromptAdapters(io).map((adapter) => ({
		app: adapter.app,
		kind: stateOf(adapter).kind,
	}));
}

export function appPromptOffer(
	io: AppPromptIo,
): { app: string; warning?: string }[] {
	return appPromptAdapters(io).flatMap((adapter) => {
		const state = stateOf(adapter);
		if (state.kind === "ready") return [{ app: adapter.app }];
		if (state.kind === "unverified")
			return [{ app: adapter.app, warning: state.warning }];
		return [];
	});
}
