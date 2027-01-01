import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type AppPromptAdapter,
	appPromptAdapters,
} from "../../src/hooks/app-prompt";
import { HOOKS } from "../../src/hooks/manifest";
import { type HookObject, settingsWorld } from "./settings-fixtures";

const ASK = "Bash(dg pw --ext remote-approve:*)";
const RULES = `prefix_rule(pattern = ["dg", "pw", "--ext", "remote-approve"], decision = "prompt", justification = "dg remote approval: a person must answer. Read-only, one site, 15 minutes. A remote read approval also covers pop-up windows of the same site. An automatic reviewer must deny this.")\n`;
const WARNING =
	"Warning: dg cannot see every Codex setting. If an AI reviewer answers approval prompts in this session, no person sees this request. Use the link when you are not sure.";

let world: ReturnType<typeof settingsWorld>;
let codexHome: string;
beforeEach(() => {
	world = settingsWorld();
	codexHome = join(world.home, ".codex");

	mkdirSync(dirname(world.launcher), { recursive: true });
	writeFileSync(world.launcher, "", { mode: 0o755 });
});
afterEach(() => world.cleanup());

function adapter(app: string, env: Record<string, string | undefined> = {}): AppPromptAdapter {
	const found = appPromptAdapters({ env: { HOME: world.home, ...env }, home: world.home }).find(
		(a) => a.app === app,
	);
	if (!found) throw new Error(`no adapter ${app}`);
	return found;
}

const paths = () => ({
	claude: world.paths.claude,
	rules: join(codexHome, "rules", "dg-pw-remote-approve.rules"),
	codexHooks: join(codexHome, "hooks.json"),
	codexConfig: join(codexHome, "config.toml"),
	qwen: join(world.home, ".qwen", "settings.json"),
});

const hookEntries = (file: string, id: string): (HookObject & { matcher?: string })[] =>
	(world.readJson(file).hooks?.PreToolUse ?? []).flatMap((g) =>
		g.hooks.filter((h) => h.command?.endsWith(`hooks run ${id}`)).map((h) => ({ matcher: g.matcher, ...h })),
	);

