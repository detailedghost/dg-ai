import { describe, expect, spyOn, test } from "bun:test";
import { main } from "../../skills-cli/src/notify";
import { readRepoFile } from "./test-support";

const ADOPTING = ["demo", "land", "proto", "review-loop", "verify"];
const COMMAND = /dg notify --title "([^"$`\\]+)" --body "([^"$`\\]+)" \|\| true/g;

const skill = (name: string) => readRepoFile("plugins", "dg", "skills", name, "SKILL.md");

describe.each(ADOPTING)("the desktop notice of /dg:%s", (name) => {
	test("is one fixed command that dg notify accepts and that never fails a step", async () => {
		const commands = [...skill(name).matchAll(COMMAND)];
		const sent: { title: string; body: string }[] = [];
		const stdout = spyOn(process.stdout, "write").mockImplementation(() => true);

		const [, title = "", body = ""] = commands[0] ?? [];
		const code = await main(["--title", title, "--body", body], async (notice) => {
			sent.push(notice);
			return "sent";
		});
		stdout.mockRestore();

		expect(commands).toHaveLength(1);
		expect(code).toBe(0);
		expect(sent).toEqual([{ title: `dg ${name}`, body }]);
	});

});

describe.each(["demo", "land", "review-loop", "verify"])("the sender of the /dg:%s notice", (name) => {
	test("is the main loop", () => {
		expect(skill(name)).toMatch(/main loop(?: only)?[^\n]*(?:\n[^\n]*){0,6}dg notify|dg notify[^\n]*(?:\n[^\n]*){0,4}main loop/i);
	});
});

describe("the /dg:verify board notice", () => {
	test("is sent only after a successful capture and serve, before the blocking wait", () => {
		expect(skill("verify")).toMatch(/set -e\ndg verify capture [^\n]+\ndg verify serve \S+\ndg notify [^\n]+\ndg verify wait /);
	});
});

describe("the /dg:land final report notice", () => {
	test("is sent only by the main loop", () => {
		expect(readRepoFile("plugins", "dg", "skills", "land", "references", "workflow.md")).toMatch(
			/## Step 7 — Final report\n\nIn the main loop, when the run asked nothing and step 2 started, send the SKILL\.md notice/,
		);
	});
});

describe("the /dg:proto pick notice", () => {
	test("goes out once a round, after the page is served and before the agent blocks on its pick", () => {
		expect(skill("proto")).toMatch(/Once a round, after the page is served and before blocking on its pick \(`wait`, `await-decision`\), run `dg notify /);
	});

	test("also goes out in extension mode, before plant blocks on the verdict", () => {
		const extension = readRepoFile("plugins", "dg", "skills", "proto", "references", "extension.md");
		expect(extension).toMatch(/## Phase 5 — Plant\n[^#]*`dg notify --title "dg proto" --body "Pick ready\." \|\| true`[^#]*run `proto --ext plant`/);
	});
});
