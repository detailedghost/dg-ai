import { describe, expect, test } from "bun:test";
import { readRepoFile } from "./test-support";

const SKILLS = ["plugins", "dg", "skills"];
const spec = (...p: string[]) => readRepoFile(...SKILLS, "spec", "references", ...p);
const sdlc = (...p: string[]) => readRepoFile(...SKILLS, "sdlc", "references", ...p);

describe("spec and sdlc require a runbook", () => {
	const line = "Runbook: new <path> / update <path> / none";
	test("plan mode plans the runbook line", () => {
		expect(spec("plan.md")).toContain(line);
		expect(spec("fast.md")).toContain("Runbook:");
		expect(spec("fast.md")).toContain('--section "Runbook"');
		expect(spec("templates", "plan-view.md")).toContain("Runbook:");
	});

	test("execution delivers it in the docs step", () => {
		expect(sdlc("templates", "lore.md")).toContain("/dg:runbook");
		expect(sdlc("finish.md")).toContain("runbook");
		expect(sdlc("finish.md")).toContain("syncs");
		expect(sdlc("templates", "lore.md")).toContain("syncs");
		expect(spec("execute.md")).toContain("runbook");
	});
});
