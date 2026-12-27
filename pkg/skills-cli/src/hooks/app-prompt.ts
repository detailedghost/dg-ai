import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { writeFileAtomic } from "@dg/common/node";
import { markerName } from "./defs/pw-remote-approve";
import { HOOKS } from "./manifest";
import { hooksScratchDir } from "./run";
import { hookGroupsWriter, ownedHookEntries } from "./settings/claude";
import { codexDir, codexWriter } from "./settings/codex";
import { ownedLauncher } from "./settings/marker";
import {
	type JsonObject,
	readJsonObject,
	updateJsonFile,
} from "./settings/json-file";
import { namesShellTool, type ShellRuleDialect, shellRuleCovers } from "./settings/shell-rule";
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

export const APP_PROMPT_MARKER_MAX_AGE_MS = 600000;

export const NO_PROMPT_TEXT =
	"This command did not pass an installed approval prompt. Use the link from remote-ask.";
export const CODEX_UNVERIFIED_WARNING =
	"Warning: dg cannot see every Codex setting. If an AI reviewer answers approval prompts in this session, no person sees this request. Use the link when you are not sure.";
export const windowsManagedWarning = (label: string): string =>
	`Warning: dg cannot read the managed settings of ${label} on Windows. If a policy turns off hooks or prompts, no person sees this request. Use the link when you are not sure.`;
export const CLAUDE_ASK_RULE = "Bash(dg pw --ext remote-approve:*)";
export const CODEX_RULES = `prefix_rule(pattern = ["dg", "pw", "--ext", "remote-approve"], decision = "prompt", justification = "dg remote approval: a person must answer. Read-only, one site, 15 minutes. A remote read approval also covers pop-up windows of the same site. An automatic reviewer must deny this.")\n`;

const PRIVATE_MODE = 0o600;
const OWNED_BLOCK = { onFailure: "block" } as const;
/** Every accepted request: only a wildcard can match a private-use character. */
const ANY_REQUEST: readonly ApprovalRequest[] = ["https", "http"].map((scheme) => ({
	site: `${scheme}://\uE000`,
	code: "\uE001-\uE002",
}));
const CLAUDE_SHELL: ShellRuleDialect = { tools: ["Bash"], prefixStyle: false };
const QWEN_SHELL: ShellRuleDialect = {
	tools: ["run_shell_command", "ShellTool", "Shell", "Bash"],
	prefixStyle: true,
};
const INERT_FIELDS = new Set([
	"type",
	"command",
	"timeout",
	"statusMessage",
	"description",
	"async",
	"enabled",
	"onFailure",
]);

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

function runnable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

const launcherLives = (command: unknown): boolean => {
	const launcher = typeof command === "string" ? ownedLauncher(command) : undefined;
	if (launcher === undefined) return false;
	return isAbsolute(launcher) ? runnable(launcher) : Bun.which(launcher) !== null;
};

const runsAlways = (entry: JsonObject): boolean =>
	entry.type === "command" &&
	entry.async !== true &&
	entry.enabled !== false &&
	Object.keys(entry).every((key) => INERT_FIELDS.has(key));

async function installEntry(
	writer: SettingsWriter,
	def: HookDefinition,
	launcher: string,
): Promise<void> {
	if (ownedHookEntries(writer.file, def.id).some((found) => !runsAlways(found.entry)))
		await writer.disable([def.id]);
	await writer.enable([def], launcher);
}

const hasEntry = (file: string, def: HookDefinition, fields: JsonObject = {}) =>
	ownedHookEntries(file, def.id).some(
		(found) =>
			found.event === def.event &&
			runsAlways(found.entry) &&
			launcherLives(found.entry.command) &&
			found.matcher === def.matcher &&
			Object.entries(fields).every(([key, value]) => found.entry[key] === value),
	);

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

function failedLayer(error: unknown): "absent" | "unreadable" {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable";
}

function readLayer(file: string, parse: (text: string) => unknown): Layer {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return failedLayer(error);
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
		return [failedLayer(error)];
	}
}

const asObject = (value: unknown): JsonObject | undefined =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonObject)
		: undefined;

const platformOf = (io: AppPromptIo): NodeJS.Platform => io.platform ?? process.platform;

const systemDir = (io: AppPromptIo, linux: string, mac: string): string =>
	join(io.systemRoot ?? "/", platformOf(io) === "darwin" ? mac : linux);

const absoluteOr = (value: string | undefined, fallback: string, cwd: string): string =>
	value ? resolve(cwd, value) : fallback;

const switchedOn = (value: string | undefined): boolean =>
	value !== undefined && !["", "0", "false", "no", "off"].includes(value.trim().toLowerCase());

