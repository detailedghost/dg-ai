import type { RemoteApproveOutput } from "./defs/pw-remote-approve";
import type { HookDefinition } from "./types";

export const EDIT_TOOLS = "Edit|Write|MultiEdit";

const appPromptRow = (
	app: string,
	matcher: string,
	output: RemoteApproveOutput,
): HookDefinition => ({
	id: `pw-remote-approve-${app}`,
	summary: `Ask the person before dg pw --ext remote-approve runs (${app})`,
	event: "PreToolUse",
	matcher,
	runtimes: [],
	load: async () => {
		const { remoteApproveHook } = await import("./defs/pw-remote-approve");
		return { default: remoteApproveHook(app, output) };
	},
});

export const HOOKS: readonly HookDefinition[] = [
	{
		id: "spelling",
		summary:
			"Reject spellings from the other English locale in text written by Edit or Write",
		event: "PostToolUse",
		matcher: EDIT_TOOLS,
		runtimes: ["claude", "codex", "opencode"],
		settings: { locale: { values: ["en-US", "en-GB"], default: "en-US" } },
		load: () => import("./defs/spelling"),
	},
	{
		id: "format",
		summary: "Format the edited file with the formatter installed for its type",
		event: "PostToolUse",
		matcher: EDIT_TOOLS,
		runtimes: ["claude", "codex", "opencode"],
		load: () => import("./defs/format"),
	},
	{
		id: "pr-prose",
		summary: "Block a PR or MR body that does not read as plain English",
		event: "PreToolUse",
		matcher: "Bash",
		runtimes: ["claude", "codex", "opencode"],
		load: () => import("./defs/pr-prose"),
	},
	{
		id: "pr-confirm",
		summary: "Ask before a PR or MR is created",
		event: "PreToolUse",
		matcher: "Bash",
		runtimes: ["claude"],
		load: () => import("./defs/pr-confirm"),
	},
	{
		id: "spec-plan-lint",
		summary: "Validate a spec plan.md after it is written",
		event: "PostToolUse",
		matcher: EDIT_TOOLS,
		runtimes: ["claude", "codex", "opencode"],
		load: () => import("./defs/spec-plan-lint"),
	},
	{
		id: "daily-prune",
		summary:
			"Once a day, remove scratch and state past TTL and merged clean worktrees",
		event: "SessionStart",
		runtimes: ["claude", "codex"],
		load: () => import("./defs/daily-prune"),
	},
	{
		id: "strip-ai-coauthors",
		summary:
			"Remove AI Co-Authored-By trailers from commit messages, in a repo's git commit-msg hook and in meaningful",
		event: "commit-msg",
		runtimes: [],
		settings: { enabled: { values: ["on", "off"], default: "off" } },
	},
	appPromptRow("claude", "Bash", "none"),
	appPromptRow("codex", "Bash", "none"),
	appPromptRow("qwen", "run_shell_command", "permission"),
];

export const isAppPromptHook = (def: HookDefinition): boolean =>
	def.id.startsWith("pw-remote-approve-");
