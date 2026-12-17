import { describe, expect, it } from "bun:test";
import {
	approvalAreaOf,
	approvalClassOf,
	BUILT_IN_SCRIPTS,
	isDgToolName,
	mailboxToolAllowed,
	matchesCoverOrigin,
	validateWebMcpScriptRecord,
	WEBMCP_MAX_MATCHES,
	WEBMCP_TOOL_CLASSES,
	type WebMcpApprovalClass,
	type WebMcpArea,
	type WebMcpScriptRecord,
} from "../src/webmcp-format";

const RECORD: WebMcpScriptRecord = {
	id: "notes-helper",
	name: "Notes helper",
	matches: ["https://notes.example.test/*"],
	sha256: "a".repeat(64),
	source: "paste",
	enabled: true,
};

describe("approvalClassOf", () => {
	it.each<[string, WebMcpApprovalClass | undefined]>([
		["dg_outlook_list", "area"],
		["dg_outlook_search", "area"],
		["dg_outlook_read", "area"],
		["dg_outlook_mark_read", "session"],
		["dg_outlook_flag", "session"],
		["dg_outlook_move", "session"],
		["dg_outlook_archive", "session"],
		["dg_outlook_draft", "session"],
		["dg_outlook_update_draft", "session"],
		["dg_outlook_inspect_draft", "area"],
		["dg_outlook_list_signatures", "session"],
		["dg_outlook_add_signature", "each"],
		["dg_outlook_apply_signature", "session"],
		["dg_outlook_prepare_upload", "session"],
		["dg_outlook_attach_file", "session"],
		["dg_outlook_attach_message", "each"],
		["dg_outlook_send_draft", "each"],
		["dg_outlook_delete", "each"],
		["dg_outlook_reply", "each"],
		["dg_outlook_calendar_list", "area"],
		["dg_outlook_calendar_search", "area"],
		["dg_outlook_calendar_read", "area"],
		["dg_outlook_calendar_create", "session"],
		["dg_outlook_calendar_update", "session"],
		["dg_outlook_calendar_respond", "each"],
		["dg_outlook_calendar_delete", "each"],
		["dg_outlook_unknown", "each"],
		["dg_x", "each"],
		["search_flights", undefined],
		["constructor", undefined],
		["toString", undefined],
	])("gives %s the class %s", (name, expected) => {
		expect(approvalClassOf(name)).toBe(expected);
	});

	it("classifies exactly the Outlook tools", () => {
		expect(Object.keys(WEBMCP_TOOL_CLASSES)).toHaveLength(26);
		expect(Object.keys(WEBMCP_TOOL_CLASSES).every(isDgToolName)).toBe(true);
	});
});

describe("approvalAreaOf", () => {
	it.each<[string, WebMcpArea | undefined]>([
		["dg_outlook_list", "mail"],
		["dg_outlook_search", "mail"],
		["dg_outlook_read", "mail-body"],
		["dg_outlook_inspect_draft", "mail-body"],
		["dg_outlook_calendar_list", "calendar"],
		["dg_outlook_calendar_search", "calendar"],
		["dg_outlook_calendar_read", "calendar-body"],
		["dg_outlook_calendar_create", undefined],
		["dg_outlook_calendar_respond", undefined],
		["dg_outlook_move", undefined],
		["dg_outlook_delete", undefined],
		["dg_outlook_unknown", undefined],
		["constructor", undefined],
	])("gives %s the area %s", (name, expected) => {
		expect(approvalAreaOf(name)).toBe(expected);
	});

	it("gives an area to every tool of the area class and to no other", () => {
		for (const [name, approvalClass] of Object.entries(WEBMCP_TOOL_CLASSES))
			expect(approvalAreaOf(name) !== undefined).toBe(approvalClass === "area");
	});
});

describe("approvalClassOf with an origin", () => {
	it.each<[string, string, WebMcpApprovalClass | undefined]>([
		["dg_outlook_list", "https://outlook.live.com", "area"],
		["dg_outlook_list", "https://outlook.office.com", "area"],
		["dg_outlook_read", "https://outlook.office365.com", "area"],
		["dg_outlook_search", "https://outlook.cloud.microsoft", "area"],
		["dg_outlook_calendar_list", "https://outlook.office.com", "area"],
		["dg_outlook_calendar_create", "https://outlook.office.com", "session"],
		["dg_outlook_calendar_delete", "https://outlook.office.com", "each"],
		["dg_outlook_calendar_list", "https://mail.proton.me", "each"],
		["dg_outlook_list", "https://outlook.cloud.microsoft.mcas.ms", "area"],
		["dg_outlook_move", "https://outlook.live.com.mcas.ms", "session"],
		["dg_outlook_list", "https://other.example.com.mcas.ms", "each"],
		["dg_outlook_move", "https://outlook.live.com", "session"],
		["dg_outlook_delete", "https://outlook.live.com", "each"],
		["dg_outlook_list", "https://mail.proton.me", "each"],
		["dg_outlook_move", "https://evil.example", "each"],
		["dg_outlook_list", "https://outlook.live.com.evil.example", "each"],
		["dg_outlook_list", "http://outlook.live.com", "each"],
		["dg_other_list", "https://outlook.live.com", "each"],
		["search_flights", "https://evil.example", undefined],
	])("gives %s on %s the class %s", (name, origin, expected) => {
		expect(approvalClassOf(name, origin)).toBe(expected);
	});
});

