import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readRepoFile } from "./test-support";

const SKILL_DIR = ["plugins", "dg", "skills", "clockout"];
const skill = readRepoFile(...SKILL_DIR, "SKILL.md");
const workflow = readRepoFile(...SKILL_DIR, "references", "workflow.md");
const calendar = readRepoFile(...SKILL_DIR, "references", "calendar.md");

type TreeNode = { name: string; commands?: TreeNode[] };

function shippedSubcommands(): string[] {
	const tree = JSON.parse(readRepoFile("pkg", "skills-cli", "src", "completion", "tree.json")) as { commands: TreeNode[] };
	const clockout = tree.commands.find((command) => command.name === "clockout");
	return (clockout?.commands ?? []).map((command) => command.name);
}

function skillFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		return statSync(path).isDirectory() ? skillFiles(path) : [path];
	});
}

describe("clockout skill", () => {
	test("frontmatter names the skill, stays short and limits tools", () => {
		expect(skill).toMatch(/^---\nname: clockout\ndescription: .{20,200}\n/);
		expect(skill).toContain("allowed-tools: Bash(dg:*), Bash(gh search:*), Bash(gh api user:*)\n");
		expect(skill).not.toMatch(/jira/i);
	});

	test("the doctor line names clockout, stash and pw", () => {
		expect(skill).toContain("If a step fails, run dg doctor clockout stash pw.");
	});

	test("the skill names every shipped subcommand and no other", () => {
		const shipped = shippedSubcommands();
		expect(shipped.length).toBeGreaterThan(0);
		const named = new Set([...skill.matchAll(/dg clockout ([a-z][a-z-]*)/g)].map((match) => match[1]));
		named.delete("--help");
		expect([...named].sort()).toEqual([...shipped].sort());
	});

	test("the skill stops for approval before any write", () => {
		expect(skill).toContain("STOP. Ask for approval.");
		expect(skill).toContain("Nothing reaches Clockify before the user approves.");
		expect(skill).toContain("dg stash -u clockout .json");
		expect(skill).toContain("the only file that `preview` and `apply` read");
	});

	test("approve applies without submitting, and approve and submit does both", () => {
		expect(skill).toMatch(/\| "approve", "looks good" \| Apply, then verify\. Do not submit\. \|/);
		expect(skill).toMatch(/\| "approve and submit" \| Apply, verify, then submit\. \|/);
	});

	test("a later submit re-runs verify before it submits", () => {
		expect(skill).toMatch(/\| "submit", after a verified apply \| Run verify again, then submit that week\. \|/);
	});

	test("an ambiguous or conditional approval stops and asks", () => {
		expect(skill).toMatch(/\| Approval with any condition, or unclear wording \| Stop after verify, or before submit\. Ask/);
	});

	test("the plan shows exactly 8h per weekday and 40h per week", () => {
		expect(skill).toContain("Every day totals 8.0 and the week totals 40.0, with existing time counted.");
		expect(skill).toContain("exactly 8h");
		expect(skill).toContain("40h");
	});

	test("a CLI refusal is relayed and never retried", () => {
		expect(skill).toContain("A CLI refusal is relayed to the user word for word. Do not retry it");
	});

	test("workflow.md names the plan shape and every output key", () => {
		for (const key of ["weekStart", "timeZone", "entries", "date", "project", "task", "description", "minutes"])
			expect(workflow).toContain(`"${key}"`);
		for (const key of [
			"weekEnd",
			"dates",
			"dailyTotals",
			"relevantProjects",
			"historyPatterns",
			"existing",
			"proposed",
			"total",
			"days",
			"totalHours",
			"exact",
			"created",
			"verification",
			"submitted",
			"week",
			"approval",
		])
			expect(workflow).toContain(`\`${key}\``);
	});

	test("workflow.md keeps descriptions empty unless history uses them", () => {
		expect(workflow).toContain("Keep `description` empty unless `historyPatterns` shows");
	});

	test("calendar.md detects the tool, then falls back to the work-week view", () => {
		expect(calendar).toContain("dg pw --ext tools");
		expect(calendar).toContain("dg_outlook_calendar_list");
		expect(calendar).toContain("explicit `limit`");
		expect(calendar).toContain("same method as `/dg:standup`");
		expect(calendar).toContain("Tell the user that the fallback runs.");
	});

	test("no skill file holds a home path, an IANA zone literal or an email address", () => {
		const files = skillFiles(join(REPO_ROOT, ...SKILL_DIR));
		expect(files.length).toBe(4);
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			expect([file, /\/home\/|\/Users\/|~\//.test(text)]).toEqual([file, false]);
			expect([file, /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+/.test(text)]).toEqual([file, false]);
			expect([file, /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text)]).toEqual([file, false]);
		}
	});
});
