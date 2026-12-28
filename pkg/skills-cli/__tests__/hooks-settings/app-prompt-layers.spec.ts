import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type AppPromptAdapter,
	appPromptAdapters,
} from "../../src/hooks/app-prompt";
import { settingsWorld } from "./settings-fixtures";

let world: ReturnType<typeof settingsWorld>;
let project: string;
let root: string;
beforeEach(() => {
	world = settingsWorld();
	project = join(world.home, "project");
	root = join(world.home, "sysroot");
	mkdirSync(project, { recursive: true });
	mkdirSync(join(world.home, ".claude"), { recursive: true });
	mkdirSync(join(world.home, ".codex"), { recursive: true });
	mkdirSync(join(world.home, ".qwen"), { recursive: true });
	mkdirSync(dirname(world.launcher), { recursive: true });
	writeFileSync(world.launcher, "", { mode: 0o755 });
});
afterEach(() => world.cleanup());

function adapter(
	app: string,
	env: Record<string, string | undefined> = {},
	platform: NodeJS.Platform = "linux",
): AppPromptAdapter {
	const found = appPromptAdapters({
		env: { HOME: world.home, ...env },
		home: world.home,
		cwd: project,
		systemRoot: root,
		platform,
	}).find((a) => a.app === app);
	if (!found) throw new Error(`no adapter ${app}`);
	return found;
}

const put = (file: string, content: string | object) =>
	world.seed(file, content);
const kindOf = (
	app: string,
	env: Record<string, string | undefined> = {},
	platform: NodeJS.Platform = "linux",
) => adapter(app, env, platform).state().kind;