describe("approvalClassOf with invitations", () => {
	const origin = "https://outlook.office.com";

	it.each<[string, Record<string, unknown> | undefined, WebMcpApprovalClass]>([
		["dg_outlook_calendar_create", { subject: "x" }, "session"],
		["dg_outlook_calendar_create", { sendInvitations: false }, "session"],
		["dg_outlook_calendar_create", undefined, "session"],
		["dg_outlook_calendar_create", { sendInvitations: true }, "each"],
		["dg_outlook_calendar_update", { sendInvitations: true }, "each"],
		["dg_outlook_calendar_update", { sendInvitations: "yes" }, "each"],
		["dg_outlook_calendar_update", { id: "e1" }, "session"],
		["dg_outlook_calendar_list", { sendInvitations: true }, "area"],
		["dg_outlook_move", { sendInvitations: true }, "session"],
	])("gives %s with %j the class %s", (name, args, expected) => {
		expect(approvalClassOf(name, origin, args)).toBe(expected);
	});
});

describe("mailboxToolAllowed", () => {
	const enabled = new Set(["outlook"]);

	it.each([
		["dg_outlook_list", "https://outlook.office.com", enabled, true],
		["dg_outlook_delete", "https://outlook.live.com", enabled, true],
		["dg_outlook_list", "https://outlook.live.com", new Set<string>(), false],
		["dg_outlook_list", "https://mail.proton.me", enabled, false],
		["dg_outlook_list", "https://outlook.live.com.evil.example", enabled, false],
		["dg_outlook_list", "http://outlook.live.com", enabled, false],
		["dg_proton_x", "https://outlook.live.com", new Set(["outlook", "proton"]), false],
		["dg_x", "https://outlook.live.com", enabled, false],
		["site_tool", "https://outlook.live.com", enabled, false],
		["dg_outlook_list", "not a url", enabled, false],
	])("gives %s on %s the answer %p", (name, origin, ids, expected) => {
		expect(mailboxToolAllowed(name, origin, ids)).toBe(expected);
	});
});

describe("isDgToolName", () => {
	it.each(["dg_outlook_list", "dg_outlook_mark_read", "dg_site9_a1"])("accepts %s", (name) => {
		expect(isDgToolName(name)).toBe(true);
	});

	it.each(["dg_x", "dg_", "dg__list", "dg_Outlook_list", "DG_outlook_list", "search_flights", "dg_outlook_list\n", "dg_out-look_list", ""])(
		"rejects %p",
		(name) => {
			expect(isDgToolName(name)).toBe(false);
		},
	);
});

describe("BUILT_IN_SCRIPTS", () => {
	const matches = [
		"https://outlook.office.com/*",
		"https://outlook.live.com/*",
		"https://outlook.office365.com/*",
		"https://outlook.cloud.microsoft/*",
		"https://outlook.live.com.mcas.ms/*",
		"https://outlook.office.com.mcas.ms/*",
		"https://outlook.office365.com.mcas.ms/*",
		"https://outlook.cloud.microsoft.mcas.ms/*",
	];

	it("holds an Outlook mail and an Outlook calendar script on the four Outlook origins and their mcas.ms forms, on by default", () => {
		expect<unknown>(BUILT_IN_SCRIPTS).toEqual([
			{ id: "outlook", name: "Outlook mail", matches, enabledByDefault: true, toolPrefix: "dg_outlook_" },
			{
				id: "outlook-calendar",
				name: "Outlook calendar",
				matches,
				enabledByDefault: true,
				toolPrefix: "dg_outlook_calendar_",
			},
		]);
	});

	it.each([
		["https://outlook.office.com", true],
		["https://outlook.live.com", true],
		["https://outlook.office365.com", true],
		["https://outlook.cloud.microsoft", true],
		["https://outlook.com", false],
		["https://outlook.live.com.mcas.ms", true],
		["https://outlook.office.com.mcas.ms", true],
		["https://outlook.office365.com.mcas.ms", true],
		["https://outlook.cloud.microsoft.mcas.ms", true],
		["https://mcas.ms", false],
		["https://other.example.com.mcas.ms", false],
	])("covers %s in the Outlook matches: %p", (origin, expected) => {
		expect(matchesCoverOrigin(BUILT_IN_SCRIPTS[0].matches, origin)).toBe(expected);
	});
});

