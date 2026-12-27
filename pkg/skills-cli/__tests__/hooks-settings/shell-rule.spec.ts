import { describe, expect, test } from "bun:test";
import {
	type CommandStep,
	shellRuleCanCover,
	shellRuleCovers,
	shellRuleIsUnclear,
} from "../../src/hooks/settings/shell-rule";

const CLAUDE = { tools: ["Bash"], prefixStyle: false, expandsVariables: false };
const QWEN = { tools: ["run_shell_command", "Bash"], prefixStyle: true, expandsVariables: true };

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

describe("a rule with many wildcards", () => {
	const COMMAND = "dg pw --ext remote-approve https://example.org ABCD-EFGH";
	test.each([
		[`Bash(${"*e".repeat(5)}${"*".repeat(8)}#)`, CLAUDE],
		[`Bash(${"* ".repeat(4)}${"*".repeat(8)}#)`, QWEN],
		[`${"*".repeat(12)}#`, QWEN],
	])("%p ends fast", (rule, dialect) => {
		const start = performance.now();
		expect(shellRuleCovers(rule, COMMAND, dialect)).toBe(false);
		expect(performance.now() - start).toBeLessThan(500);
	});
});

describe("shellRuleCanCover", () => {
	const shape: CommandStep[] = [
		...[..."go "].map((char) => ({ chars: new RegExp(char), repeats: false })),
		{ chars: /[a-c]/, repeats: true },
		{ chars: /[0-9]/, repeats: false },
	];
	test.each([
		["Bash", true, true],
		["Read", false, false],
		["Bash(go abca7)", true, true],
		["Bash(go 7)", false, false],
		["Bash(go abd7)", false, false],
		["Bash(go ab)", false, false],
		["Bash(go)", false, true],
		["Bash(go:*)", true, true],
		["Bash(* 7)", false, false],
		["Bash(*b*7)", true, true],
		["Bash(*7*b)", false, false],
		["Bash(*77)", false, false],
		["Bash(go a* *)", false, true],
	])("%p", (rule, claude, qwen) => {
		expect(shellRuleCanCover(rule, shape, CLAUDE)).toBe(claude);
		expect(shellRuleCanCover(rule, shape, QWEN)).toBe(qwen);
	});
});

describe("shellRuleIsUnclear", () => {
	test.each([
		["Bash(ls:*)", false],
		["Bash(ls *)", false],
		["Read(a:b)", false],
		["Bash(description:*x)", true],
		["Bash(description:*)", true],
		["Bash(description:x*)", true],
		["Bash(timeout : 5)", true],
		["Bash(a\\*b)", true],
		["bash(ls)", true],
		["Bash(ls", true],
		["Bash(ls) x", true],
		[7, true],
	])("%p gives %p", (rule, unclear) => {
		expect(shellRuleIsUnclear(rule, CLAUDE)).toBe(unclear);
	});
});
