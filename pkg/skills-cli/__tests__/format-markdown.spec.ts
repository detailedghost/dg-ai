import { describe, expect, test } from "bun:test";
import { toMarkdown } from "../src/format/markdown";

describe("toMarkdown", () => {
	test("uses dash bullets for star and plus bullets", () => {
		expect(toMarkdown("* one\n* two\n\n+ three\n")).toBe("- one\n- two\n\n- three\n");
	});

	test("nests with two spaces whatever the source indent", () => {
		expect(toMarkdown("- a\n    - b\n        - c\n")).toBe("- a\n  - b\n    - c\n");
	});

	test("trims trailing spaces", () => {
		expect(toMarkdown("# Title   \n\nbody text   \n")).toBe("# Title\n\nbody text\n");
	});

	test("keeps one blank line between blocks", () => {
		expect(toMarkdown("# A\n\n\n\n- x\n- y\n\nparagraph\n\n\n\n## B\n")).toBe(
			"# A\n\n- x\n- y\n\nparagraph\n\n## B\n",
		);
	});

	test("keeps inline markup as written", () => {
		expect(toMarkdown("- **bold** and `code` and [t](https://x.test)\n")).toBe(
			"- **bold** and `code` and [t](https://x.test)\n",
		);
	});

	test("numbers ordered lists from their start", () => {
		expect(toMarkdown("3) three\n4) four\n")).toBe("3. three\n4. four\n");
	});

	test("keeps fenced code untouched", () => {
		expect(toMarkdown("```ts\nconst a  = 1;\n```\n")).toBe("```ts\nconst a  = 1;\n```\n");
	});

	test("normalizes CRLF input", () => {
		expect(toMarkdown("# A\r\n\r\n- x\r\n")).toBe("# A\n\n- x\n");
	});

	test("keeps loose list items without blank-only indented lines", () => {
		expect(toMarkdown("1. Step\n\n   detail\n\n2. Next\n")).toBe("1. Step\n\n   detail\n2. Next\n");
	});

	test("keeps task list checkboxes", () => {
		expect(toMarkdown("- [ ] todo\n- [x] done\n")).toBe("- [ ] todo\n- [x] done\n");
	});

	test("nests a child list under a loose item", () => {
		expect(toMarkdown("- a\n\n  - b\n")).toBe("- a\n  - b\n");
	});

	test("keeps indented code inside a list item as code", () => {
		expect(toMarkdown("- Step\n\n      const a = 1;\n")).toBe("- Step\n\n      const a = 1;\n");
	});

	test("keeps reference link definitions", () => {
		expect(toMarkdown("[ref]: http://x.test\n\ntext [t][ref]\n")).toBe("[ref]: http://x.test\n\ntext [t][ref]\n");
	});

	test("keeps a hard line break as a backslash break", () => {
		expect(toMarkdown("first  \nsecond\n")).toBe("first\\\nsecond\n");
	});

	test("joins a multiline setext heading onto one line", () => {
		expect(toMarkdown("one\ntwo\n---\n")).toBe("## one two\n");
	});

	test("keeps the parent marker of an item that starts with a nested list", () => {
		expect(toMarkdown("- - child\n\n  detail\n")).toBe("-\n  - child\n\n  detail\n");
	});

	test("escapes trailing hashes in a heading", () => {
		expect(toMarkdown("Issue #\n===\n")).toBe("# Issue \\#\n");
	});

	test("returns an empty string for blank input", () => {
		expect(toMarkdown("  \n\n")).toBe("");
	});
});
