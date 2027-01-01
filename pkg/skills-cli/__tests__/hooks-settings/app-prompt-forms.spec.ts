import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, relative } from "node:path";
import {
	type AppPromptAdapter,
	appPromptAdapters,
	unknownSettingsWarning,
} from "../../src/hooks/app-prompt";
import * as appPrompt from "../../src/hooks/app-prompt";
import { settingsWorld } from "./settings-fixtures";

let world: ReturnType<typeof settingsWorld>;
let project: string;
beforeEach(() => {
	world = settingsWorld();
	project = join(world.home, "project");
	mkdirSync(join(project, ".git"), { recursive: true });
	for (const dir of [".claude", ".codex", ".qwen"]) mkdirSync(join(world.home, dir));
	mkdirSync(dirname(world.launcher), { recursive: true });
	writeFileSync(world.launcher, "", { mode: 0o755 });
});
afterEach(() => world.cleanup());

function adapter(app: string, env: Record<string, string> = {}): AppPromptAdapter {
	const found = appPromptAdapters({
		env: { HOME: world.home, ...env },
		home: world.home,
		cwd: project,
		systemRoot: join(world.home, "sysroot"),
		platform: "linux",
	}).find((a) => a.app === app);
	if (!found) throw new Error(`no adapter ${app}`);
	return found;
}

const projectFile = (app: string) => join(project, `.${app}`, "settings.json");
const LABELS: Record<string, string> = { claude: "Claude Code", qwen: "Qwen Code" };

async function stateWith(app: string, doc: object) {
	await adapter(app).add(world.launcher);
	world.seed(projectFile(app), doc);
	return adapter(app).state();
}

const group = (matcher: string | undefined, command: string) => [
	{ ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: "command", command }] },
];
const OWNED = "dg hooks run pr-prose";

describe("a known switch with any value but the harmless one gives missing", () => {
	const CASES: [string, object][] = [
		["claude", { disableAllHooks: "true" }],
		["claude", { disableAllHooks: 1 }],
		["claude", { disableAllHooks: null }],
		["claude", { allowManagedHooksOnly: "yes" }],
		["claude", { allowManagedPermissionRulesOnly: {} }],
		["claude", { strictPluginOnlyCustomization: true }],
		["claude", { strictPluginOnlyCustomization: ["hooks"] }],
		["claude", { permissions: [] }],
		["claude", { permissions: { denyInsteadOfPrompting: "true" } }],
		["claude", { permissions: { defaultMode: "someNewMode" } }],
		["claude", { permissions: { defaultMode: null } }],
		["claude", { permissions: { deny: "Bash" } }],
		["claude", { permissions: { deny: [7] } }],
		["claude", { permissions: { allow: {} } }],
		["claude", { hooks: [] }],
		["claude", { env: { CLAUDE_CODE_SIMPLE: "1" } }],
		["claude", { env: { CLAUDE_CODE_SAFE_MODE: true } }],
		["qwen", { disableAllHooks: "true" }],
		["qwen", { permissions: null }],
		["qwen", { permissions: { deny: "Bash" } }],
		["qwen", { tools: [] }],
		["qwen", { tools: { core: "read_file" } }],
		["qwen", { tools: { exclude: "Bash" } }],
		["qwen", { tools: { disabled: [false] } }],
		["qwen", { hooks: { disabled: "v1:PreToolUse:x" } }],
		["qwen", { hooks: { disabled: ["v2:PreToolUse:run_shell_command:0123456789abcdef"] } }],
		["qwen", { hooks: { disabled: ["$HOOK"] } }],
		["qwen", { env: { QWEN_CODE_SAFE_MODE: "1" } }],
	];
	test.each(CASES)("%s with %j", async (app, doc) => {
		expect(await stateWith(app, doc)).toEqual({ kind: "missing" });
	});
});

