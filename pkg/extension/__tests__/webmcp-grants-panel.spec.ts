import { afterEach, describe, expect, it } from "bun:test";
import { MSG, type WebMcpGrantView } from "@dg/pages/chat-messages";
import { Window } from "happy-dom";
import { mountWebMcpGrantsPanel, NO_WEBMCP_GRANTS } from "../entrypoints/options/webmcp-grants";

const windows = new Set<Window>();

afterEach(async () => {
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

const session: WebMcpGrantView = { kind: "session", sessionId: "abcdef123456", site: "https://live.com", tool: "dg_outlook_move" };
const remembered: WebMcpGrantView = { kind: "remembered", site: "https://live.com", tool: "dg_outlook_flag", expiresAt: Date.UTC(2026, 11, 13) };

const siteAll: WebMcpGrantView = { kind: "site", scope: "all", site: "https://example.com", phi: true, expiresAt: Date.UTC(2026, 11, 13) };
const siteGroup: WebMcpGrantView = { kind: "site", scope: "group", groupKey: "g1", site: "https://example.com", phi: false, expiresAt: Date.UTC(2026, 11, 14) };

async function settle(): Promise<void> {
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function mount(initial: WebMcpGrantView[], reply: unknown = { ok: true }, listReply?: unknown, pairings: unknown[] = []) {
	const window = new Window();
	windows.add(window);
	const container = window.document.createElement("div");
	window.document.body.appendChild(container);
	let grants = initial;
	const sent: Array<{ type: string; grant?: WebMcpGrantView }> = [];
	mountWebMcpGrantsPanel(container as unknown as HTMLElement, {
		request: async (message) => {
			sent.push(message);
			if (message.type === MSG.connectionRequest) return { sessions: pairings };
			if (message.type === MSG.webmcpGrantsRequest) return listReply ?? { grants };
			if (message.type === MSG.webmcpRevoke) grants = grants.filter((grant) => JSON.stringify(grant) !== JSON.stringify(message.grant));
			if (message.type === MSG.webmcpRevokeAll) grants = [];
			return reply;
		},
	});
	return {
		container: container as unknown as HTMLElement,
		sent,
		window,
		setGrants: (next: WebMcpGrantView[]) => {
			grants = next;
		},
	};
}

function revokeButton(container: HTMLElement): HTMLElement {
	return container.querySelector('[aria-label^="Revoke dg_outlook_move"]') as unknown as HTMLElement;
}

function revokeAllButton(container: HTMLElement): HTMLElement {
	return [...container.querySelectorAll("button")].find((node) => node.textContent === "Revoke all") as unknown as HTMLElement;
}

describe("options Web MCP grants panel", () => {
	it("shows a shared grant with its all-sessions scope and sends it unchanged on revoke", async () => {
		const shared: WebMcpGrantView = { kind: "shared", target: "site", sessionId: "abcdef123456", site: "https://example.com", phi: true };
		const { container, sent } = mount([shared]);
		await settle();
		expect(container.textContent).toContain("Site access");
		expect(container.textContent).toContain("all sessions, until");
		expect(container.textContent).toContain("PHI yes");
		const revoke = container.querySelector('[aria-label^="Revoke Site access on example.com"]') as unknown as HTMLElement;
		revoke.click();
		await settle();
		expect(sent).toContainEqual({ type: MSG.webmcpRevoke, grant: shared });
	});

	it("names an area grant by its area and sends the grant key unchanged on revoke", async () => {
		const area: WebMcpGrantView = { kind: "session", sessionId: "abcdef123456", site: "https://live.com", tool: "area:mail" };
		const { container, sent } = mount([area]);
		await settle();
		expect(container.querySelector("b")?.textContent).toBe("mail (list and search)");
		const revoke = container.querySelector('[aria-label^="Revoke mail (list and search) on live.com"]') as unknown as HTMLElement;
		revoke.click();
		await settle();
		expect(sent).toContainEqual({ type: MSG.webmcpRevoke, grant: area });
	});

	it("names a mail-body grant by its area", async () => {
		const body: WebMcpGrantView = { kind: "remembered", site: "https://live.com", tool: "area:mail-body", expiresAt: Date.UTC(2026, 11, 13) };
		const { container } = mount([body]);
		await settle();
		expect(container.querySelector("b")?.textContent).toBe("mail-body (read message bodies)");
	});

	it.each([
		["area:calendar", "calendar (list and search events)"],
		["area:calendar-body", "calendar-body (read event details)"],
	])("names the %s grant by its area", async (tool, label) => {
		const grant: WebMcpGrantView = { kind: "remembered", site: "https://live.com", tool, expiresAt: Date.UTC(2026, 11, 13) };
		const { container } = mount([grant]);
		await settle();
		expect(container.querySelector("b")?.textContent).toBe(label);
	});

	it("renders session and remembered grants like the popup rows", async () => {
		const { container } = mount([session, remembered]);
		await settle();

		expect([...container.querySelectorAll(".drive")].map((row) => row.textContent)).toEqual([
			"dg_outlook_movelive.com · this sessionabcdef12Revoke",
			"dg_outlook_flaglive.com · 30 daysRemembered until 2026-12-13Revoke",
		]);
		expect(container.querySelector("[data-webmcp-grants-empty]")?.hasAttribute("hidden")).toBe(true);
	});

	it("lists remembered site grants with site, scope, PHI and expiry", async () => {
		const { container } = mount([siteAll, siteGroup]);
		await settle();

		expect([...container.querySelectorAll(".drive")].map((row) => row.textContent)).toEqual([
			"Site accessexample.com · all sessions · PHI yesRemembered until 2026-12-13Revoke",
			"Site accessexample.com · this folder and agent group · PHI noRemembered until 2026-12-14Revoke",
		]);
	});

	it("revoke on a site grant sends that grant unchanged and redraws without it", async () => {
		const { container, sent } = mount([siteAll, siteGroup]);
		await settle();
		const revoke = container.querySelectorAll('[aria-label^="Revoke Site access"]')[1] as unknown as HTMLElement;
		revoke.click();
		await settle();

		expect(sent.filter((message) => message.type === MSG.webmcpRevoke)).toEqual([{ type: MSG.webmcpRevoke, grant: siteGroup }]);
	});

	it("labels session rows with the pairing name, as the popup does", async () => {
		const { container } = mount([session], { ok: true }, undefined, [
			{ sessionId: session.sessionId, agentIdentity: "sbxtest", connected: true },
		]);
		await settle();

		expect(container.querySelector(".drive")?.textContent).toContain("sbxtest (abcdef12)");
	});

	it("revoke sends the popup revoke message with that grant, then redraws", async () => {
		const { container, sent } = mount([session, remembered]);
		await settle();
		revokeButton(container).click();
		await settle();

		expect(sent.filter((message) => message.type === MSG.webmcpRevoke)).toEqual([{ type: MSG.webmcpRevoke, grant: session }]);
		expect(container.querySelectorAll(".drive")).toHaveLength(1);
	});

	it("Revoke all sends the revoke-all message and shows the empty state", async () => {
		const { container, sent } = mount([session, remembered]);
		await settle();
		revokeAllButton(container).click();
		await settle();

		expect(sent.filter((message) => message.type === MSG.webmcpRevokeAll)).toEqual([{ type: MSG.webmcpRevokeAll }]);
		expect(container.querySelectorAll(".drive")).toHaveLength(0);
		expect(container.textContent).toContain(NO_WEBMCP_GRANTS);
	});

	it("shows the empty state and no Revoke all when nothing is granted", async () => {
		const { container } = mount([]);
		await settle();

		expect(container.querySelector("[data-webmcp-grants-empty]")?.hasAttribute("hidden")).toBe(false);
		expect(revokeAllButton(container).hidden).toBe(true);
	});

	it("reloads the list when the page regains focus or the hash changes", async () => {
		const { container, window, setGrants } = mount([]);
		await settle();
		setGrants([session]);
		window.dispatchEvent(new window.Event("focus"));
		await settle();
		expect(container.querySelectorAll(".drive")).toHaveLength(1);

		setGrants([session, remembered]);
		window.location.hash = "mcp";
		await settle();
		expect(container.querySelectorAll(".drive")).toHaveLength(2);
	});

	it("reports a failed grant list instead of showing the empty state as truth", async () => {
		const { container } = mount([], { ok: true }, { ok: false, error: "Storage read failed." });
		await settle();

		expect(container.querySelector('[role="status"]')?.textContent).toBe("Storage read failed.");
		expect(container.querySelectorAll(".drive")).toHaveLength(0);
		expect(container.querySelector("[data-webmcp-grants-empty]")?.hasAttribute("hidden")).toBe(true);
	});

	it("shows a failed revoke", async () => {
		const { container } = mount([session], { ok: false, error: "Unknown Web MCP grant." });
		await settle();
		revokeButton(container).click();
		await settle();

		expect(container.querySelector('[role="status"]')?.textContent).toBe("Unknown Web MCP grant.");
	});
});