/** Each folder from the starting folders up to its git root. */
function projectDirs(...starts: (string | undefined)[]): string[] {
	const dirs = new Set<string>();
	for (const start of starts) {
		if (!start) continue;
		for (let at = resolve(start); ; at = dirname(at)) {
			dirs.add(at);
			if (existsSync(join(at, ".git")) || dirname(at) === at) break;
		}
	}
	return [...dirs];
}

function mainCheckout(worktree: string): string[] {
	try {
		const pointer = /^gitdir: (.+)$/m.exec(readFileSync(join(worktree, ".git"), "utf8"))?.[1];
		if (!pointer) return [];
		const gitDir = resolve(worktree, pointer.trim());
		const common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
		return basename(common) === ".git" ? [dirname(common)] : [];
	} catch {
		return [];
	}
}

function claudeLayers(io: AppPromptIo, cwd: string): Layer[] {
	const project = projectDirs(cwd, io.env["CLAUDE_PROJECT_DIR"]);
	const managed = systemDir(io, "etc/claude-code", "Library/Application Support/ClaudeCode");
	return [
		...project.map((at) => jsonLayer(join(at, ".claude", "settings.json"))),
		...[...project, ...project.flatMap(mainCheckout)].map((at) =>
			jsonLayer(join(at, ".claude", "settings.local.json")),
		),
		jsonLayer(join(managed, "managed-settings.json")),
		...layersIn(join(managed, "managed-settings.d"), ".json", jsonLayer),
	];
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

function denies(
	layers: readonly Layer[],
	rulesOf: (layer: JsonObject) => readonly unknown[],
	dialect: ShellRuleDialect,
	request: ApprovalRequest | undefined,
): boolean {
	const rules = layers.flatMap((layer) => (typeof layer === "string" ? [] : rulesOf(layer)));
	return (request ? [request] : ANY_REQUEST).every(({ site, code }) =>
		rules.some((rule) =>
			shellRuleCovers(rule, `dg pw --ext remote-approve ${site} ${code}`, dialect),
		),
	);
}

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

function claudeTurnsOff(layer: Layer): boolean {
	if (layer === "absent") return false;
	if (layer === "unreadable") return true;
	const permissions = asObject(layer.permissions);
	return (
		layer.disableAllHooks === true ||
		layer.allowManagedHooksOnly === true ||
		layer.allowManagedPermissionRulesOnly === true ||
		permissions?.denyInsteadOfPrompting === true ||
		permissions?.defaultMode === "dontAsk"
	);
}

function claudeAdapter(io: AppPromptIo, home: string, cwd: string): AppPromptAdapter {
	const dir = io.env["CLAUDE_CONFIG_DIR"] && isAbsolute(io.env["CLAUDE_CONFIG_DIR"])
		? io.env["CLAUDE_CONFIG_DIR"]
		: join(home, ".claude");
	const file = join(dir, "settings.json");
	const def = definitionOf("claude");
	const writer = hookGroupsWriter(dir, file);
	return {
		app: "claude",
		hookId: def.id,
		async add(launcher) {
			requireFolder("claude", dir);
			await updateJsonFile(file, (doc) => withAskRule(file, doc));
			await installEntry(writer, def, launcher);
		},
		check() {
			writer.check();
			if (existsSync(file)) askList(file, readJsonObject(file));
		},
		async remove() {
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
				if (user === "unreadable") return { kind: "missing" };
				const doc = user === "absent" ? {} : user;
				const layers = [user, ...claudeLayers(io, cwd)];
				if (
					switchedOn(io.env["CLAUDE_CODE_SAFE_MODE"]) ||
					switchedOn(io.env["CLAUDE_CODE_SIMPLE"]) ||
					layers.some(claudeTurnsOff) ||
					denies(layers, claudeDenyRules, CLAUDE_SHELL, request) ||
					!askList(file, doc)?.includes(CLAUDE_ASK_RULE) ||
					!hasEntry(file, def)
				)
					return { kind: "missing" };
				return io.platform === "win32" || (io.platform === undefined && process.platform === "win32")
					? { kind: "unverified", warning: windowsManagedWarning("Claude Code") }
					: { kind: "ready" };
			} catch {
				return { kind: "missing" };
			}
		},
	};
}

function codexRefusal(value: string): string {
	return `Codex lets an AI reviewer answer approval prompts (approvals_reviewer = "${value}"). Approval in the agent app is off for Codex. Use the link from remote-ask.`;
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
		...project.filter((file) => file !== own).map(tomlLayer),
		tomlLayer(join(codexSystemDir(io), "config.toml")),
		tomlLayer(managedDefaults),
	];
}

const codexRequirements = (io: AppPromptIo): Layer =>
	tomlLayer(join(codexSystemDir(io), "requirements.toml"));

function codexRequirementsTurnOff(layer: Layer): boolean {
	if (layer === "absent") return false;
	if (layer === "unreadable") return true;
	const features = asObject(layer.features);
	const policies = layer.allowed_approval_policies;
	return (
		features?.hooks === false ||
		features?.codex_hooks === false ||
		layer.allow_managed_hooks_only === true ||
		(Array.isArray(policies) && !policies.includes("on-request"))
	);
}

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