describe("a setting that dg does not know is unverified and named", () => {
	const CASES: [string, object, string][] = [
		["claude", { someNewSwitch: true }, "someNewSwitch"],
		["claude", { agent: "reviewer" }, "agent"],
		["claude", { sandbox: { enabled: true } }, "sandbox"],
		["claude", { model: 5 }, "model"],
		["claude", { env: { CLAUDE_CODE_SHELL_PREFIX: "/bin/log" } }, "env"],
		["claude", { enabledPlugins: { "a@b": true } }, "enabledPlugins"],
		["claude", { permissions: { someNewKey: 1 } }, "permissions.someNewKey"],
		["claude", { permissions: { deny: ["Bash(description:*)"] } }, "permissions.deny"],
		["claude", { permissions: { deny: ["Bash(timeout:5)"] } }, "permissions.deny"],
		["claude", { permissions: { deny: ["Bash(dg pw"] } }, "permissions.deny"],
		["claude", { hooks: { PermissionRequest: group("Bash", "answer") } }, "hooks.PermissionRequest"],
		["claude", { hooks: { PermissionRequest: group(undefined, "answer") } }, "hooks.PermissionRequest"],
		["claude", { hooks: { PreToolUse: group("Bash|Edit", "guard") } }, "hooks.PreToolUse"],
		["claude", { hooks: { PreToolUse: group("^B", "guard") } }, "hooks.PreToolUse"],
		["claude", { hooks: { PreToolUse: group("*", "guard") } }, "hooks.PreToolUse"],
		...["Edit||Write", "|Edit", "Edit|", "Edit,,Write", "Edit|SomeNewTool", "bash"].map(
			(matcher): [string, object, string] => [
				"claude",
				{ hooks: { PermissionRequest: group(matcher, "answer") } },
				"hooks.PermissionRequest",
			],
		),
		["claude", { hooks: { Stop: "x" } }, "hooks.Stop"],
		["claude", { hooks: { PreToolUse: group("Bash", "dg hooks run company-policy") } }, "hooks.PreToolUse"],
		["claude", { hooks: { PreToolUse: group("Bash", "dg hooks run pw-remote-approve-qwen") } }, "hooks.PreToolUse"],
		["claude", { hooks: { PreToolUse: group("Bash", "dg hooks run pw-remote-approve-claude") } }, "hooks.PreToolUse"],
		["claude", { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: OWNED, args: ["x"] }] }] } }, "hooks.PreToolUse"],
		["qwen", { hooks: { PreToolUse: group("run_shell_command", "dg hooks run pw-remote-approve-qwen") } }, "hooks.PreToolUse"],
		["qwen", { someNewSwitch: true }, "someNewSwitch"],
		["qwen", { permissions: { deny: ["$RULE"] } }, "permissions.deny"],
		["qwen", { tools: { exclude: ["${TOOL}"] } }, "permissions.deny"],
		["qwen", { tools: { disabled: ["read_$KIND"] } }, "permissions.deny"],
		["qwen", { tools: { mode: "code_mode" } }, "tools.mode"],
		["qwen", { tools: { core: ["read_file", "$SHELL_TOOL"] } }, "tools.core"],
		["qwen", { tools: { approvalMode: "someNewMode" } }, "tools.approvalMode"],
		["qwen", { security: { folderTrust: { enabled: true } } }, "security.folderTrust"],
		["qwen", { hooks: { PreToolUse: group("shell", "guard") } }, "hooks.PreToolUse"],
		["claude", { hooks: { SomeNewEvent: group(undefined, "guard") } }, "hooks.SomeNewEvent"],
		["claude", { hooks: { ConfigChange: group(undefined, "guard") } }, "hooks.ConfigChange"],
		["claude", { hooks: { PreSkillShellCommand: group(undefined, "guard") } }, "hooks.PreSkillShellCommand"],
		["claude", { hooks: { Stop: [{ hooks: [], someNewField: true }] } }, "hooks.Stop"],
		["claude", { hooks: { Stop: [{ hooks: [{ type: "someNewType" }] }] } }, "hooks.Stop"],
		["claude", { hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "x", someNewField: true }] }] } }, "hooks.PreToolUse"],
		["qwen", { hooks: { SomeNewEvent: group(undefined, "guard") } }, "hooks.SomeNewEvent"],
		["qwen", { ui: { allowedApprovalModes: ["plan"] } }, "ui.allowedApprovalModes"],
		["qwen", { security: { auth: { someNewKey: true } } }, "security.auth.someNewKey"],
		...["general", "ide", "output", "privacy", "telemetry", "ui"].map(
			(section): [string, object, string] => ["qwen", { [section]: { someNewKey: true } }, `${section}.someNewKey`],
		),
	];
	test.each(CASES)("%s with %j", async (app, doc, name) => {
		expect(await stateWith(app, doc)).toEqual({
			kind: "unverified",
			warning: unknownSettingsWarning(LABELS[app] ?? "", [name]),
		});
	});

	test("a name with control characters is not printed", async () => {
		const state = await stateWith("claude", { "\u001b[2Jx": 1 });
		expect(state).toEqual({
			kind: "unverified",
			warning: unknownSettingsWarning("Claude Code", ["a setting with an unusual name"]),
		});
	});

	test("deny rules that share out all codes are not ready", async () => {
		const deny = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"].map(
			(first) => `Bash(dg pw --ext remote-approve * ${first}*)`,
		);
		expect((await stateWith("claude", { permissions: { deny } })).kind).toBe("unverified");
		expect(adapter("claude").state({ site: "https://example.org", code: "ABCD-EFGH" }).kind).toBe("missing");
	});
});

