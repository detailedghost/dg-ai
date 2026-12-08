import { describe, expect, it } from "bun:test";
import { declaredToolNames, parseWebMcpMetadata } from "../src/webmcp-metadata";

const HEADER = `// ==WebMcpScript==
// @name   Notion clip
// @match  https://www.notion.so/*
// @match  https://notion.so/*
// ==/WebMcpScript==
document.modelContext.registerTool({ name: "dg_notion_clip", execute: () => "ok" });`;

describe("parseWebMcpMetadata", () => {
	it("reads the name and every match from the header block", () => {
		expect(parseWebMcpMetadata(HEADER)).toEqual({
			name: "Notion clip",
			matches: ["https://www.notion.so/*", "https://notion.so/*"],
		});
	});

	it("returns no name and no matches when there is no header", () => {
		expect(parseWebMcpMetadata("registerTool({});")).toEqual({ matches: [] });
	});

	it("returns at once for an unclosed header followed by a long run of slashes", () => {
		const started = performance.now();
		expect(parseWebMcpMetadata(`// ==WebMcpScript==\n// @name X\n//${"/".repeat(200)}\nrun();`)).toEqual({ matches: [] });
		expect(performance.now() - started).toBeLessThan(500);
	});

	it("reads a header that follows a byte order mark and uses CRLF line ends", () => {
		expect(parseWebMcpMetadata(`\uFEFF${HEADER.replaceAll("\n", "\r\n")}`)).toEqual({
			name: "Notion clip",
			matches: ["https://www.notion.so/*", "https://notion.so/*"],
		});
	});

	it("ignores a header that does not start the file", () => {
		expect(parseWebMcpMetadata(`run();\n${HEADER}`)).toEqual({ matches: [] });
	});

	it("allows a byte order mark and blank lines before the header", () => {
		expect(parseWebMcpMetadata(`﻿\n\n${HEADER}`).name).toBe("Notion clip");
	});

	it("ignores keys it does not know and lines outside the block", () => {
		const code = `// ==WebMcpScript==\n// @version 2\n// @match https://a.example.test/*\n// ==/WebMcpScript==\n// @match https://b.example.test/*`;
		expect(parseWebMcpMetadata(code)).toEqual({ matches: ["https://a.example.test/*"] });
	});

	it("returns no metadata when the block never closes", () => {
		expect(parseWebMcpMetadata("// ==WebMcpScript==\n// @name Open")).toEqual({ matches: [] });
	});
});

describe("declaredToolNames", () => {
	it("lists the distinct dg_ names that appear as name values", () => {
		const code = `registerTool({ name: "dg_a_one" });registerTool({name:'dg_a_two'});registerTool({ name: "dg_a_one" });`;
		expect(declaredToolNames(code)).toEqual(["dg_a_one", "dg_a_two"]);
	});

	it("skips names that are not dg_<site>_<verb>", () => {
		expect(declaredToolNames(`registerTool({ name: "clip" });registerTool({ name: "dg_x" })`)).toEqual([]);
	});
});
