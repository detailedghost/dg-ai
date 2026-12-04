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

	test("does not escape an entity twice in text or in a link", () => {
		expect(toTeamsHtml("A &amp; B [x](http://a.test/?a=1&amp;b=2)\n")).toBe(
			'<p>A &amp; B <a href="http://a.test/?a=1&amp;b=2">x</a></p>',
		);
	});

	test("keeps an entity literal in code", () => {
		expect(toTeamsHtml("`a &amp; b`\n")).toBe("<p><code>a &amp;amp; b</code></p>");
	});

	test("hides reference link definitions", () => {
		expect(toTeamsHtml("[ref]: http://x.test\n\ntext [t][ref]\n")).toBe('<p>text <a href="http://x.test">t</a></p>');
	});

	test("decodes named entities beyond the basic five", () => {
		expect(toTeamsHtml("a&nbsp;b &copy; c&hellip; [x](http://a.test/?q=1&amp;r=2)\n")).toBe(
			'<p>a\u00a0b \u00a9 c\u2026 <a href="http://a.test/?q=1&amp;r=2">x</a></p>',
		);
	});

	test("keeps unknown entity names and code literal", () => {
		expect(toTeamsHtml("&bogus; `&copy;`\n\n```\n&copy;\n```\n")).toBe(
			"<p>&amp;bogus; <code>&amp;copy;</code></p>\n<pre><code>&amp;copy;</code></pre>",
		);
	});

	test("decodes only entities that end in a semicolon", () => {
		expect(toTeamsHtml("[x](http://a.test/?a=1&not=2&copy=3) &copy;\n")).toBe(
			'<p><a href="http://a.test/?a=1&amp;not=2&amp;copy=3">x</a> \u00a9</p>',
		);
	});

	test("returns an empty string for blank input", () => {
		expect(toTeamsHtml("")).toBe("");
	});
});