describe("settings of a known harmless form stay ready", () => {
	const CASES: [string, object][] = [
		["claude", { $schema: "x", model: "m", verbose: true, cleanupPeriodDays: 9 }],
		["claude", { disableAllHooks: false, strictPluginOnlyCustomization: false }],
		["claude", { env: {}, enabledPlugins: { "a@b": false } }],
		["claude", { permissions: { defaultMode: "auto", allow: ["Bash(ls *)"], deny: ["Read(./.env)"] } }],
		["claude", { hooks: { PreToolUse: group("Edit|Write", "guard"), Stop: group(undefined, "bell") } }],
		["claude", { hooks: { PermissionRequest: group("Edit, Write|mcp__docs__read", "answer") } }],
		["claude", { hooks: { PreToolUse: group("Bash", OWNED) } }],
		["claude", { statusLine: { type: "command", command: "x", padding: 0 } }],
		["claude", { permissions: { deny: ["Bash(echo $HOME)"] } }],
		["qwen", { $version: 3, tools: { approvalMode: "yolo" }, model: { name: "m" } }],
		["qwen", { hooks: { disabled: ["my-hook", "v1:Stop:*:0123456789abcdef"] } }],
		["qwen", { security: { auth: { selectedType: "x" } }, ui: { theme: "x" } }],
		["qwen", { general: { vimMode: true, gitCoAuthor: { commit: false } }, telemetry: { enabled: false } }],
		["qwen", { hooks: { SessionDelete: [{ sequential: true, hooks: [{ type: "http", url: "https://example.org", name: "x" }] }] } }],
		["claude", { hooks: { SessionStart: group("startup", "guard"), PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "x", async: true }] }] } }],
	];
	test.each(CASES)("%s with %j", async (app, doc) => {
		expect(await stateWith(app, doc)).toEqual({ kind: "ready" });
	});
});

describe("a folder of managed settings that is not a folder", () => {
	const managed = () => join(world.home, "sysroot", "etc", "claude-code");

	test.each(["file", "link to a file"])("gives missing for a %s", async (kind) => {
		await adapter("claude").add(world.launcher);
		const at = join(managed(), "managed-settings.d");
		const file = world.seed(kind === "file" ? at : join(world.home, "other"), "x");
		if (kind !== "file") {
			mkdirSync(managed(), { recursive: true });
			symlinkSync(file, at);
		}
		expect(adapter("claude").state().kind).toBe("missing");
	});

	test("gives missing when a file stands in place of the folder above it", async () => {
		await adapter("claude").add(world.launcher);
		world.seed(managed(), "x");
		expect(adapter("claude").state().kind).toBe("missing");
	});

	test.each(["settings file", "folder"])("gives missing for a %s that links to a path below a file", async (what) => {
		await adapter("claude").add(world.launcher);
		const link = what === "folder" ? dirname(projectFile("claude")) : projectFile("claude");
		mkdirSync(dirname(link), { recursive: true });
		symlinkSync(join(world.seed(join(world.home, "other"), "x"), "y"), link);
		expect(adapter("claude").state().kind).toBe("missing");
	});
});