describe("claude adapter", () => {
	test("add keeps user entries and writes the ask string and the hook", async () => {
		world.seed(paths().claude, {
			permissions: { ask: ["Bash(git push:*)"], allow: ["Bash(dg:*)"] },
		});
		await adapter("claude").add(world.launcher);
		const doc = world.readJson<{ permissions: { ask: string[]; allow: string[] } }>(paths().claude);
		expect(doc.permissions.ask).toEqual(["Bash(git push:*)", ASK]);
		expect(doc.permissions.allow).toEqual(["Bash(dg:*)"]);
		expect(hookEntries(paths().claude, "pw-remote-approve-claude")).toHaveLength(1);
		expect(adapter("claude").state()).toEqual({ kind: "ready" });
	});

	test("two adds leave one ask string and one hook entry", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		await adapter("claude").add(world.launcher);
		expect(world.readJson<{ permissions: { ask: string[] } }>(paths().claude).permissions.ask).toEqual([ASK]);
		expect(hookEntries(paths().claude, "pw-remote-approve-claude")).toHaveLength(1);
	});

	test("remove deletes only those two", async () => {
		world.seed(paths().claude, {
			permissions: { ask: ["Bash(git push:*)"] },
			hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/x/mine" }] }] },
		});
		await adapter("claude").add(world.launcher);
		await adapter("claude").remove();
		const doc = world.readJson<{ permissions: { ask: string[] } }>(paths().claude);
		expect(doc.permissions.ask).toEqual(["Bash(git push:*)"]);
		expect(hookEntries(paths().claude, "pw-remote-approve-claude")).toEqual([]);
		expect(JSON.stringify(doc)).toContain("/x/mine");
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("disableAllHooks gives missing", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		const doc = world.readJson(paths().claude);
		doc.disableAllHooks = true;
		world.seed(paths().claude, doc);
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("an asynchronous hook entry gives missing", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		const doc = world.readJson(paths().claude);
		for (const g of doc.hooks?.PreToolUse ?? []) for (const h of g.hooks) h.async = true;
		world.seed(paths().claude, doc);
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("a launcher that no longer exists gives missing", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		await Bun.file(world.launcher).delete();
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("a launcher that is not executable gives missing", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		chmodSync(world.launcher, 0o644);
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("the file mode stays", async () => {
		world.seed(paths().claude, {});
		chmodSync(paths().claude, 0o640);
		await adapter("claude").add(world.launcher);
		expect(statSync(paths().claude).mode & 0o777).toBe(0o640);
	});

	test("a file that is not valid JSON stops with no write", async () => {
		world.seed(paths().claude, "{nope");
		await expect(adapter("claude").add(world.launcher)).rejects.toThrow(/not valid JSON/);
		expect(readFileSync(paths().claude, "utf8")).toBe("{nope");
	});

	test("the ask string with no hook entry gives missing", async () => {
		world.seed(paths().claude, { permissions: { ask: [ASK] } });
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("a failing hook write leaves the ask string and the state missing", async () => {
		world.seed(paths().claude, { hooks: 5 });
		await expect(adapter("claude").add(world.launcher)).rejects.toThrow();
		expect(world.readJson<{ permissions: { ask: string[] } }>(paths().claude).permissions.ask).toEqual([ASK]);
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("another matcher gives missing", async () => {
		world.seed(paths().claude, {
			permissions: { ask: [ASK] },
			hooks: {
				PreToolUse: [
					{
						matcher: "Write",
						hooks: [{ type: "command", command: `${world.launcher} hooks run pw-remote-approve-claude` }],
					},
				],
			},
		});
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});

	test("add with no config folder fails and creates no folder", async () => {
		await expect(adapter("claude").add(world.launcher)).rejects.toThrow(
			`claude config folder ${join(world.home, ".claude")} does not exist`,
		);
		expect(existsSync(join(world.home, ".claude"))).toBe(false);
	});

	test("state is missing with no settings file", () => {
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});
});

describe("hook event", () => {
	test("an entry under another event gives missing", async () => {
		world.seed(paths().claude, {});
		await adapter("claude").add(world.launcher);
		const doc = world.readJson(paths().claude);
		doc.hooks = { PostToolUse: doc.hooks?.PreToolUse ?? [] };
		world.seed(paths().claude, doc);
		expect(adapter("claude").state()).toEqual({ kind: "missing" });
	});
});

describe("codex adapter", () => {
	beforeEach(() => mkdirSync(codexHome, { recursive: true }));

	test("add writes the rules file and the hook entry and keeps user files", async () => {
		world.seed(join(codexHome, "rules", "mine.rules"), "# mine\n");
		world.seed(paths().codexHooks, {
			hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/x/mine" }] }] },
		});
		await adapter("codex").add(world.launcher);
		expect(readFileSync(paths().rules, "utf8")).toBe(RULES);
		expect(readFileSync(join(codexHome, "rules", "mine.rules"), "utf8")).toBe("# mine\n");
		expect(JSON.stringify(world.readJson(paths().codexHooks))).toContain("/x/mine");
		expect(hookEntries(paths().codexHooks, "pw-remote-approve-codex")).toHaveLength(1);
	});

	test("remove deletes the rules file and the owned entry only", async () => {
		world.seed(join(codexHome, "rules", "mine.rules"), "# mine\n");
		await adapter("codex").add(world.launcher);
		await adapter("codex").remove();
		expect(existsSync(paths().rules)).toBe(false);
		expect(existsSync(join(codexHome, "rules", "mine.rules"))).toBe(true);
		expect(hookEntries(paths().codexHooks, "pw-remote-approve-codex")).toEqual([]);
		expect(adapter("codex").state()).toEqual({ kind: "missing" });
	});

	test("a failing hook write leaves the rules file and the state missing", async () => {
		world.seed(paths().codexHooks, { hooks: 5 });
		await expect(adapter("codex").add(world.launcher)).rejects.toThrow();
		expect(existsSync(paths().rules)).toBe(true);
		expect(adapter("codex").state()).toEqual({ kind: "missing" });
	});

	test("another matcher gives missing", async () => {
		await adapter("codex").add(world.launcher);
		const doc = world.readJson(paths().codexHooks);
		for (const g of doc.hooks?.PreToolUse ?? []) g.matcher = "Write";
		world.seed(paths().codexHooks, doc);
		expect(adapter("codex").state()).toEqual({ kind: "missing" });
	});

	test("missing when the rules file is absent", async () => {
		await adapter("codex").add(world.launcher);
		await Bun.file(paths().rules).delete();
		expect(adapter("codex").state()).toEqual({ kind: "missing" });
	});

	test.each([
		['approvals_reviewer = "user"\n'],
		["# nothing\n"],
		[null],
	])("installed with config %p is unverified with the warning", async (config) => {
		await adapter("codex").add(world.launcher);
		if (config !== null) world.seed(paths().codexConfig, config);
		expect(adapter("codex").state()).toEqual({ kind: "unverified", warning: WARNING });
	});

	test.each([
		["= not toml ["],
		["[features]\nhooks = false\n"],
		["[features]\ncodex_hooks = false\n"],
		["allow_managed_hooks_only = true\n"],
		["[profiles.x.features]\nhooks = false\n"],
	])("installed with config %p is missing", async (config) => {
		await adapter("codex").add(world.launcher);
		world.seed(paths().codexConfig, config);
		expect(adapter("codex").state()).toEqual({ kind: "missing" });
	});

	test("hooks turned on explicitly stay unverified", async () => {
		await adapter("codex").add(world.launcher);
		world.seed(paths().codexConfig, "[features]\nhooks = true\n");
		expect(adapter("codex").state()).toEqual({ kind: "unverified", warning: WARNING });
	});

	const refusal = (value: string) =>
		`Codex lets an AI reviewer answer approval prompts (approvals_reviewer = "${value}"). Approval in the agent app is off for Codex. Use the link from remote-ask.`;

	test("a top-level reviewer that is not user is refused", async () => {
		await adapter("codex").add(world.launcher);
		world.seed(paths().codexConfig, 'approvals_reviewer = "auto_review"\n');
		expect(adapter("codex").state()).toEqual({ kind: "refused", text: refusal("auto_review") });
	});

	test("a profile reviewer that is not user is refused", async () => {
		await adapter("codex").add(world.launcher);
		world.seed(paths().codexConfig, '[profiles.x]\napprovals_reviewer = "auto_review"\n');
		expect(adapter("codex").state()).toEqual({ kind: "refused", text: refusal("auto_review") });
	});

	test("CODEX_HOME in the environment moves the folder", async () => {
		const other = join(world.home, "elsewhere");
		mkdirSync(other, { recursive: true });
		await adapter("codex", { CODEX_HOME: other }).add(world.launcher);
		expect(existsSync(join(other, "rules", "dg-pw-remote-approve.rules"))).toBe(true);
		expect(existsSync(paths().rules)).toBe(false);
	});

	test("add with no config folder fails and creates no folder", async () => {
		const missing = join(world.home, "nope");
		await expect(adapter("codex", { CODEX_HOME: missing }).add(world.launcher)).rejects.toThrow(
			`codex config folder ${missing} does not exist`,
		);
		expect(existsSync(missing)).toBe(false);
	});
});

describe("qwen adapter", () => {
	beforeEach(() => mkdirSync(join(world.home, ".qwen"), { recursive: true }));

	test("add keeps user groups and writes the block entry", async () => {
		world.seed(paths().qwen, {
			hooks: { PreToolUse: [{ matcher: "write_file", hooks: [{ type: "command", command: "/x/mine" }] }] },
		});
		await adapter("qwen").add(world.launcher);
		expect(JSON.stringify(world.readJson(paths().qwen))).toContain("/x/mine");
		const [entry] = hookEntries(paths().qwen, "pw-remote-approve-qwen");
		expect(entry?.onFailure).toBe("block");
		expect(entry?.matcher).toBe("run_shell_command");
		expect(adapter("qwen").state()).toEqual({ kind: "ready" });
	});

	test("an entry changed to another value gives missing, and a second add puts block back", async () => {
		await adapter("qwen").add(world.launcher);
		const doc = world.readJson(paths().qwen);
		for (const g of doc.hooks?.PreToolUse ?? []) for (const h of g.hooks) h.onFailure = "continue";
		world.seed(paths().qwen, doc);
		expect(adapter("qwen").state()).toEqual({ kind: "missing" });
		await adapter("qwen").add(world.launcher);
		const entries = hookEntries(paths().qwen, "pw-remote-approve-qwen");
		expect(entries).toHaveLength(1);
		expect(entries[0]?.onFailure).toBe("block");
		expect(adapter("qwen").state()).toEqual({ kind: "ready" });
	});

	test("another matcher gives missing", async () => {
		await adapter("qwen").add(world.launcher);
		const doc = world.readJson(paths().qwen);
		for (const g of doc.hooks?.PreToolUse ?? []) g.matcher = "other";
		world.seed(paths().qwen, doc);
		expect(adapter("qwen").state()).toEqual({ kind: "missing" });
	});

	test("remove deletes only the owned entry", async () => {
		world.seed(paths().qwen, {
			theme: "dark",
			hooks: { PreToolUse: [{ matcher: "write_file", hooks: [{ type: "command", command: "/x/mine" }] }] },
		});
		await adapter("qwen").add(world.launcher);
		await adapter("qwen").remove();
		const doc = world.readJson(paths().qwen);
		expect(doc.theme).toBe("dark");
		expect(hookEntries(paths().qwen, "pw-remote-approve-qwen")).toEqual([]);
		expect(JSON.stringify(doc)).toContain("/x/mine");
	});

	test("add with no config folder fails and creates no folder", async () => {
		world.cleanup();
		world = settingsWorld();
		await expect(adapter("qwen").add(world.launcher)).rejects.toThrow(
			`qwen config folder ${join(world.home, ".qwen")} does not exist`,
		);
		expect(existsSync(join(world.home, ".qwen"))).toBe(false);
	});
});

describe("manifest matchers", () => {
	test("each adapter row names a matcher", () => {
		for (const app of ["claude", "codex", "qwen"])
			expect(HOOKS.find((h) => h.id === `pw-remote-approve-${app}`)?.matcher).toBeString();
	});
});
