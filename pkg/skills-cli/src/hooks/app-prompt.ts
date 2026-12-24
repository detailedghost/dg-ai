import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { writeFileAtomic } from "@dg/common/node";
import { markerName } from "./defs/pw-remote-approve";
import { HOOKS } from "./manifest";
import { hooksScratchDir } from "./run";
import { claudeWriter, hookGroupsWriter, ownedHookEntries } from "./settings/claude";
import { codexDir, codexWriter } from "./settings/codex";
import { ownedLauncher } from "./settings/marker";
import {
	type JsonObject,
	readJsonObject,
	updateJsonFile,
} from "./settings/json-file";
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
	remove(): Promise<void>;
	state(): AppPromptState;
}

export interface AppPromptIo {
	env: HookEnv;
	home?: string;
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
export const CLAUDE_ASK_RULE = "Bash(dg pw --ext remote-approve:*)";
export const CODEX_RULES = `prefix_rule(pattern = ["dg", "pw", "--ext", "remote-approve"], decision = "prompt", justification = "dg remote approval: a person must answer. Read-only, one site, 15 minutes. A remote read approval also covers pop-up windows of the same site. An automatic reviewer must deny this.")\n`;

const PRIVATE_MODE = 0o600;
const OWNED_BLOCK = { onFailure: "block" } as const;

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
		return statSync(path).isFile() && (statSync(path).mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

const launcherLives = (command: unknown): boolean => {
	const launcher = typeof command === "string" ? ownedLauncher(command) : undefined;
	if (launcher === undefined) return false;
	return isAbsolute(launcher) ? runnable(launcher) : Bun.which(launcher) !== null;
};

const hasEntry = (file: string, def: HookDefinition, fields: JsonObject = {}) =>
	ownedHookEntries(file, def.id).some(
		(found) =>
			found.event === def.event &&
			found.entry.type === "command" &&
			found.entry.async !== true &&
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

function claudeAdapter(home: string): AppPromptAdapter {
	const dir = join(home, ".claude");
	const file = join(dir, "settings.json");
	const writer = claudeWriter(home);
	const def = definitionOf("claude");
	return {
		app: "claude",
		hookId: def.id,
		async add(launcher) {
			requireFolder("claude", dir);
			await updateJsonFile(file, (doc) => withAskRule(file, doc));
			await writer.enable([def], launcher);
		},
		async remove() {
			if (!existsSync(file)) return;
			await writer.disable([def.id]);
			await updateJsonFile(file, (doc) => withoutAskRule(file, doc));
		},
		state() {
			try {
				const doc = existsSync(file) ? readJsonObject(file) : {};
				const ask = askList(file, doc);
				return doc.disableAllHooks !== true &&
					ask?.includes(CLAUDE_ASK_RULE) &&
					hasEntry(file, def)
					? { kind: "ready" }
					: { kind: "missing" };
			} catch {
				return { kind: "missing" };
			}
		},
	};
}

function codexRefusal(value: string): string {
	return `Codex lets an AI reviewer answer approval prompts (approvals_reviewer = "${value}"). Approval in the agent app is off for Codex. Use the link from remote-ask.`;
}

function readCodexConfig(configFile: string): JsonObject | "absent" | "unreadable" {
	try {
		return Bun.TOML.parse(readFileSync(configFile, "utf8")) as JsonObject;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
	}
}

const tables = (config: JsonObject): JsonObject[] => {
	const profiles = config.profiles;
	const nested =
		typeof profiles === "object" && profiles !== null
			? Object.values(profiles).filter(
					(p): p is JsonObject => typeof p === "object" && p !== null,
				)
			: [];
	return [config, ...nested];
};

function codexHooksOff(config: JsonObject): boolean {
	return tables(config).some((table) => {
		const features = table.features as JsonObject | undefined;
		return (
			features?.hooks === false ||
			features?.codex_hooks === false ||
			table.allow_managed_hooks_only === true
		);
	});
}

function reviewerSetting(config: JsonObject): string | undefined {
	const set = tables(config)
		.map((table) => table.approvals_reviewer)
		.find((value) => value !== undefined && value !== "user");
	return set === undefined ? undefined : String(set);
}

function configuredReviewer(configFile: string): string | undefined {
	const config = readCodexConfig(configFile);
	return typeof config === "string" ? undefined : reviewerSetting(config);
}

function codexAdapter(home: string, env: HookEnv): AppPromptAdapter {
	const dir = codexDir(home, env["CODEX_HOME"]);
	const rules = join(dir, "rules", "dg-pw-remote-approve.rules");
	const hooksFile = join(dir, "hooks.json");
	const writer = codexWriter(home, env["CODEX_HOME"]);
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
			const value = configuredReviewer(join(dir, "config.toml"));
			if (value !== undefined) throw new AppPromptRefused(codexRefusal(value));
			mkdirSync(join(dir, "rules"), { recursive: true });
			writeFileAtomic(rules, CODEX_RULES, PRIVATE_MODE);
			await writer.enable([def], launcher);
		},
		async remove() {
			await writer.disable([def.id]);
			rmSync(rules, { force: true });
		},
		state() {
			if (!installed()) return { kind: "missing" };
			const config = readCodexConfig(join(dir, "config.toml"));
			if (config === "unreadable") return { kind: "missing" };
			if (config === "absent")
				return { kind: "unverified", warning: CODEX_UNVERIFIED_WARNING };
			if (codexHooksOff(config)) return { kind: "missing" };
			const value = reviewerSetting(config);
			if (value !== undefined)
				return { kind: "refused", text: codexRefusal(value) };
			return { kind: "unverified", warning: CODEX_UNVERIFIED_WARNING };
		},
	};
}

function qwenAdapter(home: string): AppPromptAdapter {
	const dir = join(home, ".qwen");
	const file = join(dir, "settings.json");
	const def = definitionOf("qwen");
	const writer: SettingsWriter = hookGroupsWriter(
		dir,
		file,
		(d) => d.matcher,
		OWNED_BLOCK,
	);
	return {
		app: "qwen",
		hookId: def.id,
		async add(launcher) {
			requireFolder("qwen", dir);
			await writer.enable([def], launcher);
		},
		async remove() {
			await writer.disable([def.id]);
		},
		state() {
			try {
				return hasEntry(file, def, OWNED_BLOCK) ? { kind: "ready" } : { kind: "missing" };
			} catch {
				return { kind: "missing" };
			}
		},
	};
}

export function appPromptAdapters(io: AppPromptIo): AppPromptAdapter[] {
	const home = io.home ?? homedir();
	return [
		claudeAdapter(home),
		codexAdapter(home, io.env),
		qwenAdapter(home),
		...(io.extraAppPrompts ?? []),
	];
}

function stateOf(adapter: AppPromptAdapter): AppPromptState {
	try {
		return adapter.state();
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
	request: { site: string; code: string },
): AppPromptReady {
	const refuse = { ok: false, text: NO_PROMPT_TEXT } as const;
	try {
		const marker = takeMarker(
			join(hooksScratchDir(io.env), markerName(request.site, request.code)),
		);
		if (marker?.site !== request.site || marker.code !== request.code) return refuse;
		const adapter = appPromptAdapters(io).find((a) => a.app === marker.app);
		const state: AppPromptState = adapter ? stateOf(adapter) : { kind: "missing" };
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
