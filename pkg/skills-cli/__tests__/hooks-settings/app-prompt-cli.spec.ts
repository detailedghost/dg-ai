import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DoctorContext } from "../../src/doctor/types";
import { hooksChecks } from "../../src/hooks/doctor";
import { HOOKS } from "../../src/hooks/manifest";
import { settingsWorld } from "./settings-fixtures";

const IDS = ["claude", "codex", "qwen"].map((app) => `pw-remote-approve-${app}`);
const ASK = "Bash(dg pw --ext remote-approve:*)";
const WARNING =
	"Warning: dg cannot see every Codex setting. If an AI reviewer answers approval prompts in this session, no person sees this request. Use the link when you are not sure.";

let world: ReturnType<typeof settingsWorld>;
let codexHome: string;
let qwenFile: string;
let rules: string;
beforeEach(() => {
	world = settingsWorld();
	codexHome = join(world.home, ".codex");
	qwenFile = join(world.home, ".qwen", "settings.json");
	rules = join(codexHome, "rules", "dg-pw-remote-approve.rules");

	mkdirSync(dirname(world.launcher), { recursive: true });
	writeFileSync(world.launcher, "", { mode: 0o755 });
});
afterEach(() => world.cleanup());

const seedAll = () => {
	world.seed(world.paths.claude, { permissions: { ask: ["Bash(git push:*)"] } });
	mkdirSync(codexHome, { recursive: true });
	mkdirSync(join(world.home, ".qwen"), { recursive: true });
};