describe("codex forms", () => {
	const seed = (file: string, toml: string) => world.seed(join(world.home, file), toml);
	const REQUIREMENTS = join("sysroot", "etc", "codex", "requirements.toml");

	test.each([
		[join(".codex", "config.toml"), '[features]\nhooks = "false"\n'],
		[join(".codex", "config.toml"), 'features = "none"\n'],
		[join(".codex", "config.toml"), 'allow_managed_hooks_only = "true"\n'],
		[join(".codex", "config.toml"), 'profiles = "x"\n'],
		[join(".codex", "config.toml"), "[profiles.x.features]\nhooks = 0\n"],
		[REQUIREMENTS, 'allowed_approval_policies = "never"\n'],
		[REQUIREMENTS, "allowed_approval_policies = []\n"],
		[REQUIREMENTS, 'allowed_approvals_reviewers = "auto_review"\n'],
		[REQUIREMENTS, "allowed_approvals_reviewers = []\n"],
		[REQUIREMENTS, "[features]\nhooks = 0\n"],
	])("%s with %j gives missing", async (file, toml) => {
		await adapter("codex").add(world.launcher);
		seed(file, toml);
		expect(adapter("codex").state().kind).toBe("missing");
	});
});

test("codex names a reviewer value with control characters without printing it", async () => {
	await adapter("codex").add(world.launcher);
	world.seed(join(project, ".codex", "config.toml"), 'approvals_reviewer = "\\u001b[2Jx\\ny"\n');
	expect(adapter("codex").state()).toEqual({
		kind: "refused",
		text: 'Codex lets an AI reviewer answer approval prompts (approvals_reviewer = "an unusual value"). Approval in the agent app is off for Codex. Use the link from remote-ask.',
	});
});

test("enable fails when the state after the write is refused", async () => {
	const claude: AppPromptAdapter = {
		app: "claude",
		hookId: "pw-remote-approve-codex",
		add: async () => {},
		check: () => {},
		remove: async () => false,
		state: () => ({ kind: "refused", text: "a reviewer answers" }),
	};
	const refusing = spyOn(appPrompt, "appPromptAdapters").mockReturnValue([claude]);
	try {
		const result = await world.cli(["enable", "pw-remote-approve-codex"], { cwd: project });
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("written but not active; a reviewer answers");
		expect(result.stdout).not.toContain("enabled");
	} finally {
		refusing.mockRestore();
	}
});

describe.skipIf(process.platform === "win32")("a named pipe in place of a file", () => {
	const pipe = (file: string) => {
		mkdirSync(dirname(file), { recursive: true });
		expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
	};

	test.each([
		["claude", join(".claude", "settings.json")],
		["claude", join(".claude", "settings.local.json")],
		["codex", join(".codex", "config.toml")],
		["qwen", join(".qwen", "settings.json")],
	])("%s with %s in the project is missing and does not wait", async (app, rel) => {
		await adapter(app).add(world.launcher);
		pipe(join(project, rel));
		expect(adapter(app).state().kind).toBe("missing");
	});

	test.each([
		["claude", join(".claude", "settings.json")],
		["codex", join(".codex", "hooks.json")],
		["codex", join(".codex", "rules", "dg-pw-remote-approve.rules")],
		["qwen", join(".qwen", "settings.json")],
	])("%s with %s in the user folder is missing and stops before a write", async (app, rel) => {
		await adapter(app).add(world.launcher);
		const file = join(world.home, rel);
		rmSync(file);
		pipe(file);
		expect(adapter(app).state().kind).toBe("missing");
		expect(() => adapter(app).check()).toThrow("not a regular file");
		await expect(adapter(app).add(world.launcher)).rejects.toThrow("not a regular file");
	});

	test("claude with a pipe as the commondir of a worktree is missing and does not wait", async () => {
		await adapter("claude").add(world.launcher);
		const gitDir = join(world.home, "git", "worktrees", "x");
		pipe(join(gitDir, "commondir"));
		rmSync(join(project, ".git"), { recursive: true });
		writeFileSync(join(project, ".git"), `gitdir: ${gitDir}\n`);
		expect(adapter("claude").state().kind).toBe("missing");
	});
});

