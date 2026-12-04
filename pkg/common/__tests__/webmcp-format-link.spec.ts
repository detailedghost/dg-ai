import { describe, expect, it } from "bun:test";
import { validateWebMcpScriptRecord, WEBMCP_SCRIPT_SOURCES } from "../src/webmcp-format";

const BASE = {
	id: "notion-clip",
	name: "Notion clip",
	matches: ["https://www.notion.so/*"],
	sha256: "b".repeat(64),
	enabled: false,
};

describe("link scripts", () => {
	it("lists link among the sources", () => {
		expect(WEBMCP_SCRIPT_SOURCES).toContain("link");
	});

	it("accepts a link record that keeps its https origin", () => {
		const record = { ...BASE, source: "link" as const, origin: "https://cdn.jsdelivr.net/gh/a/b@1.2.3/clip.js" };
		expect(validateWebMcpScriptRecord(record)).toEqual(record);
	});

	it("requires an origin on a link record", () => {
		expect(() => validateWebMcpScriptRecord({ ...BASE, source: "link" })).toThrow("origin");
	});

	it("refuses an origin on a record that did not come from a link", () => {
		expect(() => validateWebMcpScriptRecord({ ...BASE, source: "paste", origin: "https://a.example.test/x.js" })).toThrow("origin");
	});

	it.each(["http://a.example.test/x.js", "not a url", `https://a.example.test/${"x".repeat(2100)}`, "https://user:pw@a.example.test/x.js"])(
		"refuses the origin %#",
		(origin) => {
			expect(() => validateWebMcpScriptRecord({ ...BASE, source: "link", origin })).toThrow("origin");
		},
	);
});
