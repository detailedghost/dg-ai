import { describe, expect, test } from "bun:test";
import { toTeamsHtml } from "../src/format/teams";

describe("toTeamsHtml", () => {
	test("maps headings and bold", () => {
		expect(toTeamsHtml("# Standup\n\n## Yesterday\n\n**x**\n")).toBe(
			"<h1>Standup</h1>\n<h2>Yesterday</h2>\n<p><b>x</b></p>",
		);
	});

	test("nests a child list inside its parent item", () => {
		expect(toTeamsHtml("- a\n  - b\n- c\n")).toBe(
			"<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>",
		);
	});

	test("renders ordered lists", () => {
		expect(toTeamsHtml("1. a\n2. b\n")).toBe("<ol><li>a</li><li>b</li></ol>");
	});

	test("renders links, italics, strike and code", () => {
		expect(toTeamsHtml("[t](https://x.test/?a=1&b=2) _i_ ~~s~~ `c`\n")).toBe(
			'<p><a href="https://x.test/?a=1&amp;b=2">t</a> <i>i</i> <s>s</s> <code>c</code></p>',
		);
	});

	test("escapes HTML in text, code and raw HTML", () => {
		expect(toTeamsHtml("a < b & <script>x</script>\n\n`<i>`\n")).toBe(
			"<p>a &lt; b &amp; &lt;script&gt;x&lt;/script&gt;</p>\n<p><code>&lt;i&gt;</code></p>",
		);
	});

	test("drops the href of an unsafe link and keeps its text", () => {
		expect(toTeamsHtml("[x](javascript:alert(1))\n")).toBe("<p>x</p>");
	});

	test("renders fenced code as a pre block", () => {
		expect(toTeamsHtml("```\na < b\n```\n")).toBe("<pre><code>a &lt; b</code></pre>");
	});

	test("joins a loose item's paragraphs with a line break and no empty paragraph", () => {
		expect(toTeamsHtml("1. Step\n\n   detail\n\n2. Next\n")).toBe("<ol><li>Step<br>detail</li><li>Next</li></ol>");
	});

	test("draws task list checkboxes", () => {
		expect(toTeamsHtml("- [ ] todo\n- [x] done\n")).toBe("<ul><li>\u2610 todo</li><li>\u2611 done</li></ul>");
	});

	test("returns an empty string for blank input", () => {
		expect(toTeamsHtml("")).toBe("");
	});
});
