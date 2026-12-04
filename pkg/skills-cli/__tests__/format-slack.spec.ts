import { describe, expect, test } from "bun:test";
import { toSlack } from "../src/format/slack";

describe("toSlack", () => {
	test("turns every heading level into a bold line", () => {
		expect(toSlack("# Standup\n\n## Yesterday\n")).toBe("*Standup*\n\n*Yesterday*\n");
	});

	test("does not double the bold marks inside a heading", () => {
		expect(toSlack("## A **b** c\n")).toBe("*A b c*\n");
	});

	test("converts inline styles", () => {
		expect(toSlack("**b** _i_ *j* ~~s~~ `c`\n")).toBe("*b* _i_ _j_ ~s~ `c`\n");
	});

	test("converts links to Slack form", () => {
		expect(toSlack("see [docs](https://x.test/a)\n")).toBe("see <https://x.test/a|docs>\n");
	});

	test("uses a bullet at the top and a hollow bullet nested with four spaces", () => {
		expect(toSlack("- a\n  - b\n    - c\n- d\n")).toBe("• a\n    ◦ b\n        ◦ c\n• d\n");
	});

	test("keeps ordered numbers", () => {
		expect(toSlack("1. a\n2. b\n")).toBe("1. a\n2. b\n");
	});

	test("keeps code blocks fenced and does not escape text", () => {
		expect(toSlack("a < b & c\n\n```\nx\n```\n")).toBe("a < b & c\n\n```\nx\n```\n");
	});

	test("does not turn bold into italic", () => {
		expect(toSlack("**x**\n")).toBe("*x*\n");
	});

	test("keeps a loose item's second paragraph on its own line", () => {
		expect(toSlack("1. Step\n\n   detail\n\n2. Next\n")).toBe("1. Step\n  detail\n2. Next\n");
	});

	test("draws task list checkboxes", () => {
		expect(toSlack("- [ ] todo\n- [x] done\n")).toBe("\u2022 \u2610 todo\n\u2022 \u2611 done\n");
	});

	test("hides reference link definitions", () => {
		expect(toSlack("[ref]: http://x.test\n\ntext\n")).toBe("text\n");
	});

	test("fences tilde and indented code and drops the language tag", () => {
		expect(toSlack("~~~ts\nx\n~~~\n\n    ind\n")).toBe("```\nx\n```\n\n```\nind\n```\n");
	});

	test("fences code inside a list item and indents it under the bullet", () => {
		expect(toSlack("- Step\n\n  ~~~ts\n  x\n  ~~~\n")).toBe("\u2022 Step\n  ```\n  x\n  ```\n");
	});

	test("keeps the parent bullet of an item that starts with a nested list", () => {
		expect(toSlack("- - child\n\n  detail\n")).toBe("\u2022\n    \u25e6 child\n  detail\n");
	});

	test("returns an empty string for blank input", () => {
		expect(toSlack("\n")).toBe("");
	});
});
