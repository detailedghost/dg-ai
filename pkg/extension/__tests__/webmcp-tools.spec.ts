import { describe, expect, it } from "bun:test";
import { BUILT_IN_SCRIPTS, WEBMCP_TOOL_CLASSES, type WebMcpScriptRecord } from "@dg/common";
import { REMEMBER_DAYS } from "@/lib/background/grant-store";
import type { WebMcpGrantView } from "@dg/pages/chat-messages";
import {
	CLASS_HELP,
	CLASS_ORDER,
	describeGrant,
	grantsOf,
	hostSummary,
	scriptTools,
	siteCoversPattern,
} from "@/lib/features/webmcp-tools";

const OUTLOOK = BUILT_IN_SCRIPTS[0];

function builtIn(id: string): WebMcpScriptRecord {
	const script = BUILT_IN_SCRIPTS.find((entry) => entry.id === id) as (typeof BUILT_IN_SCRIPTS)[number];
	return { id, name: script.name, matches: [...script.matches], sha256: "0".repeat(64), source: "built-in", enabled: true };
}

const thirdParty: WebMcpScriptRecord = {
	id: "clip",
	name: "Clip",
	matches: ["https://www.notion.so/*"],
	sha256: "a".repeat(64),
	source: "paste",
	enabled: true,
};

describe("scriptTools", () => {
	it("gives each tool of the class table to exactly one built-in", () => {
		const owned = BUILT_IN_SCRIPTS.flatMap((script) => scriptTools(builtIn(script.id)).map((tool) => tool.name));
		expect(owned.sort()).toEqual(Object.keys(WEBMCP_TOOL_CLASSES).sort());
	});

	it("takes a built-in tool's class and area from the real tables", () => {
		const tools = scriptTools(builtIn(OUTLOOK.id));
		expect(tools.find((tool) => tool.name === "dg_outlook_list")).toEqual({ name: "dg_outlook_list", cls: "area", area: "mail" });
		expect(tools.find((tool) => tool.name === "dg_outlook_delete")).toEqual({ name: "dg_outlook_delete", cls: "each" });
	});

	it("lists the dg_ names a third-party script declares, each asking every time", () => {
		const code = `registerTool({ name: "dg_notion_clip" });registerTool({ name: "dg_notion_tag" });`;
		expect(scriptTools(thirdParty, code)).toEqual([
			{ name: "dg_notion_clip", cls: "each" },
			{ name: "dg_notion_tag", cls: "each" },
		]);
	});

	it("lists no tools for a third-party script whose code is unknown", () => {
		expect(scriptTools(thirdParty)).toEqual([]);
	});

	it("keeps the table class for a third-party tool only on a site a built-in owns", () => {
		const onOutlook: WebMcpScriptRecord = { ...thirdParty, matches: ["https://outlook.office.com/*"] };
		expect(scriptTools(onOutlook, `registerTool({ name: "dg_outlook_list" })`)[0]?.cls).toBe("area");
		expect(scriptTools(thirdParty, `registerTool({ name: "dg_outlook_list" })`)[0]?.cls).toBe("each");
	});

	it("counts the subdomains that a wildcard match covers", () => {
		const wild: WebMcpScriptRecord = { ...thirdParty, matches: ["https://*.outlook.office.com/*"] };
		expect(scriptTools(wild, `registerTool({ name: "dg_outlook_list" })`)[0]?.cls).toBe("each");
	});

	it("shows the strictest class when a script matches an owned site and another site", () => {
		const code = `registerTool({ name: "dg_outlook_list" })`;
		const mixed: WebMcpScriptRecord = { ...thirdParty, matches: ["https://example.test/*", "https://outlook.office.com/*"] };
		expect(scriptTools(mixed, code)[0]?.cls).toBe("each");
		expect(scriptTools({ ...mixed, matches: [...mixed.matches].reverse() }, code)[0]?.cls).toBe("each");
	});
});

describe("siteCoversPattern", () => {
	it.each<[string, string, boolean]>([
		["https://live.com", "https://outlook.live.com/*", true],
		["https://office.com", "https://outlook.office.com/*", true],
		["https://live.com", "https://live.com/*", true],
		["https://live.com", "https://*.live.com/*", true],
		["https://live.com", "https://notlive.com/*", false],
		["https://live.com", "https://outlook.live.com.mcas.ms/*", false],
		["https://live.com", "http://localhost/*", false],
		["http://localhost:3000", "http://localhost/*", true],
		["https://outlook.live.com.mcas.ms", "https://outlook.live.com.mcas.ms/*", true],
		["https://outlook.live.com.mcas.ms", "https://outlook.office.com.mcas.ms/*", false],
		["https://live.com:8443", "https://outlook.live.com/*", true],
		["https://outlook.office.com.mcas.ms", "https://*.office.com.mcas.ms/*", true],
		["https://outlook.office.com.mcas.ms", "https://office.com.mcas.ms/*", false],
		["https://example.co.uk", "https://*.co.uk/*", true],
		["https://example.co.uk", "https://co.uk/*", false],
	])("site %s against %s is %s", (site, pattern, expected) => {
		expect(siteCoversPattern(site, pattern)).toBe(expected);
	});
});

