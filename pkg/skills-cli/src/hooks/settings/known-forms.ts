import { HOOKS, isAppPromptHook } from "../manifest";
import { type JsonObject, asObject } from "./json-file";
import { ownedId } from "./marker";
import type { ShellRuleDialect } from "./shell-rule";

/** "off" stops the hook or the prompt; an unknown setting could. No finding means harmless. */
export type Finding = "off" | { unknown: string };

type Form = (value: unknown, name: string) => Finding[];

const unknown: Form = (_value, name) => [{ unknown: name }];
const OFF: Finding[] = ["off"];

const formOf =
	(holds: (value: unknown) => boolean, otherwise: Form): Form =>
	(value, name) =>
		holds(value) ? [] : otherwise(value, name);

const isStrings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

const must = (holds: (value: unknown) => boolean): Form => formOf(holds, () => OFF);
const oneOf = (...values: unknown[]): ((value: unknown) => boolean) => (value) =>
	values.includes(value);
const mustBeFalse = must(oneOf(false));
const mustBeStrings = must(isStrings);
const boolean = formOf((value) => typeof value === "boolean", unknown);
const text = formOf((value) => typeof value === "string", unknown);
const number = formOf((value) => typeof value === "number", unknown);

const table =
	(forms: Record<string, Form>, notATable: Form = unknown): Form =>
	(value, name) => {
		const doc = asObject(value);
		if (!doc) return notATable(value, name);
		return Object.entries(doc).flatMap(([key, item]) =>
			(Object.hasOwn(forms, key) ? forms[key] ?? unknown : unknown)(
				item,
				name ? `${name}.${key}` : key,
			),
		);
	};

const each = (form: Form, names: string): Record<string, Form> =>
	Object.fromEntries(names.split(" ").map((name) => [name, form]));

const enabledPlugins = formOf((value) => {
	const plugins = asObject(value);
	return plugins !== undefined && Object.values(plugins).every((on) => on === false);
}, unknown);

const noEntries = formOf((value) => {
	const entries = asObject(value);
	return entries !== undefined && Object.keys(entries).length === 0;
}, unknown);

const switchedOn = (value: unknown): boolean =>
	value !== undefined && !["", "0", "false", "no", "off"].includes(String(value).trim().toLowerCase());

/** Whether any of these environment switches is on. */
export const anySwitchedOn = (
	env: Record<string, unknown>,
	switches: readonly string[],
): boolean => switches.some((name) => switchedOn(env[name]));

const envBlock =
	(switches: readonly string[]): Form =>
	(value, name) =>
		anySwitchedOn(asObject(value) ?? {}, switches) ? OFF : noEntries(value, name);

const DECIDING_EVENTS = new Set(["PreToolUse", "PermissionRequest"]);
/** ConfigChange and PreSkillShellCommand are left out: they can block a settings reload or a command. */
const QUIET_EVENTS = new Set(
	"CwdChanged DirectoryAdded Elicitation ElicitationResult FileChanged InstructionsLoaded Interrupt MessageDisplay Notification PermissionDenied PostCompact PostModelSwitch PostToolBatch PostToolUse PostToolUseFailure PreCompact PreModelSwitch SessionDelete SessionEnd SessionStart Setup Stop StopFailure SubagentStart SubagentStop TaskCompleted TaskCreated TeammateIdle TodoCompleted TodoCreated UserPromptExpansion UserPromptSubmit WorktreeCreate WorktreeRemove".split(" "),
);
const GROUP_FIELDS = new Set(["matcher", "hooks", "description", "sequential"]);
const ENTRY_TYPES = new Set<unknown>(["agent", "command", "http", "mcp_tool", "prompt"]);
const ENTRY_FIELDS = new Set(
	"allowedEnvVars args async asyncRewake command description enabled env headers if input model name onFailure once prompt server shell statusMessage timeout tool type url".split(" "),
);
const BUILT_IN_FIELDS = new Set(["type", "command", "timeout", "statusMessage", "description"]);

/** A built-in dg hook leaves the approval command alone; another id can be a plugin of someone else. */
const isBuiltIn = (event: string, entry: JsonObject): boolean =>
	entry.type === "command" &&
	typeof entry.command === "string" &&
	Object.keys(entry).every((key) => BUILT_IN_FIELDS.has(key)) &&
	HOOKS.some(
		(def) =>
			def.event === event && !isAppPromptHook(def) && def.id === ownedId(String(entry.command)),
	);

const hasId = (entry: JsonObject, id: string | undefined): boolean =>
	id !== undefined && typeof entry.command === "string" && ownedId(entry.command) === id;