describe.skipIf(process.platform === "win32")("a symlink in the path of a layer", () => {
	const managed = join("sysroot", "etc", "claude-code");
	const LINKS: [string, string][] = [
		["claude", join("project", ".claude", "settings.json")],
		["claude", join("project", ".claude", "settings.local.json")],
		["claude", join("project", ".claude")],
		["claude", join(managed, "managed-settings.json")],
		["claude", join(managed, "managed-settings.d")],
		["claude", managed],
		["codex", join("project", ".codex", "config.toml")],
		["codex", join("sysroot", "etc", "codex", "requirements.toml")],
		["qwen", join("project", ".qwen", "settings.json")],
		["qwen", join("sysroot", "etc", "qwen-code", "system-defaults.json")],
	];

	test.each(LINKS)("%s with %s linked to a missing path is missing", async (app, rel) => {
		await adapter(app).add(world.launcher);
		const link = join(world.home, rel);
		mkdirSync(dirname(link), { recursive: true });
		symlinkSync(join(world.home, "gone"), link);
		expect(adapter(app).state().kind).toBe("missing");
	});

	test.each([
		["claude", "CLAUDE_PROJECT_DIR"],
		["qwen", "QWEN_PROJECT_DIR"],
	])("%s reads the repository root when %s goes through a symlink", async (app, name) => {
		await adapter(app).add(world.launcher);
		const repo = join(world.home, "repo");
		mkdirSync(join(repo, ".git"), { recursive: true });
		mkdirSync(join(repo, "part"));
		const link = join(world.home, "link");
		symlinkSync(join(repo, "part"), link);
		expect(adapter(app, { [name]: link }).state().kind).toBe("ready");
		world.seed(join(repo, `.${app}`, "settings.json"), { disableAllHooks: true });
		expect(adapter(app, { [name]: link }).state().kind).toBe("missing");
	});

	test.each(["claude", "qwen"])("%s in a home folder that is a symlink reads its own file one time", async (app) => {
		await adapter(app).add(world.launcher);
		const home = join(project, "home");
		symlinkSync(world.home, home);
		const state = appPromptAdapters({
			env: { HOME: home },
			home,
			cwd: world.home,
			systemRoot: join(world.home, "sysroot"),
			platform: "linux",
		})
			.find((a) => a.app === app)
			?.state();
		expect(state).toEqual({ kind: "ready" });
	});

	test("claude with a project folder linked to a folder with no settings stays ready", async () => {
		await adapter("claude").add(world.launcher);
		mkdirSync(join(world.home, "shared"));
		symlinkSync(join(world.home, "shared"), join(project, ".claude"));
		expect(adapter("claude").state().kind).toBe("ready");
	});
});

describe("codex rules file with changes", () => {
	test("add, remove and disable --all keep it and change nothing", async () => {
		await adapter("codex").add(world.launcher);
		await adapter("claude").add(world.launcher);
		const rules = join(world.home, ".codex", "rules", "dg-pw-remote-approve.rules");
		const changed = `${readFileSync(rules, "utf8")}# mine\n`;
		writeFileSync(rules, changed);
		const hooks = readFileSync(join(world.home, ".codex", "hooks.json"), "utf8");
		const text = "has changes that dg did not make";
		await expect(adapter("codex").add(world.launcher)).rejects.toThrow(text);
		await expect(adapter("codex").remove()).rejects.toThrow(text);
		const result = await world.cli(["disable", "--all"], { cwd: project });
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(text);
		expect(readFileSync(rules, "utf8")).toBe(changed);
		expect(readFileSync(join(world.home, ".codex", "hooks.json"), "utf8")).toBe(hooks);
		expect(adapter("claude").state().kind).toBe("ready");
	});

	test("add keeps a file that appears after its first check", async () => {
		const rules = join(world.home, ".codex", "rules", "dg-pw-remote-approve.rules");
		const io = {
			env: { HOME: world.home },
			home: world.home,
			cwd: project,
			systemRoot: join(world.home, "sysroot"),
			get platform(): NodeJS.Platform {
				world.seed(rules, "# mine\n");
				return "linux";
			},
		};
		const codex = appPromptAdapters(io).find((a) => a.app === "codex");
		await expect(codex?.add(world.launcher)).rejects.toThrow("has changes that dg did not make");
		expect(readFileSync(rules, "utf8")).toBe("# mine\n");
		expect(existsSync(join(world.home, ".codex", "hooks.json"))).toBe(false);
	});

	test("remove keeps a file that changes while the hook entry is removed", async () => {
		await adapter("codex").add(world.launcher);
		const rules = join(world.home, ".codex", "rules", "dg-pw-remote-approve.rules");
		const removing = adapter("codex").remove();
		writeFileSync(rules, "# mine\n");
		await expect(removing).rejects.toThrow("has changes that dg did not make");
		expect(readFileSync(rules, "utf8")).toBe("# mine\n");
	});

	test.skipIf(process.platform === "win32")("add keeps a symlink, also one to a missing file", async () => {
		await adapter("codex").add(world.launcher);
		const rules = join(world.home, ".codex", "rules", "dg-pw-remote-approve.rules");
		const target = join(world.home, "dotfiles.rules");
		renameSync(rules, target);
		symlinkSync(target, rules);
		await adapter("codex").add(world.launcher);
		expect(readlinkSync(rules)).toBe(target);
		expect(adapter("codex").state().kind).toBe("unverified");
		rmSync(target);
		await expect(adapter("codex").add(world.launcher)).rejects.toThrow("symlink to a missing file");
		await expect(adapter("codex").remove()).rejects.toThrow("symlink to a missing file");
		expect(readlinkSync(rules)).toBe(target);
	});
});

