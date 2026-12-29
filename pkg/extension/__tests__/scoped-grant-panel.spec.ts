import { describe, expect, it } from "bun:test";
import type { WebMcpGrantView } from "@dg/pages/chat-messages";
import { Window } from "happy-dom";
import { describeGrant, grantsOf, grantTool } from "@/lib/features/webmcp-tools";
import { parseWebMcpGrants, webMcpGrantRow } from "@/lib/features/webmcp-grants";

const scoped: WebMcpGrantView = { kind: "scoped", sessionId: "abcdef123456", site: "https://example.test", access: "read", source: "prompt" };

describe("parseWebMcpGrants for scoped grants", () => {
	it("keeps a valid scoped entry, with and without an end", () => {
		const ending = { ...scoped, source: "passkey", expiresAt: 1_800_000_000_000 };

		expect(parseWebMcpGrants({ grants: [scoped, ending] })).toEqual([scoped, ending as WebMcpGrantView]);
	});

	it.each([
		["access full", { ...scoped, access: "full" }],
		["no sessionId", { ...scoped, sessionId: undefined }],
		["a number sessionId", { ...scoped, sessionId: 5 }],
		["no site", { ...scoped, site: undefined }],
		["a text expiresAt", { ...scoped, expiresAt: "soon" }],
		["an unknown source", { ...scoped, source: "remote" }],
		["no source", { ...scoped, source: undefined }],
	])("drops an entry with %s", (_name, entry) => {
		expect(parseWebMcpGrants({ grants: [entry] })).toEqual([]);
	});

	it("still drops each other unknown kind", () => {
		expect(parseWebMcpGrants({ grants: [{ kind: "other", site: "https://example.test", sessionId: "s", access: "read", source: "prompt" }] })).toEqual([]);
	});
});

describe("scoped grant rows", () => {
	const doc = new Window().document as unknown as Document;
	const build = (grant: WebMcpGrantView, onRevoke: (grant: WebMcpGrantView) => Promise<void> = async () => undefined) =>
		webMcpGrantRow(doc, grant, { sessionLabel: () => "claude abcdef", onRevoke });

	it("labels the row Site access (read-only) for this session", () => {
		const row = build(scoped);

		expect(row.querySelector("b")?.textContent).toBe("Site access (read-only)");
		expect(row.textContent).toContain("example.test · this session");
	});

	it("adds the end time when the grant has one", () => {
		const at = new Date(2026, 11, 24, 9, 5).getTime();
		const row = build({ ...scoped, expiresAt: at });

		expect(row.textContent).toContain("this session · until 09:05");
	});

	it("revokes through the callback with the same view", async () => {
		const sent: WebMcpGrantView[] = [];
		const row = build(scoped, async (grant) => void sent.push(grant));

		(row.querySelector("button") as HTMLButtonElement).click();

		expect(sent).toEqual([scoped]);
	});
});

describe("scoped grants in the tool lists", () => {
	it("names no tool, so no tool row lists it", () => {
		expect(grantTool(scoped)).toBeUndefined();
	});

	it("lists a scoped grant of the site on a server that covers the site, as a site grant is", () => {
		expect(grantsOf(["https://*.example.test/*"], [], [scoped])).toEqual([scoped]);
		expect(grantsOf(["https://other.test/*"], [], [scoped])).toEqual([]);
	});

	it("describes it as read-only access for this session", () => {
		const text = describeGrant(scoped, []);

		expect(text).toContain("read-only");
		expect(text).toContain("this dg session");
		expect(text).not.toContain("without asking.");
	});
});
