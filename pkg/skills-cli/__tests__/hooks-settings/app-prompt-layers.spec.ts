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

function adapter(app: string, env: Record<string, string | undefined> = {}): AppPromptAdapter {
	const found = appPromptAdapters({
		env: { HOME: world.home, ...env },
		home: world.home,
		cwd: project,
		systemRoot: root,
	}).find((a) => a.app === app);
	if (!found) throw new Error(`no adapter ${app}`);
	return found;
}

const put = (file: string, content: string | object) =>
	world.seed(file, content);
const kindOf = (app: string, env: Record<string, string | undefined> = {}) =>
	adapter(app, env).state().kind;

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

	test("an entry set to ready by a harmless layer stays ready", () => {
		put(join(project, ".claude", "settings.json"), { permissions: { defaultMode: "acceptEdits" }, disableAllHooks: false });
		expect(kindOf("claude")).toBe("ready");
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

	test("a layer that is not valid JSON gives missing", () => {
		put(join(project, ".qwen", "settings.json"), "{nope");
		expect(kindOf("qwen")).toBe("missing");
	});

	test("QWEN_HOME moves the user folder for add, state and remove", async () => {
		const dir = join(world.home, "alt-qwen");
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