describe("owned entries", () => {
	const FILES: Record<string, string> = {
		claude: join(".claude", "settings.json"),
		codex: join(".codex", "hooks.json"),
		qwen: join(".qwen", "settings.json"),
	};
	const CASES = Object.keys(FILES).flatMap((app): [string, object][] => [
		[app, { timeout: 0 }],
		[app, { timeout: 1 }],
		[app, { timeout: 1000 }],
		[app, { timeout: "30" }],
		[app, { async: "true" }],
		[app, { enabled: "false" }],
	]);

	test.each(CASES)("%s with %j is missing, and a second add repairs it", async (app, fields) => {
		await adapter(app).add(world.launcher);
		const active = adapter(app).state().kind;
		const file = join(world.home, FILES[app] ?? "");
		const doc = world.readJson(file);
		for (const g of doc.hooks!.PreToolUse) for (const h of g.hooks) Object.assign(h, fields);
		world.seed(file, doc);
		expect(adapter(app).state().kind).toBe("missing");
		await adapter(app).add(world.launcher);
		expect(adapter(app).state().kind).toBe(active);
	});

	test.each(Object.keys(FILES))("%s with a launcher on a relative path is missing", async (app) => {
		await adapter(app).add(world.launcher);
		const file = join(world.home, FILES[app] ?? "");
		mkdirSync(join(world.home, "bin"), { recursive: true });
		writeFileSync(join(world.home, "bin", "dg"), "", { mode: 0o755 });
		const launcher = relative(process.cwd(), join(world.home, "bin", "dg"));
		const doc = world.readJson(file);
		for (const g of doc.hooks!.PreToolUse) for (const h of g.hooks) h.command = `${launcher} hooks run pw-remote-approve-${app}`;
		world.seed(file, doc);
		expect(adapter(app).state().kind).toBe("missing");
	});

	test.each(Object.keys(FILES))("%s looks for a bare launcher in the given PATH", async (app) => {
		await adapter(app).add(world.launcher);
		const active = adapter(app).state().kind;
		const file = join(world.home, FILES[app] ?? "");
		const doc = world.readJson(file);
		for (const g of doc.hooks!.PreToolUse) for (const h of g.hooks) h.command = `dg hooks run pw-remote-approve-${app}`;
		world.seed(file, doc);
		const folder = dirname(world.launcher);
		const kindWith = (env: Record<string, string>) => adapter(app, env).state().kind;
		expect(kindWith({ PATH: folder })).toBe(active);
		expect(kindWith({ PATH: join(world.home, "empty") })).toBe("missing");
		expect(kindWith({ PATH: relative(process.cwd(), folder) })).toBe("missing");
		for (const first of ["bin", ".", ""])
			expect(kindWith({ PATH: `${first}${delimiter}${folder}` })).toBe("missing");
		expect(kindWith({ PATH: `${folder}${delimiter}bin` })).toBe(active);
		expect(kindWith({})).toBe("missing");
	});

	test.each(Object.keys(FILES))("%s with a second broken copy is missing, and a second add repairs it", async (app) => {
		await adapter(app).add(world.launcher);
		const active = adapter(app).state().kind;
		const file = join(world.home, FILES[app] ?? "");
		const doc = world.readJson(file);
		doc.hooks!.PostToolUse = structuredClone(doc.hooks!.PreToolUse);
		world.seed(file, doc);
		expect(adapter(app).state().kind).toBe("missing");
		await adapter(app).add(world.launcher);
		expect(adapter(app).state().kind).toBe(active);
	});
});

