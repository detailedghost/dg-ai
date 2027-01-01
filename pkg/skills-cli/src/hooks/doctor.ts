import { existsSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";
import { skillFilesCheck } from "../doctor/checks";
import { CLI_PATH, readAllowRules, whichBinary } from "../doctor/probes";
import {
	type DoctorCheck,
	type DoctorContext,
	ok,
	warn,
} from "../doctor/types";
import {
	describeStripResolution,
	resolveStripAiCoauthors,
} from "./defs/strip-ai-coauthors";
import { HOOKS, isAppPromptHook } from "./manifest";
import { claudeDir, claudeWriter, hookGroupsWriter } from "./settings/claude";
import { codexWriter } from "./settings/codex";
import { opencodeWriter } from "./settings/opencode";
import { type HookPlace, type OwnedEntry, ownedEntries } from "./settings/owned";
import { qwenWriter } from "./settings/qwen";
import type { SettingsWriter } from "./types";

const PLACES: readonly HookPlace[] = ["claude", "codex", "opencode", "qwen"];

function writerFor(place: HookPlace, ctx: DoctorContext): SettingsWriter {
	if (place === "claude") return claudeWriter(ctx.home);
	if (place === "codex") return codexWriter(ctx.home, ctx.env.CODEX_HOME);
	if (place === "qwen") return qwenWriter(ctx.home, ctx.env.QWEN_HOME);
	return opencodeWriter(ctx.home, "dg", ctx.env.XDG_CONFIG_HOME);
}

function selectedClaudeWriter(ctx: DoctorContext): SettingsWriter {
	const dir = claudeDir(ctx.home, ctx.env.CLAUDE_CONFIG_DIR);
	return hookGroupsWriter(dir, join(dir, "settings.json"));
}

const isAppPrompt = ({ id }: OwnedEntry): boolean =>
	HOOKS.some((def) => def.id === id && isAppPromptHook(def));

/** The entries that `dg hooks disable` changes: CLAUDE_CONFIG_DIR moves only the app prompt hooks. */
function entriesFor(place: HookPlace, ctx: DoctorContext): OwnedEntry[] {
	const entries = ownedEntries(place, writerFor(place, ctx));
	if (place === "qwen") return entries.filter(isAppPrompt);
	if (place !== "claude") return entries;
	return [
		...entries.filter((entry) => !isAppPrompt(entry)),
		...ownedEntries(place, selectedClaudeWriter(ctx)).filter(isAppPrompt),
	];
}

const disableCommand = (place: HookPlace, ids: readonly string[]): string =>
	`dg hooks disable ${ids.join(" ")}${place === "qwen" ? "" : ` --runtime ${place}`}`;

function resolves(launcher: string, ctx: DoctorContext): boolean {
	return isAbsolute(launcher) || win32.isAbsolute(launcher)
		? existsSync(launcher)
		: whichBinary(launcher, ctx.env) !== null;
}

/** Allow rules for the hooks commands that never enable a hook. */
export const HOOKS_ALLOW_RULES: readonly string[] = [
	"status",
	"list",
	"disable",
].map((sub) => `Bash(${CLI_PATH} hooks ${sub}:*)`);

const BROAD_RULES = [`Bash(${CLI_PATH} hooks:*)`, `Bash(${CLI_PATH}:*)`];

const hooksAllowRuleCheck: DoctorCheck = {
	id: "allow-rule",
	run(ctx) {
		const allowed = readAllowRules(ctx.home);
		if ("error" in allowed)
			return warn(
				`cannot read ~/.claude/settings.json: ${allowed.error}`,
				"jq . ~/.claude/settings.json",
			);
		const broad = BROAD_RULES.filter((rule) => allowed.rules.includes(rule));
		if (broad.length > 0)
			return warn(
				`${broad.join(", ")} also allows hooks enable, so Claude does not ask before it enables a hook`,
				`replace it with ${HOOKS_ALLOW_RULES.join(" ")}`,
			);
		const missing = HOOKS_ALLOW_RULES.filter(
			(rule) => !allowed.rules.includes(rule),
		);
		if (missing.length === 0)
			return ok(
				`allow rules present for ${CLI_PATH} hooks status, list and disable`,
			);
		return warn(
			`~/.claude/settings.json has no allow rule for ${CLI_PATH} hooks status, list or disable, so Claude asks before each call`,
			missing.join(" "),
		);
	},
};

function settingsCheck(place: HookPlace): DoctorCheck {
	return {
		id: `settings-${place}`,
		run(ctx) {
			const writers = [writerFor(place, ctx)];
			if (place === "claude") writers.push(selectedClaudeWriter(ctx));
			for (const writer of writers)
				try {
					writer.check();
					ownedEntries(place, writer);
				} catch (error) {
					return warn(
						error instanceof Error ? error.message : String(error),
						`fix or move aside ${writer.file}`,
					);
				}
			return ok(`${place} hook settings are readable`);
		},
	};
}

const staleEntriesCheck: DoctorCheck = {
	id: "stale-entries",
	run(ctx) {
		const stale = new Map<HookPlace, string[]>();
		const unreadable: HookPlace[] = [];
		for (const place of PLACES) {
			try {
				for (const entry of entriesFor(place, ctx))
					if (!resolves(entry.launcher, ctx))
						stale.set(place, [...(stale.get(place) ?? []), entry.id]);
			} catch {
				unreadable.push(place);
			}
		}
		if (unreadable.length === 0 && stale.size === 0)
			return ok("every dg hook entry resolves to dg");
		const details: string[] = [];
		const fixes: string[] = [];
		if (stale.size > 0) {
			const summary = [...stale]
				.map(([place, ids]) => `${place}:${ids.join(",")}`)
				.join(" ");
			details.push(`dg hook entries point at a missing dg: ${summary}`);
			fixes.push(
				...[...stale].map(([place, ids]) => disableCommand(place, ids)),
			);
		}
		if (unreadable.length > 0) {
			details.push(
				`could not read dg hook entries for: ${unreadable.join(", ")}`,
			);
			fixes.push(
				"fix the settings file named by the settings check for that runtime",
			);
		}
		return warn(
			details.join("; "),
			stale.size > 0
				? `${fixes.join("; ")}; then ask the user before enabling them again`
				: fixes.join("; "),
		);
	},
};

const stripSettingCheck: DoctorCheck = {
	id: "strip-ai-coauthors",
	run(ctx) {
		return ok(
			`strip-ai-coauthors is ${describeStripResolution(resolveStripAiCoauthors(ctx.env))}`,
		);
	},
};

export const hooksChecks: DoctorCheck[] = [
	skillFilesCheck(["hooks"]),
	...PLACES.map(settingsCheck),
	staleEntriesCheck,
	hooksAllowRuleCheck,
	stripSettingCheck,
];
