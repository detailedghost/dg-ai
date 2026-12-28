import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readRepoFile } from "./test-support";

const WAVE_3_SKILLS = [
	"worktree",
	"spec",
	"sdlc",
	"assign",
	"monolith",
	"spring-break",
	"polish",
] as const;

function indexesSkill(doc: string, skill: string): boolean {
	return doc.includes(`\`${skill}\``) || doc.includes(`\`${skill}/\``);
}

const WAVE_4_SKILLS = [
	"jot",
	"bg",
	"cls",
	"stat",
	"sniff",
	"nope",
	"find-work",
	"doctor",
] as const;

const WAVE_5_SKILLS = ["db", "erd", "eli5", "ticket", "test-live"] as const;

const INDEXES = [
	["README.md", ["README.md"]],
	["docs/install.md", ["docs", "install.md"]],
	["plugins/dg/skills/README.md", ["plugins", "dg", "skills", "README.md"]],
] as const;

function indexTests(wave: string, skills: readonly string[]): void {
	for (const [label, parts] of INDEXES) {
		test(`${label} names each ${wave} skill`, () => {
			const doc = readRepoFile(...parts);
			const missing = skills.filter((s) => !indexesSkill(doc, s));
			expect(missing).toEqual([]);
		});
	}

	test(`every indexed ${wave} skill ships a SKILL.md`, () => {
		for (const skill of skills) {
			expect(
				existsSync(join(REPO_ROOT, "plugins", "dg", "skills", skill, "SKILL.md")),
			).toBe(true);
		}
	});
}

const WAVE_6_SKILLS = ["pw"] as const;

const MERGE_SKILLS = ["land"] as const;

const CLIPBOARD_SKILLS = ["format", "standup"] as const;

const CLOCKOUT_SKILLS = ["clockout"] as const;

const ADR_SKILLS = ["adr"] as const;

const SNIPE_SKILLS = ["snipe"] as const;

describe("skill indexes list every snipe skill", () => {
	indexTests("snipe", SNIPE_SKILLS);
});

describe("skill indexes list every ADR skill", () => {
	indexTests("ADR", ADR_SKILLS);
});

describe("skill indexes list every clockout skill", () => {
	indexTests("clockout", CLOCKOUT_SKILLS);
});

describe("skill indexes list every clipboard skill", () => {
	indexTests("clipboard", CLIPBOARD_SKILLS);
});

describe("skill indexes list every merge skill", () => {
	indexTests("merge", MERGE_SKILLS);
});

describe("skill indexes list every Wave 6 skill", () => {
	indexTests("Wave 6", WAVE_6_SKILLS);
});

describe("skill indexes list every Wave 5 skill", () => {
	indexTests("Wave 5", WAVE_5_SKILLS);
});

describe("skill indexes list every Wave 4 skill", () => {
	indexTests("Wave 4", WAVE_4_SKILLS);

	test("docs/DEVELOPER.md lists the retired skills for deletion at cutover", () => {
		const developer = readRepoFile("docs", "DEVELOPER.md").replace(/\s+/g, " ");
		for (const name of ["viz", "review", "lineage"])
			expect(developer).toContain(`\`${name}\``);
		expect(developer).toContain("retired, not ported");
		expect(developer).toContain("Delete their local copies at the manual cutover.");
	});
});

describe("skill indexes list every Wave 3 skill", () => {
	indexTests("Wave 3", WAVE_3_SKILLS);

	test("viz and review are not packaged or indexed", () => {
		for (const skill of ["viz", "review"]) {
			expect(
				existsSync(join(REPO_ROOT, "plugins", "dg", "skills", skill)),
			).toBe(false);
			for (const parts of [
				["README.md"],
				["docs", "install.md"],
				["plugins", "dg", "skills", "README.md"],
			]) {
				expect(indexesSkill(readRepoFile(...parts), skill)).toBe(false);
			}
		}
	});
});

describe("skill indexes list every runbook skill", () => {
	indexTests("runbook", ["runbook"]);
});