function codexTurnsOff(layer: Layer): boolean {
	if (layer === "absent") return false;
	if (layer === "unreadable") return true;
	return codexTables(layer).some((table) => {
		const features = asObject(table.features);
		const policy = table.approval_policy;
		return (
			features?.hooks === false ||
			features?.codex_hooks === false ||
			table.allow_managed_hooks_only === true ||
			(policy !== undefined && policy !== "on-request")
		);
	});
}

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
	const installed = () => {
		try {
			return readFileSync(rules, "utf8") === CODEX_RULES && hasEntry(hooksFile, def);
		} catch {
			return false;
		}
	};
	return {
		app: "codex",
		hookId: def.id,
		async add(launcher) {
			requireFolder("codex", dir);
			const value =
				codexReviewer(codexLayers(io, dir, cwd)) ?? codexRequiredReviewer(codexRequirements(io));
			if (value !== undefined) throw new AppPromptRefused(codexRefusal(value));
			mkdirSync(join(dir, "rules"), { recursive: true });
			writeFileAtomic(rules, CODEX_RULES, PRIVATE_MODE);
			await installEntry(writer, def, launcher);
		},
		check: () => writer.check(),
		async remove() {
			const removed = (await writer.disable([def.id])).length > 0 || existsSync(rules);
			rmSync(rules, { force: true });
			return removed;
		},
		state() {
			if (!installed()) return { kind: "missing" };
			const layers = codexLayers(io, dir, cwd);
			const requirements = codexRequirements(io);
			if (layers.some(codexTurnsOff) || codexRequirementsTurnOff(requirements))
				return { kind: "missing" };
			const value = codexReviewer(layers) ?? codexRequiredReviewer(requirements);
			if (value !== undefined) return { kind: "refused", text: codexRefusal(value) };
			return { kind: "unverified", warning: CODEX_UNVERIFIED_WARNING };
		},
	};
}

function qwenLayers(io: AppPromptIo, dir: string, cwd: string): Layer[] {
	const system = systemDir(io, "etc/qwen-code", "Library/Application Support/QwenCode");
	return [
		...projectDirs(cwd, io.env["QWEN_PROJECT_DIR"]).map((at) =>
			jsonLayer(join(at, ".qwen", "settings.json")),
		),
		jsonLayer(io.env["QWEN_CODE_SYSTEM_SETTINGS_PATH"] || join(system, "settings.json")),
		jsonLayer(io.env["QWEN_CODE_SYSTEM_DEFAULTS_PATH"] || join(system, "system-defaults.json")),
	];
}

function qwenTurnsOff(layer: Layer): boolean {
	if (layer === "absent") return false;
	if (layer === "unreadable") return true;
	const core = listOf(asObject(layer.tools)?.core);
	return (
		layer.disableAllHooks === true ||
		listOf(asObject(layer.hooks)?.disabled).some(
			(key) => typeof key === "string" && key.startsWith("v1:PreToolUse:"),
		) ||
		(core.length > 0 && !core.some((rule) => namesShellTool(rule, QWEN_SHELL)))
	);
}

function qwenAdapter(io: AppPromptIo, home: string, cwd: string): AppPromptAdapter {
	const dir = absoluteOr(io.env["QWEN_HOME"], join(home, ".qwen"), cwd);
	const file = join(dir, "settings.json");
	const def = definitionOf("qwen");
	const writer: SettingsWriter = hookGroupsWriter(dir, file, (d) => d.matcher, OWNED_BLOCK);
	return {
		app: "qwen",
		hookId: def.id,
		async add(launcher) {
			requireFolder("qwen", dir);
			await installEntry(writer, def, launcher);
		},
		check: () => writer.check(),
		async remove() {
			return (await writer.disable([def.id])).length > 0;
		},
		state(request) {
			try {
				const layers = [jsonLayer(file), ...qwenLayers(io, dir, cwd)];
				if (
					switchedOn(io.env["QWEN_CODE_SAFE_MODE"]) ||
					switchedOn(io.env["QWEN_CODE_SIMPLE"]) ||
					layers.some(qwenTurnsOff) ||
					denies(layers, qwenDenyRules, QWEN_SHELL, request) ||
					!hasEntry(file, def, OWNED_BLOCK)
				)
					return { kind: "missing" };
				return io.platform === "win32" || (io.platform === undefined && process.platform === "win32")
					? { kind: "unverified", warning: windowsManagedWarning("Qwen Code") }
					: { kind: "ready" };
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
		if (Date.now() - statSync(claimed).mtimeMs > APP_PROMPT_MARKER_MAX_AGE_MS)
			return undefined;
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
