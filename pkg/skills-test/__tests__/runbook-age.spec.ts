import { describe, expect, test } from "bun:test";
import { readRepoFile } from "./test-support";

const RUNBOOK = readRepoFile("docs", "runbooks", "dg-db.md");
const CONFIG = readRepoFile("docs", "config.md");
const AGE_TEXTS = JSON.parse(readRepoFile("pkg", "common", "fixtures", "dgdb", "age.json")) as {
	texts: Record<string, string>;
};

describe("docs/runbooks/dg-db.md without an age program", () => {
	test.each(["DG_AGE_DIR", "age 1.4.0", "age -d", "Install age"])("does not mention %s", (text) => {
		expect([text, RUNBOOK.includes(text)]).toEqual([text, false]);
		expect([text, CONFIG.includes(text)]).toEqual([text, false]);
	});

	test("starts its Deploy steps at the age key and numbers them in order", () => {
		const deploy = /## Deploy\n([\s\S]*?)\n## /.exec(RUNBOOK)?.[1] ?? "";
		const numbers = [...deploy.matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));

		expect(numbers).toEqual([1, 2, 3]);
		expect(deploy).toContain("1. [ ] Run `dg backup init`");
	});

	test("sets last_verified to a date no older than the age change", () => {
		const verified = /^last_verified: (\d{4}-\d{2}-\d{2})$/m.exec(RUNBOOK)?.[1] ?? "";

		expect(verified >= "2026-12-20").toBe(true);
	});

	test.each(["invalid", "noMatch", "badIdentity"])("has the age.json text of %s word for word in the errors table", (key) => {
		const text = AGE_TEXTS.texts[key] ?? "";
		const table = /## What to do on errors\n([\s\S]*?)\n## /.exec(RUNBOOK)?.[1] ?? "";
		const row = table.split("\n").find((line) => line.includes(`\`${text}\``)) ?? "";

		expect(text).not.toBe("");
		expect(row.split("|").filter((cell) => cell.trim() !== "")).toHaveLength(3);
	});

	test("names the identity and no age program in the data-key row and the FAQ", () => {
		const row = RUNBOOK.split("\n").find((line) => line.includes("cannot open the dg.db data key")) ?? "";
		const faq = /## FAQ\n([\s\S]*?)\n## /.exec(RUNBOOK)?.[1] ?? "";

		expect(row).toContain("identity");
		expect(row.toLowerCase()).not.toContain("run age");
		expect(faq).toContain("identity");
		expect(faq).not.toMatch(/\bage (program|binary)\b/);
	});
});