describe("matchesCoverOrigin", () => {
	it.each([
		[["https://outlook.live.com/*"], "https://outlook.live.com", true],
		[["https://*.live.com/mail/*"], "https://outlook.live.com", true],
		[["https://*.outlook.live.com/*"], "https://outlook.live.com", true],
		[["https://*.outlook.live.com/*"], "https://xoutlook.live.com", false],
		[["https://example.com/*", "https://outlook.live.com/x/*"], "https://outlook.live.com", true],
		[["https://outlook.office.com/*"], "https://outlook.live.com", false],
		[["http://localhost/*"], "https://outlook.live.com", false],
		[["http://localhost/*"], "http://localhost:8000", true],
		[["http://127.0.0.1/fixture/*"], "http://127.0.0.1:3000", true],
		[["http://localhost/*"], "http://127.0.0.1", false],
		[["http://localhost/*"], "https://localhost", false],
		[["https://localhost/*"], "http://localhost", false],
		[[], "https://outlook.live.com", false],
	])("gives %p on %s the answer %p", (matches, origin, expected) => {
		expect(matchesCoverOrigin(matches, origin)).toBe(expected);
	});
});

describe("validateWebMcpScriptRecord", () => {
	it("accepts a record with and without approvedAt", () => {
		expect(validateWebMcpScriptRecord(RECORD)).toEqual(RECORD);
		const approved: WebMcpScriptRecord = { ...RECORD, approvedAt: 1_700_000_000_000, source: "file" };
		expect(validateWebMcpScriptRecord(approved)).toEqual(approved);
	});

	it.each([
		["a non-object", "text"],
		["an unknown field", { ...RECORD, code: "x" }],
		["an empty id", { ...RECORD, id: "" }],
		["an upper-case id", { ...RECORD, id: "Notes" }],
		["an empty name", { ...RECORD, name: " " }],
		["no matches", { ...RECORD, matches: [] }],
		["too many matches", { ...RECORD, matches: Array.from({ length: WEBMCP_MAX_MATCHES + 1 }, (_, i) => `https://h${i}.example.test/*`) }],
		["an http match", { ...RECORD, matches: ["http://notes.example.test/*"] }],
		["an http match on a host that starts with localhost", { ...RECORD, matches: ["http://localhost.example.test/*"] }],
		["an http loopback match with a port", { ...RECORD, matches: ["http://localhost:8000/*"] }],
		["an http loopback match with no path", { ...RECORD, matches: ["http://127.0.0.1"] }],
		["a match with no path", { ...RECORD, matches: ["https://notes.example.test"] }],
		["a match for every host", { ...RECORD, matches: ["https://*/*"] }],
		["a wildcard scheme", { ...RECORD, matches: ["*://notes.example.test/*"] }],
		["a short sha256", { ...RECORD, sha256: "abc" }],
		["an upper-case sha256", { ...RECORD, sha256: "A".repeat(64) }],
		["an unknown source", { ...RECORD, source: "url" }],
		["a non-boolean enabled", { ...RECORD, enabled: "yes" }],
		["a negative approvedAt", { ...RECORD, approvedAt: -1 }],
		["a non-number approvedAt", { ...RECORD, approvedAt: "now" }],
	])("rejects %s", (_label, value) => {
		expect(() => validateWebMcpScriptRecord(value)).toThrow();
	});

	it.each(["http://localhost/*", "http://127.0.0.1/fixture/*"])("accepts the loopback http match %s", (match) => {
		const value = { ...RECORD, matches: [match] };
		expect(validateWebMcpScriptRecord(value)).toEqual(value);
	});

	it("accepts a wildcard subdomain match", () => {
		const value = { ...RECORD, matches: ["https://*.example.test/app/*"] };
		expect(validateWebMcpScriptRecord(value)).toEqual(value);
	});
});

describe("validateWebMcpScriptRecord wildcard hosts", () => {
	it.each(["https://*.com/*", "https://*.io/*", "https://*.example/*"])("rejects the top-level wildcard %s", (match) => {
		expect(() => validateWebMcpScriptRecord({ ...RECORD, matches: [match] })).toThrow("match pattern");
	});

	it.each(["https://*.example.com/*", "https://*.shop.example.co.uk/path/*", "https://example.com/*"])(
		"accepts %s",
		(match) => {
			expect(validateWebMcpScriptRecord({ ...RECORD, matches: [match] }).matches).toEqual([match]);
		},
	);
});

describe("built-in tool ownership", () => {
	it("lets the calendar script own the calendar tools and the mail script the rest", () => {
		const origin = "https://outlook.office.com";
		expect(mailboxToolAllowed("dg_outlook_calendar_list", origin, new Set(["outlook-calendar"]))).toBe(true);
		expect(mailboxToolAllowed("dg_outlook_calendar_list", origin, new Set(["outlook"]))).toBe(false);
		expect(mailboxToolAllowed("dg_outlook_list", origin, new Set(["outlook"]))).toBe(true);
		expect(mailboxToolAllowed("dg_outlook_list", origin, new Set(["outlook-calendar"]))).toBe(false);
	});

	it("keeps every Outlook tool name valid for its owner prefix", () => {
		for (const name of Object.keys(WEBMCP_TOOL_CLASSES)) expect(isDgToolName(name)).toBe(true);
	});
});
