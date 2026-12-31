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

describe("the /dg:land stop notice", () => {
	test("is sent by the main loop when a gate stops the run after step 2 started", () => {
		expect(readRepoFile("plugins", "dg", "skills", "land", "references", "workflow.md")).toMatch(
			/A gate is a hard stop:[^\n]*\n?[^\n]*In the main loop, a stop after step 2 started sends the SKILL\.md notice first\./,
		);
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
	test("goes out once a round from the owner of the wait, only when a live waiter can claim a pending pick", () => {
		expect(skill("proto")).toMatch(
			/Once a round, the agent that owns the wait starts it in the background\. When `dg prototype status <chain> --require-waiter --require-pending` passes \(a plan: once served\), it runs `dg notify [^\n]+`, then awaits that waiter\./,
		);
	});

	test("stays out of extension mode, which has no signal that the picker mounted", () => {
		expect(readRepoFile("plugins", "dg", "skills", "proto", "references", "extension.md")).not.toContain("dg notify");
	});
});