const OTHER_TOOLS = new Set(
	"Agent AskUserQuestion Edit ExitPlanMode Glob Grep MultiEdit NotebookEdit Read Skill Task TodoWrite WebFetch WebSearch Write edit glob grep_search list_directory read_file web_fetch write_file".split(" "),
);

/** Only a plain list of known other tools; an empty part or an unknown name can match the shell tool. */
const missesShell = (matcher: unknown): boolean =>
	typeof matcher === "string" &&
	matcher.split(/\||, ?/).every((name) => OTHER_TOOLS.has(name) || /^mcp__\w+$/.test(name));

const isKnownEntry = (entry: JsonObject | undefined): entry is JsonObject =>
	entry !== undefined &&
	ENTRY_TYPES.has(entry.type) &&
	Object.keys(entry).every((key) => ENTRY_FIELDS.has(key));

/** A hook of someone else on the shell tool can block the command or answer the prompt. */
function harmlessGroup(
	event: string,
	value: unknown,
	checkedId: string | undefined,
): boolean {
	const group = asObject(value);
	if (!group || !Array.isArray(group.hooks)) return false;
	if (!Object.keys(group).every((key) => GROUP_FIELDS.has(key))) return false;
	const entries = group.hooks.map(asObject);
	if (!entries.every(isKnownEntry)) return false;
	if (QUIET_EVENTS.has(event)) return true;
	return (
		DECIDING_EVENTS.has(event) &&
		(missesShell(group.matcher) ||
			entries.every((entry) => hasId(entry, checkedId) || isBuiltIn(event, entry)))
	);
}

const hooksOf =
	(checkedId?: string, extra: Record<string, Form> = {}): Form =>
	(value, name) => {
		const hooks = asObject(value);
		if (!hooks) return OFF;
		return Object.entries(hooks).flatMap(([event, groups]): Finding[] => {
			const at = `${name}.${event}`;
			const form = Object.hasOwn(extra, event) ? extra[event] : undefined;
			if (form) return form(groups, at);
			return Array.isArray(groups) &&
				groups.every((group) => harmlessGroup(event, group, checkedId))
				? []
				: [{ unknown: at }];
		});
	};

export const CLAUDE_SHELL: ShellRuleDialect = {
	tools: ["Bash"],
	prefixStyle: false,
	expandsVariables: false,
};
export const QWEN_SHELL: ShellRuleDialect = {
	tools: ["run_shell_command", "ShellTool", "Shell", "Bash"],
	prefixStyle: true,
	expandsVariables: true,
};
export const CLAUDE_SWITCHES = ["CLAUDE_CODE_SAFE_MODE", "CLAUDE_CODE_SIMPLE"] as const;
export const QWEN_SWITCHES = ["QWEN_CODE_SAFE_MODE", "QWEN_CODE_SIMPLE"] as const;

/** The caller checks the entries of checkedId itself; elsewhere that hook is not harmless. */
export const claudeForm = (checkedId?: string): Form => table({
	...each(mustBeFalse, "disableAllHooks allowManagedHooksOnly allowManagedPermissionRulesOnly strictPluginOnlyCustomization"),
	permissions: table(
		{
			...each(mustBeStrings, "allow ask deny additionalDirectories"),
			defaultMode: must(oneOf("default", "manual", "acceptEdits", "plan", "auto", "bypassPermissions")),
			denyInsteadOfPrompting: mustBeFalse,
			...each(formOf(oneOf("disable"), unknown), "disableBypassPermissionsMode disableAutoMode"),
			...each(boolean, "blockReadsOutsideWorkingDirectories blockWritesOutsideWorkingDirectories"),
		},
		() => OFF,
	),
	hooks: hooksOf(checkedId),
	env: envBlock(CLAUDE_SWITCHES),
	enabledPlugins,
	statusLine: table({
		type: formOf(oneOf("command"), unknown),
		command: text,
		...each(number, "padding refreshInterval"),
		hideVimModeIndicator: boolean,
	}),
	attribution: table(each(text, "commit pr")),
	cleanupPeriodDays: number,
	...each(text, "$schema model language outputStyle plansDirectory"),
	...each(
		boolean,
		"alwaysThinkingEnabled autoCompactEnabled autoConnectIde autoInstallIdeExtension autoMemoryEnabled autoScrollEnabled awaySummaryEnabled emojiCompletionEnabled fastMode fileCheckpointingEnabled includeCoAuthoredBy includeGitInstructions inputNeededNotifEnabled prefersReducedMotion respectGitignore showThinkingSummaries showTurnDuration skipDangerousModePermissionPrompt spinnerTipsEnabled syntaxHighlightingDisabled terminalProgressBarEnabled verbose",
	),
});