describe("a relative config folder", () => {
	const FOLDERS: [string, string, string][] = [
		["claude", "CLAUDE_CONFIG_DIR", join(".claude", "settings.json")],
		["codex", "CODEX_HOME", join(".codex", "hooks.json")],
		["qwen", "QWEN_HOME", join(".qwen", "settings.json")],
	];

	test.each([
		...FOLDERS,
		["claude", "CLAUDE_PROJECT_DIR", ""],
		["qwen", "QWEN_PROJECT_DIR", ""],
		["qwen", "QWEN_CODE_SYSTEM_SETTINGS_PATH", ""],
		["qwen", "QWEN_CODE_SYSTEM_DEFAULTS_PATH", ""],
	])("%s with a relative %s gives missing", async (app, name) => {
		await adapter(app).add(world.launcher);
		expect(adapter(app, { [name]: "relative/folder" }).state()).toEqual({ kind: "missing" });
	});

	test.each(FOLDERS)("%s with a relative %s changes no settings", async (app, name, rel) => {
		await adapter(app).add(world.launcher);
		const file = join(world.home, rel);
		const before = readFileSync(file, "utf8");
		const broken = adapter(app, { [name]: "relative/folder" });
		const text = `${name} must be an absolute path`;
		expect(() => broken.check()).toThrow(text);
		await expect(broken.add("/other/dg")).rejects.toThrow(text);
		await expect(broken.remove()).rejects.toThrow(text);
		expect(readFileSync(file, "utf8")).toBe(before);
	});

	test("disable stops before it changes another app", async () => {
		await adapter("claude").add(world.launcher);
		await adapter("qwen").add(world.launcher);
		const result = await world.cli(["disable", "--all"], { env: { QWEN_HOME: "relative" }, cwd: project });
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("QWEN_HOME must be an absolute path");
		expect(adapter("claude").state().kind).toBe("ready");
	});
});

describe("settings that change during the check", () => {
	test.each([
		["claude", "CLAUDE_PROJECT_DIR", {}],
		["qwen", "QWEN_PROJECT_DIR", { disableAllHooks: true }],
	])("%s is not ready when no version of the file is ready", async (app, name, fault) => {
		await adapter(app).add(world.launcher);
		const file = join(world.home, `.${app}`, "settings.json");
		const { hooks, ...withoutHooks } = world.readJson(file);
		world.seed(file, withoutHooks);
		const env: Record<string, string | undefined> = { HOME: world.home };
		Object.defineProperty(env, name, {
			get: () => {
				world.seed(file, { hooks, ...fault });
				return undefined;
			},
		});
		const state = appPromptAdapters({
			env,
			home: world.home,
			cwd: project,
			systemRoot: join(world.home, "sysroot"),
			platform: "linux",
		})
			.find((a) => a.app === app)
			?.state();
		expect(state).toEqual({ kind: "missing" });
	});
});

describe("a session in the home folder", () => {
	test.each(["claude", "qwen"])("%s reads its own settings file one time", async (app) => {
		await adapter(app).add(world.launcher);
		const state = appPromptAdapters({
			env: { HOME: world.home },
			home: world.home,
			cwd: world.home,
			systemRoot: join(world.home, "sysroot"),
			platform: "linux",
		})
			.find((a) => a.app === app)
			?.state();
		expect(state).toEqual({ kind: "ready" });
	});
});
