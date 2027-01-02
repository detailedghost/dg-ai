import { describe, expect, test } from "bun:test";
import { readRepoFile } from "./test-support";

const DOCS = [
	"plugins/dg/skills/proto/SKILL.md",
	"plugins/dg/skills/proto/references/local-build.md",
	"plugins/dg/skills/proto/references/local-ui.md",
	"plugins/dg/skills/proto/references/local-formats.md",
] as const;

const PERSON_SIGN_IN = "dg pw --local open <url>";
const opens = (file: string) => readRepoFile(file).match(/dg pw(?: --[\w=-]+)* open[^`\n]*/g) ?? [];

describe("proto skill browser rules", () => {
	test.each(DOCS)("%s opens every dg pw browser headless and local", (file) => {
		const bad = opens(file).filter(
			(call) => call !== PERSON_SIGN_IN && !call.startsWith("dg pw --local open --headless"),
		);
		expect(bad).toEqual([]);
	});

	test.each(DOCS)("%s offers no visible pw window before a decision", (file) => {
		const text = readRepoFile(file);
		expect(text).not.toMatch(/one visible `dg pw open` window/);
		expect(text).not.toMatch(/Show a visible browser at most once/);
		expect(text).not.toMatch(/Show a window once/);
	});

	test("an agent never opens a sign-in window and gives the user the command instead", () => {
		expect(readRepoFile(DOCS[0])).toContain("No `dg pw` window before the decision, even to sign in");
		for (const file of [DOCS[1], DOCS[2]]) {
			expect(readRepoFile(file)).toMatch(/tell the user to run `dg pw --local open <url>`/);
			expect(readRepoFile(file)).toContain("needs `--wsl-headed` to show a window");
		}
	});

	test.each(DOCS)("%s never routes a check through a Playwright MCP tool", (file) => {
		expect(readRepoFile(file)).not.toMatch(/or an MCP tool/);
		expect(readRepoFile(file)).not.toMatch(/through the `pw` skill or an MCP tool/);
	});
});