describe("grantsOf", () => {
	const mailArea: WebMcpGrantView = { kind: "remembered", site: "https://office.com", tool: "area:mail", expiresAt: 1 };
	const move: WebMcpGrantView = { kind: "session", sessionId: "s", site: "https://live.com", tool: "dg_outlook_move" };
	const elsewhere: WebMcpGrantView = { kind: "session", sessionId: "s", site: "https://example.test", tool: "dg_outlook_move" };
	const otherTool: WebMcpGrantView = { kind: "session", sessionId: "s", site: "https://live.com", tool: "dg_jira_comment" };

	it("keeps the grants on the script's sites for the script's tools and areas", () => {
		const tools = scriptTools(builtIn(OUTLOOK.id));
		expect(grantsOf(OUTLOOK.matches, tools, [mailArea, move, elsewhere, otherTool])).toEqual([mailArea, move]);
	});

	it("keeps a site grant on a script whose site it covers", () => {
		const site: WebMcpGrantView = { kind: "site", scope: "all", site: "https://live.com", phi: false, expiresAt: 1 };
		const tools = scriptTools(builtIn(OUTLOOK.id));
		expect(grantsOf(OUTLOOK.matches, tools, [site])).toEqual([site]);
		expect(grantsOf(thirdParty.matches, [], [site])).toEqual([]);
	});

	it("keeps no tool grant for a script with no tools", () => {
		expect(grantsOf(thirdParty.matches, [], [mailArea, move])).toEqual([]);
	});

	it("keeps a site grant on a script whose code declares no tool names", () => {
		const site: WebMcpGrantView = { kind: "site", scope: "all", site: "https://notion.so", phi: false, expiresAt: 1 };
		expect(grantsOf(thirdParty.matches, [], [site])).toEqual([site]);
	});
});

describe("describeGrant", () => {
	const tools = scriptTools(builtIn(OUTLOOK.id));

	it("names the tools of an area grant and says it ends with the session", () => {
		const text = describeGrant({ kind: "session", sessionId: "s", site: "https://live.com", tool: "area:mail" }, tools);
		expect(text).toContain("dg_outlook_list");
		expect(text).toContain("dg_outlook_search");
		expect(text).not.toContain("dg_outlook_read");
		expect(text).toContain("until the agent's MCP session ends");
	});

	it("describes a remembered site grant with its scope, PHI and expiry", () => {
		const text = describeGrant({ kind: "site", scope: "group", groupKey: "g", site: "https://live.com", phi: true, expiresAt: Date.UTC(2026, 11, 13) }, tools);
		expect(text).toContain("this folder and agent group");
		expect(text).toContain("PHI");
		expect(text).toContain("2026-12-13");
	});

	it("says a calendar write that sends invitations still asks every time", () => {
		const grant: WebMcpGrantView = { kind: "session", sessionId: "s", site: "https://live.com", tool: "dg_outlook_calendar_create" };
		expect(describeGrant(grant, [])).toContain("sends invitations asks every time");
		expect(describeGrant({ ...grant, tool: "dg_outlook_move" }, [])).not.toContain("invitations");
	});

	it("states the remember period and the expiry date of a remembered grant", () => {
		const text = describeGrant({ kind: "remembered", site: "https://live.com", tool: "dg_outlook_move", expiresAt: Date.UTC(2026, 11, 13) }, tools);
		expect(text).toContain("dg_outlook_move");
		expect(text).toContain(`${REMEMBER_DAYS} days`);
		expect(text).toContain("2026-12-13");
		expect(text).toContain("every agent session");
	});
});

describe("class help", () => {
	it("explains each class once, in the order read, area, session, each", () => {
		expect(CLASS_ORDER).toEqual(["read", "area", "session", "each"]);
		for (const cls of CLASS_ORDER) expect(CLASS_HELP[cls].length).toBeGreaterThan(10);
		expect(CLASS_HELP.area).toContain(`${REMEMBER_DAYS} days`);
		expect(CLASS_HELP.each).toContain("every time");
	});
});

describe("hostSummary", () => {
	it("names up to two hosts and counts the rest", () => {
		expect(hostSummary(["https://a.test/*", "https://a.test/x/*"])).toBe("a.test");
		expect(hostSummary(["https://a.test/*", "https://b.test/*", "https://*.c.test/*", "https://d.test/*"])).toBe("a.test, b.test +2");
	});
});