describe("enable", () => {
	test("with no runtime installed calls the adapter and prints no skip or no-runtime text", async () => {
		mkdirSync(join(world.home, ".qwen"), { recursive: true });
		const result = await world.cli(["enable", "pw-remote-approve-qwen"]);
		expect(result.code).toBe(0);
		expect(result.stdout + result.stderr).not.toContain("skipped (not supported)");
		expect(result.stdout + result.stderr).not.toContain("no supported runtime found");
		expect(world.has(qwenFile)).toBe(true);
	});

	test("ignores --runtime for an app prompt id", async () => {
		seedAll();
		const result = await world.cli(["enable", "pw-remote-approve-qwen", "--runtime", "claude"]);
		expect(result.code).toBe(0);
		expect(world.has(qwenFile)).toBe(true);
		expect(world.readJson(world.paths.claude).permissions).toEqual({ ask: ["Bash(git push:*)"] });
	});

	test("claude writes the ask string and the hook", async () => {
		seedAll();
		const result = await world.cli(["enable", "pw-remote-approve-claude"]);
		expect(result.code).toBe(0);
		expect(JSON.stringify(world.readJson(world.paths.claude))).toContain(ASK);
		expect(JSON.stringify(world.readJson(world.paths.claude))).toContain("hooks run pw-remote-approve-claude");
	});

	test("codex prints the warning", async () => {
		seedAll();
		const result = await world.cli(["enable", "pw-remote-approve-codex"]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(WARNING);
	});

	test("codex with an AI reviewer is refused before any write", async () => {
		seedAll();
		world.seed(join(codexHome, "config.toml"), 'approvals_reviewer = "auto_review"\n');
		const result = await world.cli(["enable", "pw-remote-approve-codex"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain('approvals_reviewer = "auto_review"');
		expect(result.stderr).toContain("Approval in the agent app is off for Codex.");
		expect(existsSync(rules)).toBe(false);
		expect(world.has(join(codexHome, "hooks.json"))).toBe(false);
	});

	test("a failure after an earlier adapter names the earlier change", async () => {
		world.seed(world.paths.claude, {});
		const result = await world.cli(["enable", "pw-remote-approve-claude", "pw-remote-approve-qwen"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("changed before the failure: app prompt claude");
	});

	test("an adapter failure prints the reason and exits 1", async () => {
		const result = await world.cli(["enable", "pw-remote-approve-claude"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("claude config folder");
	});

	test("app settings that cannot be read stop the command before any change", async () => {
		seedAll();
		world.seed(qwenFile, "{nope");
		const before = world.text(world.paths.claude);
		const result = await world.cli(["enable", "pr-confirm", "pw-remote-approve-claude", "pw-remote-approve-qwen"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(qwenFile);
		expect(world.text(world.paths.claude)).toBe(before);
	});

	test("claude with all hooks disabled reports settings that are not active", async () => {
		world.seed(world.paths.claude, { disableAllHooks: true });
		const result = await world.cli(["enable", "pw-remote-approve-claude"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("written but not active");
		expect(result.stdout).not.toContain("enabled");
	});

	test("codex with hooks turned off reports settings that are not active", async () => {
		seedAll();
		world.seed(join(codexHome, "config.toml"), "[features]\nhooks = false\n");
		const result = await world.cli(["enable", "pw-remote-approve-codex"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("written but not active");
	});

	test("--set gives the ids nothing", async () => {
		seedAll();
		const result = await world.cli(["enable", "pw-remote-approve-qwen", "--set", "locale=en-GB"]);
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("no enabled hook has that setting");
	});

	test("does not touch the runtime writers for these ids", async () => {
		seedAll();
		await world.cli(["enable", "pw-remote-approve-qwen"]);
		expect(world.has(join(codexHome, "hooks.json"))).toBe(false);
	});
});

describe("disable", () => {
	test("an id removes only that adapter", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		const result = await world.cli(["disable", "pw-remote-approve-qwen", "--runtime", "claude"]);
		expect(result.code).toBe(0);
		expect(JSON.stringify(world.readJson(qwenFile))).not.toContain("pw-remote-approve-qwen");
		expect(JSON.stringify(world.readJson(world.paths.claude))).toContain(ASK);
		expect(existsSync(rules)).toBe(true);
	});

	test("--all removes the ask string, the rules file and the hook entries", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		const result = await world.cli(["disable", "--all"]);
		expect(result.code).toBe(0);
		const claude = JSON.stringify(world.readJson(world.paths.claude));
		expect(claude).not.toContain(ASK);
		expect(claude).toContain("Bash(git push:*)");
		expect(claude).not.toContain("pw-remote-approve");
		expect(existsSync(rules)).toBe(false);
		expect(JSON.stringify(world.readJson(join(codexHome, "hooks.json")))).not.toContain("pw-remote-approve");
		expect(JSON.stringify(world.readJson(qwenFile))).not.toContain("pw-remote-approve");
	});

	test("--all --runtime claude leaves the codex and qwen adapters", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		await world.cli(["disable", "--all", "--runtime", "claude"]);
		expect(JSON.stringify(world.readJson(world.paths.claude))).not.toContain(ASK);
		expect(existsSync(rules)).toBe(true);
		expect(JSON.stringify(world.readJson(qwenFile))).toContain("pw-remote-approve-qwen");
	});

	test("--all --runtime codex calls only the codex adapter", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		await world.cli(["disable", "--all", "--runtime", "codex"]);
		expect(existsSync(rules)).toBe(false);
		expect(JSON.stringify(world.readJson(world.paths.claude))).toContain(ASK);
		expect(JSON.stringify(world.readJson(qwenFile))).toContain("pw-remote-approve-qwen");
	});

	test("--all --runtime opencode calls no adapter", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		await world.cli(["disable", "--all", "--runtime", "opencode"]);
		expect(existsSync(rules)).toBe(true);
		expect(JSON.stringify(world.readJson(world.paths.claude))).toContain(ASK);
	});

	test("--all keeps the claude pair of a profile that is not selected", async () => {
		seedAll();
		await world.cli(["enable", "pw-remote-approve-claude", "pr-confirm"]);
		const other = join(world.home, "other-profile");
		mkdirSync(other);
		await world.cli(["disable", "--all", "--runtime", "claude"], { env: { CLAUDE_CONFIG_DIR: other } });
		const text = JSON.stringify(world.readJson(world.paths.claude));
		expect(text).not.toContain("hooks run pr-confirm");
		expect(text).toContain("hooks run pw-remote-approve-claude");
		expect(text).toContain(ASK);
	});

	test.each([["--all"], ["pw-remote-approve-claude"]])("%s names an adapter that it removes while hooks are off", async (target) => {
		seedAll();
		await world.cli(["enable", "pw-remote-approve-claude"]);
		world.seed(world.paths.claude, { ...(world.readJson(world.paths.claude) as object), disableAllHooks: true });
		const result = await world.cli(["disable", target]);
		expect(result.stdout).toContain("app prompt claude: disabled pw-remote-approve-claude");
		expect(JSON.stringify(world.readJson(world.paths.claude))).not.toContain("remote-approve");
	});

	test.each([
		["qwen settings that are not JSON", () => world.seed(qwenFile, "{nope"), ["--all"]],
		["a claude ask list that is not an array", () => world.seed(world.paths.claude, { ...(world.readJson(world.paths.claude) as object), permissions: { ask: "x" } }), ["--all"]],
		["qwen settings that are not JSON, by id", () => world.seed(qwenFile, "{nope"), ["pw-remote-approve-codex", "pw-remote-approve-qwen"]],
	])("%s stop the command before any change", async (_name, spoil, args) => {
		seedAll();
		await world.cli(["enable", ...IDS, "pr-confirm"]);
		spoil();
		const files = [world.paths.claude, world.paths.codex, rules];
		const before = files.map((file) => world.text(file));
		const result = await world.cli(["disable", ...args]);
		expect(result.code).toBe(1);
		expect(files.map((file) => existsSync(file) && world.text(file))).toEqual(before);
	});

	test("an id with no config folder is a no-op", async () => {
		const result = await world.cli(["disable", "pw-remote-approve-qwen"]);
		expect(result.code).toBe(0);
		expect(world.has(qwenFile)).toBe(false);
	});
});

describe("status", () => {
	test("prints one app prompt line for each adapter", async () => {
		seedAll();
		await world.cli(["enable", "pw-remote-approve-claude"]);
		const result = await world.cli(["status"]);
		const lines = result.stdout.split("\n").filter((l) => l.startsWith("app prompt "));
		expect(lines).toEqual([
			"app prompt claude: ready",
			"app prompt codex: missing",
			"app prompt qwen: missing",
		]);
	});

	test("--json gets the appPrompt key", async () => {
		seedAll();
		const result = await world.cli(["status", "--json"]);
		expect(JSON.parse(result.stdout).appPrompt).toEqual([
			{ app: "claude", kind: "missing" },
			{ app: "codex", kind: "missing" },
			{ app: "qwen", kind: "missing" },
		]);
	});

	test("a bare status leaves the entries in place", async () => {
		seedAll();
		await world.cli(["enable", ...IDS]);
		const before = JSON.stringify(world.readJson(world.paths.claude));
		await world.cli(["status"]);
		expect(JSON.stringify(world.readJson(world.paths.claude))).toBe(before);
	});
});

describe("other commands leave the entries", () => {
	test("enable pr-confirm keeps the claude entries", async () => {
		seedAll();
		await world.cli(["enable", "pw-remote-approve-claude"]);
		await world.cli(["enable", "pr-confirm", "--runtime", "claude"]);
		const text = JSON.stringify(world.readJson(world.paths.claude));
		expect(text).toContain(ASK);
		expect(text).toContain("pw-remote-approve-claude");
	});

	test("the doctor hooks checks report no stale entry", async () => {
		seedAll();
		mkdirSync(join(world.dgHome, "bin"), { recursive: true });
		await Bun.write(world.launcher, "");
		await world.cli(["enable", ...IDS]);
		const stale = hooksChecks.find((c) => c.id === "stale-entries");
		const ctx = {
			home: world.home,
			env: { DG_HOME: world.dgHome, PATH: "" },
			paths: {},
			installedVersion: "0.0.0",
			memo: <T>(_key: string, make: () => T) => make(),
		} as unknown as DoctorContext;
		const result = await stale?.run(ctx);
		expect(result?.status).toBe("ok");
	});
});

describe("list", () => {
	test("shows the app name in the third column of the rows", async () => {
		const result = await world.cli(["list"]);
		const rows = new Map(result.stdout.split("\n").filter(Boolean).map((l) => [l.split("\t")[0], l.split("\t")]));
		for (const app of ["claude", "codex", "qwen"])
			expect(rows.get(`pw-remote-approve-${app}`)?.[2]).toBe(app);
		expect(rows.get("strip-ai-coauthors")?.[2]).toBe("git");
		expect(rows.get("spelling")?.[2]).toBe("claude,codex,opencode");
	});

	test("the manifest holds the three rows", () => {
		expect(HOOKS.filter((h) => h.id.startsWith("pw-remote-approve-")).map((h) => h.id)).toEqual(IDS);
	});
});
