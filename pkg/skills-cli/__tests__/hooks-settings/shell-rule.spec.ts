import { describe, expect, test } from "bun:test";
import { shellRuleCovers } from "../../src/hooks/settings/shell-rule";

const CLAUDE = { tools: ["Bash"], prefixStyle: false };
const QWEN = { tools: ["run_shell_command", "Bash"], prefixStyle: true };

describe("shellRuleCovers", () => {
	test.each([
		["Bash", "ls -la", true, true],
		["Bash(*)", "ls -la", true, true],
		["Read", "ls -la", false, false],
		["Bash(ls:*)", "ls -la", true, true],
		["Bash(ls:*)", "ls", true, true],
		["Bash(ls:*)", "lsof", false, false],
		["Bash(ls *)", "ls", true, true],
		["Bash(ls *)", "lsof", false, false],
		["Bash(ls*)", "lsof", true, true],
		["Bash(* --version)", "node --version", true, true],
		["Bash(git * main)", "git push origin main", true, true],
		["Bash(npm run build)", "npm run build", true, true],
		["Bash(npm run build)", "npm run build --watch", false, true],
		["Bash(git log * main)", "git log main", false, true],
		["Bash(a.c *)", "abc d", false, false],
		["Bash(ls", "ls", false, false],
		[7, "ls", false, false],
	])("%p and %p", (rule, command, claude, qwen) => {
		expect(shellRuleCovers(rule, command, CLAUDE)).toBe(claude);
		expect(shellRuleCovers(rule, command, QWEN)).toBe(qwen);
	});
});
