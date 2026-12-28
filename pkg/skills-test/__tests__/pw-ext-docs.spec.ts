import { describe, expect, test } from "bun:test";
import { PW_EXT_READ_VERBS, PW_EXT_WRITE_VERBS } from "@dg/common";
import { readRepoFile } from "./test-support";

const DOCS = {
	"docs/pw.md": readRepoFile("docs", "pw.md"),
	"real-browser.md": readRepoFile("plugins", "dg", "skills", "pw", "references", "real-browser.md"),
};
const CODE_VERBS: readonly string[] = [...PW_EXT_READ_VERBS, ...PW_EXT_WRITE_VERBS];

function verbsOfRow(cell: string): string[] {
	return [...cell.matchAll(/`([^`]+)`/g)].flatMap(([, span]) => {
		const [head] = span.trim().split(/\s+/);
		if (!head || /^[-<\[]/.test(head)) return [];
		const [first, ...alternatives] = head.split("\\|");
		const stem = first.slice(0, first.lastIndexOf("-") + 1);
		return [first, ...alternatives.map((alternative) => stem + alternative)];
	});
}

function documentedVerbs(text: string): Set<string> {
	const verbs = new Set<string>();
	for (const line of text.split("\n")) {
		const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
		if (cells[0] !== "" || (cells[2] !== "read" && cells[2] !== "write")) continue;
		for (const verb of verbsOfRow(cells[1] ?? "")) verbs.add(verb);
	}
	return verbs;
}

describe("pw --ext docs match the verbs of the code", () => {
	for (const [name, text] of Object.entries(DOCS)) {
		const documented = documentedVerbs(text);

		test(`${name} has a row for every ext verb`, () => {
			expect(CODE_VERBS.filter((verb) => !documented.has(verb))).toEqual([]);
		});

		test(`${name} has no row for a verb the code lacks`, () => {
			expect([...documented].filter((verb) => !CODE_VERBS.includes(verb))).toEqual([]);
		});

		test(`${name} never gives tab-list as a verb of --ext`, () => {
			expect(text).not.toMatch(/--ext\s+tab-(list|new|close)/);
		});
	}
});