describe("claude layers", () => {
	beforeEach(async () => {
		await adapter("claude").add(world.launcher);
	});

	test("an installed adapter with no other layer is ready", () => {
		expect(kindOf("claude")).toBe("ready");
	});

	const BLOCKING: [string, string, object][] = [
		["user disableAllHooks", join(".claude", "settings.json"), { disableAllHooks: true }],
		["project disableAllHooks", join("project", ".claude", "settings.json"), { disableAllHooks: true }],
		["local disableAllHooks", join("project", ".claude", "settings.local.json"), { disableAllHooks: true }],
		["managed disableAllHooks", join("sysroot", "etc", "claude-code", "managed-settings.json"), { disableAllHooks: true }],
		["managed fragment disableAllHooks", join("sysroot", "etc", "claude-code", "managed-settings.d", "10-x.json"), { disableAllHooks: true }],
		["managed allowManagedHooksOnly", join("sysroot", "etc", "claude-code", "managed-settings.json"), { allowManagedHooksOnly: true }],
		["project allowManagedHooksOnly", join("project", ".claude", "settings.json"), { allowManagedHooksOnly: true }],
		["managed allowManagedPermissionRulesOnly", join("sysroot", "etc", "claude-code", "managed-settings.json"), { allowManagedPermissionRulesOnly: true }],
		["denyInsteadOfPrompting", join("project", ".claude", "settings.local.json"), { permissions: { denyInsteadOfPrompting: true } }],
		["dontAsk default mode", join("project", ".claude", "settings.json"), { permissions: { defaultMode: "dontAsk" } }],
	];

	test.each(BLOCKING)("%s gives missing", (_name, rel, doc) => {
		const file = join(world.home, rel);
		const before = existsSync(file) ? world.readJson(file) : {};
		put(file, { ...before, ...doc });
		expect(kindOf("claude")).toBe("missing");
	});

	test("a layer that exists but is not valid JSON gives missing", () => {
		put(join(project, ".claude", "settings.json"), "{nope");
		expect(kindOf("claude")).toBe("missing");
	});

	test("a layer that cannot be read gives missing", () => {
		const file = put(join(project, ".claude", "settings.local.json"), {});
		chmodSync(file, 0o000);
		try {
			expect(kindOf("claude")).toBe(process.getuid?.() === 0 ? "ready" : "missing");
		} finally {
			chmodSync(file, 0o600);
		}
	});

	test("a managed fragment folder that cannot be listed gives missing", () => {
		const fragments = join(root, "etc", "claude-code", "managed-settings.d");
		put(join(fragments, "10-x.json"), {});
		expect(kindOf("claude")).toBe("ready");
		chmodSync(fragments, 0o300);
		try {
			expect(kindOf("claude")).toBe(process.getuid?.() === 0 ? "ready" : "missing");
		} finally {
			chmodSync(fragments, 0o700);
		}
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a launcher that only other users can execute gives missing",
		() => {
			chmodSync(world.launcher, 0o611);
			expect(kindOf("claude")).toBe("missing");
		},
	);

	test("a file in place of the project settings folder gives missing", () => {
		put(join(project, ".claude"), "");
		expect(kindOf("claude")).toBe("missing");
	});

	test("an entry set to ready by a harmless layer stays ready", () => {
		put(join(project, ".claude", "settings.json"), { permissions: { defaultMode: "acceptEdits" }, disableAllHooks: false });
		expect(kindOf("claude")).toBe("ready");
	});
});

describe("session project folder", () => {
	const APPS: [string, string, string][] = [
		["claude", "CLAUDE_PROJECT_DIR", join(".claude", "settings.local.json")],
		["claude", "CLAUDE_PROJECT_DIR", join(".claude", "settings.json")],
		["qwen", "QWEN_PROJECT_DIR", join(".qwen", "settings.json")],
	];
	const kindAt = (app: string, cwd: string, env: Record<string, string> = {}) =>
		appPromptAdapters({
			env: { HOME: world.home, ...env },
			home: world.home,
			cwd,
			systemRoot: root,
			platform: "linux",
		})
			.find((a) => a.app === app)
			?.state().kind;

	test.each(APPS)("%s reads the repository root from a subfolder (%s, %s)", async (app, _name, rel) => {
		await adapter(app).add(world.launcher);
		const sub = join(project, "src", "deep");
		mkdirSync(sub, { recursive: true });
		mkdirSync(join(project, ".git"));
		expect(kindAt(app, sub)).toBe("ready");
		put(join(project, rel), { disableAllHooks: true });
		expect(kindAt(app, sub)).toBe("missing");
	});

	test.each(APPS)("%s reads the folder that %s names (%s)", async (app, name, rel) => {
		await adapter(app).add(world.launcher);
		const elsewhere = join(world.home, "elsewhere");
		mkdirSync(join(elsewhere, ".git"), { recursive: true });
		put(join(project, rel), { disableAllHooks: true });
		expect(kindAt(app, elsewhere)).toBe("ready");
		expect(kindAt(app, elsewhere, { [name]: project })).toBe("missing");
	});

	test("claude reads the local settings of the main checkout from a linked worktree", async () => {
		await adapter("claude").add(world.launcher);
		const linked = join(world.home, "linked");
		const gitDir = join(project, ".git", "worktrees", "linked");
		put(join(linked, ".git"), `gitdir: ${gitDir}\n`);
		put(join(gitDir, "commondir"), "../..\n");
		expect(kindAt("claude", linked)).toBe("ready");
		put(join(project, ".claude", "settings.local.json"), { disableAllHooks: true });
		expect(kindAt("claude", linked)).toBe("missing");
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0).each(["pointer", "commondir"])(
		"claude in a linked worktree with an unreadable %s is missing",
		async (which) => {
			await adapter("claude").add(world.launcher);
			const linked = join(world.home, "linked");
			const gitDir = join(project, ".git", "worktrees", "linked");
			const files = {
				pointer: put(join(linked, ".git"), `gitdir: ${gitDir}\n`),
				commondir: put(join(gitDir, "commondir"), "../..\n"),
			};
			const file = files[which as keyof typeof files];
			chmodSync(file, 0o000);
			try {
				expect(kindAt("claude", linked)).toBe("missing");
			} finally {
				chmodSync(file, 0o600);
			}
		},
	);

	test.each([
		["no gitdir line", "x\n"],
		["a git folder that is gone", "gitdir: ../gone\n"],
	])("claude with a .git file that has %s is missing", async (_name, pointer) => {
		await adapter("claude").add(world.launcher);
		put(join(project, ".git"), pointer);
		expect(kindAt("claude", project)).toBe("missing");
	});

	test("claude in a submodule stays ready", async () => {
		await adapter("claude").add(world.launcher);
		mkdirSync(join(world.home, "outer", ".git", "modules", "x"), { recursive: true });
		put(join(project, ".git"), "gitdir: ../outer/.git/modules/x\n");
		expect(kindAt("claude", project)).toBe("ready");
	});
});

describe("deny rules", () => {
	const deny = (rule: string) => ({ permissions: { deny: [rule] } });
	const BLOCKS_ALL = [
		"Bash",
		"Bash(*)",
		"*",
		"Bash(dg pw --ext remote-approve:*)",
		"Bash(dg pw --ext remote-approve *)",
		"Bash(dg *)",
		"Bash(* --ext *)",
	];
	const LEAVES = ["Bash(dg p:*)", "Bash(git push *)", "Bash(dgx *)", "Read(./.env)", "WebFetch", "Bash(* --version)", "Bash(rm *)"];

	test.each(BLOCKS_ALL)("claude with %s denied in a project layer gives missing", async (rule) => {
		await adapter("claude").add(world.launcher);
		put(join(project, ".claude", "settings.json"), deny(rule));
		expect(kindOf("claude")).toBe("missing");
	});

	test("claude with a deny rule in the user layer gives missing", async () => {
		put(join(world.home, ".claude", "settings.json"), deny("Bash(dg pw *)"));
		await adapter("claude").add(world.launcher);
		expect(kindOf("claude")).toBe("missing");
	});

	test.each([...LEAVES, "Bash(dg pw)"])("claude with %s denied stays ready", async (rule) => {
		await adapter("claude").add(world.launcher);
		put(join(project, ".claude", "settings.json"), deny(rule));
		expect(kindOf("claude")).toBe("ready");
	});

	test.each([...BLOCKS_ALL.filter((rule) => rule !== "*"), "run_shell_command", "ShellTool(dg pw)"])(
		"qwen with %s denied gives missing",
		async (rule) => {
			await adapter("qwen").add(world.launcher);
			put(join(project, ".qwen", "settings.json"), deny(rule));
			expect(kindOf("qwen")).toBe("missing");
		},
	);

	test.each(LEAVES)("qwen with %s denied stays ready", async (rule) => {
		await adapter("qwen").add(world.launcher);
		put(join(project, ".qwen", "settings.json"), deny(rule));
		expect(kindOf("qwen")).toBe("ready");
	});

	const RULE_FILES: [string, string][] = [
		["claude", join(".claude", "settings.json")],
		["qwen", join(".qwen", "settings.json")],
	];

	test.each(RULE_FILES)("%s adds up the rules of all layers", async (app, rel) => {
		put(join(world.home, rel), deny("Bash(dg pw --ext remote-approve https://*)"));
		await adapter(app).add(world.launcher);
		expect(kindOf(app)).toBe("unverified");
		put(join(project, rel), deny("Bash(dg pw --ext remote-approve http://*)"));
		expect(kindOf(app)).toBe("missing");
	});

	test.each(
		RULE_FILES.flatMap(([app, rel]): [string, string, string][] =>
			["*.* *", "* *A*", "* *2*-*", "https://* *"].map((tail) => [app, tail, rel]),
		),
	)("%s is unverified when %s leaves some approvals open", async (app, tail, rel) => {
		await adapter(app).add(world.launcher);
		put(join(project, rel), deny(`Bash(dg pw --ext remote-approve ${tail})`));
		const open = { site: "http://localhost", code: "BBBB-BBBB" };
		expect(kindOf(app)).toBe("unverified");
		expect(adapter(app).state(open).kind).toBe("ready");
	});

	test.each(
		RULE_FILES.flatMap(([app, rel]): [string, string, string][] =>
			["http* *-*", "*:* *"].map((tail) => [app, tail, rel]),
		),
	)("%s gives missing when %s covers each approval", async (app, tail, rel) => {
		await adapter(app).add(world.launcher);
		put(join(project, rel), deny(`Bash(dg pw --ext remote-approve ${tail})`));
		expect(kindOf(app)).toBe("missing");
	});

	test.each(RULE_FILES)("%s applies a rule for one site to that site only", async (app, rel) => {
		await adapter(app).add(world.launcher);
		put(join(project, rel), deny("Bash(dg pw --ext remote-approve https://example.org *)"));
		const code = "ABCD-EFGH";
		expect(kindOf(app)).toBe("unverified");
		expect(adapter(app).state({ site: "https://example.org", code }).kind).toBe("missing");
		expect(adapter(app).state({ site: "https://other.example", code }).kind).toBe("ready");
	});

	test.each([
		["exclude", ["ShellTool"], "missing"],
		["disabled", ["run_shell_command"], "missing"],
		["core", ["read_file"], "missing"],
		["core", ["read_file", "run_shell_command"], "ready"],
		["core", ["ShellTool(git)"], "ready"],
		["core", [], "ready"],
	])("qwen with tools.%s of %p is %s", async (key, tools, kind) => {
		await adapter("qwen").add(world.launcher);
		put(join(project, ".qwen", "settings.json"), { tools: { [key]: tools } });
		expect(kindOf("qwen")).toBe(kind as "ready");
	});
});

describe("fields on an owned entry", () => {
	const FILES: Record<string, string> = {
		claude: join(".claude", "settings.json"),
		codex: join(".codex", "hooks.json"),
		qwen: join(".qwen", "settings.json"),
	};
	const setField = (app: string, fields: object) => {
		const file = join(world.home, FILES[app] ?? "");
		const doc = world.readJson(file);
		for (const g of doc.hooks?.PreToolUse ?? []) for (const h of g.hooks) Object.assign(h, fields);
		put(file, doc);
	};
	const CASES: [string, string, object][] = Object.keys(FILES).flatMap((app): [string, string, object][] => [
		[app, "if", { if: "Bash(git *)" }],
		[app, "args", { args: ["x"] }],
		[app, "async", { async: true }],
	]);

	test.each(CASES)("%s with %s is missing, and a second add repairs it", async (app, _name, fields) => {
		await adapter(app).add(world.launcher);
		const active = kindOf(app);
		expect(active).not.toBe("missing");
		setField(app, fields);
		expect(kindOf(app)).toBe("missing");
		await adapter(app).add(world.launcher);
		expect(kindOf(app)).toBe(active);
	});

	test.each(Object.keys(FILES))("%s keeps a harmless field", async (app) => {
		await adapter(app).add(world.launcher);
		const active = kindOf(app);
		setField(app, { timeout: 30, statusMessage: "dg" });
		expect(kindOf(app)).toBe(active);
		await adapter(app).add(world.launcher);
		expect(JSON.stringify(world.readJson(join(world.home, FILES[app] ?? "")))).toContain('"timeout":30');
	});
});

describe("environment switches", () => {
	test.each([
		["claude", "CLAUDE_CODE_SAFE_MODE"],
		["claude", "CLAUDE_CODE_SIMPLE"],
		["qwen", "QWEN_CODE_SAFE_MODE"],
		["qwen", "QWEN_CODE_SIMPLE"],
	])("%s with %s set gives missing", async (app, name) => {
		await adapter(app).add(world.launcher);
		expect(kindOf(app, { [name]: "1" })).toBe("missing");
		expect(kindOf(app, { [name]: "0" })).toBe("ready");
	});
});

describe("claude config dir", () => {
	test("add, state and remove use CLAUDE_CONFIG_DIR", async () => {
		const dir = join(world.home, "alt-claude");
		mkdirSync(dir, { recursive: true });
		const env = { CLAUDE_CONFIG_DIR: dir };
		await adapter("claude", env).add(world.launcher);
		expect(existsSync(join(dir, "settings.json"))).toBe(true);
		expect(existsSync(join(world.home, ".claude", "settings.json"))).toBe(false);
		expect(kindOf("claude", env)).toBe("ready");
		expect(kindOf("claude")).toBe("missing");
		await adapter("claude", env).remove();
		expect(kindOf("claude", env)).toBe("missing");
	});

	test("a CLAUDE_CONFIG_DIR that does not exist fails the add", async () => {
		const dir = join(world.home, "no-such");
		await expect(adapter("claude", { CLAUDE_CONFIG_DIR: dir }).add(world.launcher)).rejects.toThrow(
			`claude config folder ${dir} does not exist`,
		);
	});
});

describe("codex layers", () => {
	beforeEach(async () => {
		await adapter("codex").add(world.launcher);
	});

	const codex = join(".codex");

	test("an installed adapter with no config stays unverified", () => {
		expect(kindOf("codex")).toBe("unverified");
	});

	test('approval_policy = "on-request" stays unverified', () => {
		put(join(world.home, ".codex", "config.toml"), 'approval_policy = "on-request"\n');
		expect(kindOf("codex")).toBe("unverified");
	});

	const BLOCKING: [string, string, string][] = [
		["top-level never", join(codex, "config.toml"), 'approval_policy = "never"\n'],
		["profile table never", join(codex, "config.toml"), '[profiles.x]\napproval_policy = "never"\n'],
		["profile file never", join(codex, "ci.config.toml"), 'approval_policy = "never"\n'],
		["granular policy", join(codex, "config.toml"), "[approval_policy.granular]\nrules = false\n"],
		["profile file hooks off", join(codex, "ci.config.toml"), "[features]\nhooks = false\n"],
		["project hooks off", join("project", ".codex", "config.toml"), "[features]\nhooks = false\n"],
		["project never", join("project", ".codex", "config.toml"), 'approval_policy = "never"\n'],
		["system never", join("sysroot", "etc", "codex", "config.toml"), 'approval_policy = "never"\n'],
		["system hooks off", join("sysroot", "etc", "codex", "config.toml"), "[features]\nhooks = false\n"],
	];

	test.each(BLOCKING)("%s gives missing", (_name, rel, toml) => {
		put(join(world.home, rel), toml);
		expect(kindOf("codex")).toBe("missing");
	});

	test("a layer that is not valid TOML gives missing", () => {
		put(join(project, ".codex", "config.toml"), "= not toml [");
		expect(kindOf("codex")).toBe("missing");
	});

	test("an AI reviewer in a project layer is refused", () => {
		put(join(project, ".codex", "config.toml"), 'approvals_reviewer = "auto_review"\n');
		expect(kindOf("codex")).toBe("refused");
	});

	test("an AI reviewer in a profile file is refused", () => {
		put(join(world.home, ".codex", "ci.config.toml"), 'approvals_reviewer = "auto_review"\n');
		expect(kindOf("codex")).toBe("refused");
	});

	test("a config that exists but cannot be read gives missing", () => {
		const file = put(join(world.home, ".codex", "config.toml"), "");
		chmodSync(file, 0o000);
		try {
			expect(kindOf("codex")).toBe(process.getuid?.() === 0 ? "unverified" : "missing");
		} finally {
			chmodSync(file, 0o600);
		}
	});
});

describe("codex home folder", () => {
	test("a folder that cannot be listed gives missing", async () => {
		await adapter("codex").add(world.launcher);
		const dir = join(world.home, ".codex");
		chmodSync(dir, 0o300);
		try {
			expect(kindOf("codex")).toBe(process.getuid?.() === 0 ? "unverified" : "missing");
		} finally {
			chmodSync(dir, 0o700);
		}
	});
});

describe("qwen layers", () => {
	beforeEach(async () => {
		await adapter("qwen").add(world.launcher);
	});

	test("an installed adapter with no other layer is ready", () => {
		expect(kindOf("qwen")).toBe("ready");
	});

	const BLOCKING: [string, string, object][] = [
		["user disableAllHooks", join(".qwen", "settings.json"), { disableAllHooks: true }],
		["project disableAllHooks", join("project", ".qwen", "settings.json"), { disableAllHooks: true }],
		["system disableAllHooks", join("sysroot", "etc", "qwen-code", "settings.json"), { disableAllHooks: true }],
		["system defaults disableAllHooks", join("sysroot", "etc", "qwen-code", "system-defaults.json"), { disableAllHooks: true }],
		["project hooks.disabled", join("project", ".qwen", "settings.json"), { hooks: { disabled: ["v1:PreToolUse:run_shell_command:0123456789abcdef"] } }],
	];

	test.each(BLOCKING)("%s gives missing", (_name, rel, doc) => {
		const file = join(world.home, rel);
		const before = existsSync(file) ? world.readJson(file) : {};
		put(file, { ...before, ...doc });
		expect(kindOf("qwen")).toBe("missing");
	});

	test("an entry with enabled false gives missing", () => {
		const file = join(world.home, ".qwen", "settings.json");
		const doc = world.readJson(file);
		for (const g of doc.hooks?.PreToolUse ?? []) for (const h of g.hooks) h.enabled = false;
		put(file, doc);
		expect(kindOf("qwen")).toBe("missing");
	});

	test("QWEN_CODE_SYSTEM_SETTINGS_PATH moves the system layer", () => {
		const alt = join(world.home, "alt-system.json");
		put(alt, { disableAllHooks: true });
		expect(kindOf("qwen", { QWEN_CODE_SYSTEM_SETTINGS_PATH: alt })).toBe("missing");
	});

	test("an empty QWEN_CODE_SYSTEM_SETTINGS_PATH keeps the default system layer", () => {
		put(join(root, "etc", "qwen-code", "settings.json"), { disableAllHooks: true });
		expect(kindOf("qwen", { QWEN_CODE_SYSTEM_SETTINGS_PATH: "" })).toBe("missing");
	});

	test("a layer that is not valid JSON gives missing", () => {
		put(join(project, ".qwen", "settings.json"), "{nope");
		expect(kindOf("qwen")).toBe("missing");
	});

	test("QWEN_HOME moves the user folder for add, state and remove", async () => {
		const dir = join(world.home, "alt-qwen");
		mkdirSync(join(project, ".git"));
		mkdirSync(dir, { recursive: true });
		const env = { QWEN_HOME: dir };
		await adapter("qwen", env).add(world.launcher);
		expect(existsSync(join(dir, "settings.json"))).toBe(true);
		expect(kindOf("qwen", env)).toBe("ready");
		await adapter("qwen", env).remove();
		expect(kindOf("qwen", env)).toBe("missing");
	});
});

describe("hooks status", () => {
	test("keeps the app prompt ids out of the runtime lists", async () => {
		await adapter("claude").add(world.launcher);
		const result = await world.cli(["status", "--json"], { cwd: project });
		const parsed = JSON.parse(result.stdout);
		expect(parsed.runtimes.claude.enabled).toEqual([]);
		expect(parsed.appPrompt.find((e: { app: string }) => e.app === "claude").kind).toBeString();
		const text = await world.cli(["status"], { cwd: project });
		expect(text.stdout).not.toMatch(/^claude: .*pw-remote-approve/m);
	});
});

describe("codex requirements and managed defaults", () => {
	const requirements = join("sysroot", "etc", "codex", "requirements.toml");

	beforeEach(async () => {
		await adapter("codex").add(world.launcher);
	});

	test.each([
		["policies without on-request", 'allowed_approval_policies = ["never"]\n'],
		["hooks pinned off", "[features]\nhooks = false\n"],
		["managed hooks only", "allow_managed_hooks_only = true\n"],
	])("requirements with %s give missing", (_name, toml) => {
		put(join(world.home, requirements), toml);
		expect(kindOf("codex")).toBe("missing");
	});

	test("requirements that still allow on-request stay unverified", () => {
		put(join(world.home, requirements), 'allowed_approval_policies = ["on-request", "never"]\n');
		expect(kindOf("codex")).toBe("unverified");
	});

	test("requirements that allow only an AI reviewer are refused", () => {
		put(join(world.home, requirements), 'allowed_approvals_reviewers = ["auto_review"]\n');
		const state = adapter("codex").state();
		expect(state.kind).toBe("refused");
		expect(state.kind === "refused" && state.text).toContain('approvals_reviewer = "auto_review"');
	});

	test("requirements that allow the user as reviewer stay unverified", () => {
		put(join(world.home, requirements), 'allowed_approvals_reviewers = ["user", "auto_review"]\n');
		expect(kindOf("codex")).toBe("unverified");
	});

	test("managed defaults that set never give missing", () => {
		put(join(world.home, "sysroot", "etc", "codex", "managed_config.toml"), 'approval_policy = "never"\n');
		expect(kindOf("codex")).toBe("missing");
	});

	test("requirements that cannot be parsed give missing", () => {
		put(join(world.home, requirements), "= not toml [");
		expect(kindOf("codex")).toBe("missing");
	});

	test("on Windows the ProgramData requirements file is read", () => {
		const programData = join(world.home, "ProgramData");
		put(join(programData, "OpenAI", "Codex", "requirements.toml"), "[features]\nhooks = false\n");
		expect(kindOf("codex", { ProgramData: programData }, "win32")).toBe("missing");
	});
});

describe("windows managed settings", () => {
	const WARNING = (app: string) =>
		`Warning: dg cannot read the managed settings of ${app} on Windows. If a policy turns off hooks or prompts, no person sees this request. Use the link when you are not sure.`;

	test.each([
		["claude", "Claude Code"],
		["qwen", "Qwen Code"],
	])("%s is unverified, not ready, on Windows", async (app, label) => {
		await adapter(app).add(world.launcher);
		expect(kindOf(app)).toBe("ready");
		expect(adapter(app, {}, "win32").state()).toEqual({ kind: "unverified", warning: WARNING(label) });
	});

	test.each([
		["claude", "etc/claude-code/managed-settings.json"],
		["claude", "etc/claude-code/managed-settings.d/policy.json"],
		["qwen", "etc/qwen-code/settings.json"],
		["qwen", "etc/qwen-code/system-defaults.json"],
	])("%s does not read the Linux file %s on Windows", async (app, file) => {
		await adapter(app).add(world.launcher);
		put(join(root, file), { disableAllHooks: true });
		expect(kindOf(app)).toBe("missing");
		expect(kindOf(app, {}, "win32")).toBe("unverified");
	});

	test("a file layer that turns hooks off still gives missing on Windows", async () => {
		await adapter("claude").add(world.launcher);
		put(join(project, ".claude", "settings.json"), { disableAllHooks: true });
		expect(kindOf("claude", {}, "win32")).toBe("missing");
	});

	test("an adapter that is not installed stays missing on Windows", () => {
		expect(kindOf("claude", {}, "win32")).toBe("missing");
	});
});

describe("grok", () => {
	test("has no adapter", () => {
		expect(appPromptAdapters({ env: {}, home: world.home, cwd: project, systemRoot: root }).map((a) => a.app)).not.toContain("grok");
	});
});