const isHookKey = (key: string): boolean => /^[^:$]+$|^v1:(?!PreToolUse:)\w+:/.test(key);

export const qwenForm = (checkedId?: string): Form => table({
	disableAllHooks: mustBeFalse,
	hooks: hooksOf(checkedId, {
		disabled: must((value) => isStrings(value) && value.every(isHookKey)),
	}),
	permissions: table(each(mustBeStrings, "allow ask deny"), () => OFF),
	tools: table(
		{
			...each(mustBeStrings, "core exclude disabled"),
			approvalMode: formOf(oneOf("plan", "default", "auto-edit", "auto_edit", "auto", "yolo"), unknown),
			allowed: formOf(isStrings, unknown),
			...each(boolean, "useRipgrep useBuiltinRipgrep"),
			...each(number, "truncateToolOutputThreshold truncateToolOutputLines"),
		},
		() => OFF,
	),
	env: envBlock(QWEN_SWITCHES),
	security: table({
		auth: table({ ...each(text, "selectedType enforcedType apiKey baseUrl"), useExternal: boolean }),
	}),
	model: table(each(text, "name reasoningEffort")),
	$version: number,
	...each(text, "$schema fastModel plansDirectory"),
	modelProviders: formOf((value) => asObject(value) !== undefined, unknown),
	general: table({
		...each(text, "preferredEditor outputStyle defaultFileEncoding language outputLanguage displayLanguage"),
		...each(
			boolean,
			"vimMode enableAutoUpdate batchAutoCollect showSessionRecap terminalBell preventSystemSleep chatRecording",
		),
		...each(number, "sessionRecapAwayThresholdMinutes cleanupPeriodDays"),
		gitCoAuthor: table(each(boolean, "commit pr")),
	}),
	ide: table(each(boolean, "enabled hasSeenNudge")),
	output: table({ format: text, showTimestamps: boolean }),
	privacy: table({ usageStatisticsEnabled: boolean }),
	telemetry: table({
		...each(text, "target otlpEndpoint otlpProtocol userId outfile"),
		...each(boolean, "enabled logPrompts includeSensitiveSpanAttributes"),
		sensitiveSpanAttributeMaxLength: number,
	}),
	ui: table({
		...each(text, "theme customBannerTitle customBannerSubtitle renderMode"),
		...each(
			boolean,
			"hideWindowTitle hideTips hideBanner showLineNumbers showCitations compactMode showToolCallDetails showToolCallArgs enableWelcomeBack showResponseTokensPerSecond showModelChannels showModelHealth enableFollowupSuggestions enableCacheSharing enableSpeculation showStatusInTitle disableWorkflowKeywordTrigger enableUserFeedback compactInline useTerminalBuffer showScrollbar mouseTracking arrowKeysScrollTranscript hideBuiltinWorktreeIndicator",
		),
		...each(number, "shellOutputMaxLines followupSuggestionCount"),
		accessibility: table(each(boolean, "enableLoadingPhrases screenReader")),
	}),
});

const mustBeTrue = must(oneOf(true));
const codexTable = {
	features: (value: unknown, name: string): Finding[] => {
		const features = asObject(value);
		if (!features) return OFF;
		return ["hooks", "codex_hooks"].flatMap((key) =>
			features[key] === undefined ? [] : mustBeTrue(features[key], `${name}.${key}`),
		);
	},
	allow_managed_hooks_only: mustBeFalse,
};

const codexTurnedOff = (doc: JsonObject, forms: Record<string, Form>): boolean =>
	Object.entries(forms).some(([key, form]) => doc[key] !== undefined && form(doc[key], key).length > 0);

const codexConfigTable: Record<string, Form> = {
	...codexTable,
	approval_policy: must(oneOf("on-request")),
};

export const codexConfigTurnsOff = (doc: JsonObject): boolean =>
	codexTurnedOff(doc, {
		...codexConfigTable,
		profiles: must((value) => {
			const profiles = asObject(value);
			return (
				profiles !== undefined &&
				Object.values(profiles).every((item) => {
					const profile = asObject(item);
					return profile !== undefined && !codexTurnedOff(profile, codexConfigTable);
				})
			);
		}),
	});

export const codexRequirementsTurnOff = (doc: JsonObject): boolean =>
	codexTurnedOff(doc, {
		...codexTable,
		allowed_approval_policies: must((value) => isStrings(value) && value.includes("on-request")),
		allowed_approvals_reviewers: must((value) => isStrings(value) && value.length > 0),
	});
