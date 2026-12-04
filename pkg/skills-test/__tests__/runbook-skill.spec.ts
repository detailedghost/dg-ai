import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readRepoFile } from "./test-support";

const SKILLS = ["plugins", "dg", "skills"];
const skill = readRepoFile(...SKILLS, "runbook", "SKILL.md");
const ref = (name: string) => readRepoFile(...SKILLS, "runbook", "references", name);

describe("runbook skill", () => {
	test("frontmatter names the skill and stays short", () => {
		expect(skill).toMatch(/^---\nname: runbook\ndescription: .{20,160}\n---\n/);
	});

	test("usage names every flag", () => {
		for (const flag of ["--update", "--index", "--sync", "--sink"]) expect(skill).toContain(flag);
	});

	test("every referenced file exists", () => {
		for (const name of ["template.md", "index.md", "confluence.md"]) {
			expect(skill).toContain(`references/${name}`);
			expect(existsSync(join(REPO_ROOT, ...SKILLS, "runbook", "references", name))).toBe(true);
		}
	});

	test("skill syncs on every write when urlSink is set", () => {
		expect(skill).toContain("every time");
		expect(skill).toContain("needs no flag");
		expect(skill).toContain("Without a `urlSink`, do not sync");
	});

	test("index rebuild syncs every runbook with a urlSink and reports each", () => {
		expect(skill).toContain("`--index` also syncs");
		const i = ref("index.md");
		expect(i).toContain("syncs every runbook");
		expect(i).toContain("synced");
		expect(i).toContain("skipped");
		expect(i).toContain("one time");
		expect(ref("confluence.md")).toContain("one time");
	});

	test("skill states writing rules and docs location", () => {
		expect(skill).toContain("ASD-STE100");
		expect(skill).toContain("git rev-parse --show-toplevel");
		expect(skill).toContain("docs/runbooks/");
		expect(skill).not.toContain("else `docs/`");
		expect(skill).toContain("INDEX.md");
	});

	test("template lists the lifecycle sections in order", () => {
		const t = ref("template.md");
		const heads = [
			"What it does",
			"Config and secrets",
			"Deploy",
			"Verify",
			"Operate",
			"What to do on errors",
			"Roll back",
			"FAQ",
			"Owners",
		].map((h) => t.indexOf(`## ${h}`));
		expect(heads.every((i) => i >= 0)).toBe(true);
		expect([...heads].sort((a, b) => a - b)).toEqual(heads);
		for (const key of ["title", "purpose", "owner", "last_verified", "tags", "urlSink"]) {
			expect(t).toContain(key);
		}
		for (const key of ["service", "team", "component", "data_source", "env", "type"]) {
			expect(t).toContain(key);
		}
		expect(t).toContain("never the secret value");
		expect(t).toContain('owner: "team-payments, #payments-oncall"');
	});

	test("index format carries the row fields and the stale rule", () => {
		const i = ref("index.md");
		expect(i).toContain("last_verified");
		expect(i).toContain("90 days");
		expect(i).toContain("`team:");
	});

	test("confluence sink skips cleanly without the MCP", () => {
		const c = ref("confluence.md");
		expect(c).toContain("Skipped: the Atlassian MCP is not registered");
		expect(c).toContain("differ");
		expect(c).toContain("claude mcp add");
		expect(c).not.toContain("/v1/");
		expect(c).toContain("--sync");
		for (const tool of [
			"getAccessibleAtlassianResources",
			"createConfluenceContent",
			"updateConfluenceContent",
			"getConfluenceContent",
		]) {
			expect(c).toContain(tool);
		}
		expect(c).toContain("confluence://");
		expect(c).toContain("labels");
		expect(c).toContain("--sink");
		expect(c).toContain("has no `urlSink`");
		expect(c).toContain("ask before");
		expect(c).toContain('detail="full"');
		expect(c).toContain("snapshotToken");
		expect(c).toContain("searchConfluence");
	});
});
