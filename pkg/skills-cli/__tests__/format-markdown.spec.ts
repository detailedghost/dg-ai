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

	test("returns an empty string for blank input", () => {
		expect(toMarkdown("  \n\n")).toBe("");
	});
});
