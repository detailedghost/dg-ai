import { afterEach, describe, expect, it } from "bun:test";
import { REMEMBER_DAYS } from "@/lib/background/grant-store";
import { BUILT_IN_SCRIPTS, WEBMCP_MAX_SCRIPTS } from "@dg/common";
import { MSG, type WebMcpGrantView } from "@dg/pages/chat-messages";
import { Window } from "happy-dom";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import { createWebMcpScripts, handleWebMcpRequest, USER_SCRIPTS_OFF, type WebMcpRequestSeams } from "@/lib/background/webmcp-scripts";
import { mountWebMcpSection, WEBMCP_DOCS_URL, WEBMCP_UNAVAILABLE_NOTE } from "../entrypoints/options/webmcp-section";

const windows = new Set<Window>();

afterEach(async () => {
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

const BUILT_INS = BUILT_IN_SCRIPTS.length;
const CODE = `// ==WebMcpScript==\n// @name Notion clip\n// @match https://www.notion.so/*\n// ==/WebMcpScript==\nregisterTool({ name: "dg_notion_clip" });`;
const FETCHED = {
	code: CODE,
	name: "Notion clip",
	matches: ["https://www.notion.so/*"],
	tools: ["dg_notion_clip"],
	bytes: 142,
	sha256: "",
	fetchedFrom: "https://cdn.jsdelivr.net/gh/acme/s@1.0.0/clip.js",
	movedToHost: undefined as string | undefined,
};

function memoryStorage() {
	const data: Record<string, unknown> = {};
	return {
		local: {
			get: async (keys: string | string[] | null) =>
				keys === null ? { ...data } : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in data).map((key) => [key, data[key]])),
			set: async (items: Record<string, unknown>) => void Object.assign(data, items),
			remove: async (keys: string | string[]) => {
				for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
			},
		},
	};
}

const signer = createWebMcpSigner({ loadKey: () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]) });

const outlookMail: WebMcpGrantView = { kind: "remembered", site: "https://office.com", tool: "area:mail", expiresAt: Date.UTC(2026, 11, 20) };
const moveGrant: WebMcpGrantView = { kind: "session", sessionId: "abcdef123456", site: "https://live.com", tool: "dg_outlook_move" };

let inFlight = 0;

async function settle(): Promise<void> {
	do {
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	} while (inFlight > 0);
	await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function mount({
	available = true,
	grants: initialGrants = [],
	grantsFail,
	grantsHold,
	seams = {},
}: { available?: boolean; grants?: WebMcpGrantView[]; grantsFail?: string; grantsHold?: { next?: Promise<void> }; seams?: WebMcpRequestSeams } = {}) {
	const window = new Window();
	windows.add(window);
	const document = window.document as unknown as Document;
	const container = document.createElement("div");
	document.body.appendChild(container);
	const scripts = createWebMcpScripts({ signer, storage: memoryStorage(), scripting: null, userScripts: null, newId: () => `s${++id}` });
	let id = 0;
	let grants = initialGrants;
	const messages: { type: string; [key: string]: unknown }[] = [];
	mountWebMcpSection(container, {
		available,
		request: async (message) => {
			messages.push(message);
			if (message.type === MSG.webmcpGrantsRequest && grantsHold?.next !== undefined) {
				const snapshot = grants;
				const gate = grantsHold.next;
				grantsHold.next = undefined;
				await gate;
				return { grants: snapshot };
			}
			inFlight++;
			try {
				if (message.type === MSG.webmcpGrantsRequest) return grantsFail === undefined ? { grants } : { ok: false, error: grantsFail };
				if (message.type === MSG.connectionRequest) return { sessions: [] };
				if (message.type === MSG.webmcpRevoke) {
					const target = message.grant as WebMcpGrantView;
					grants = grants.filter((grant) => !(JSON.stringify(grant) === JSON.stringify(target)));
					return { ok: true };
				}
				return await handleWebMcpRequest(scripts, message, seams);
			} finally {
				inFlight--;
			}
		},
	});
	await settle();
	const q = <T extends Element>(selector: string) => container.querySelector(selector) as unknown as T;
	const all = <T extends Element>(selector: string) => [...container.querySelectorAll(selector)] as unknown as T[];
	const byText = (label: string) => all<HTMLButtonElement>("button").find((entry) => entry.textContent?.trim() === label) as HTMLButtonElement;
	const click = async (node: Element) => {
		(node as HTMLElement).click();
		await settle();
	};
	const flip = async (box: HTMLInputElement, checked: boolean) => {
		box.checked = checked;
		box.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("change"));
		await settle();
	};
	const type = (selector: string, value: string) => {
		q<HTMLInputElement | HTMLTextAreaElement>(selector).value = value;
	};
	const writes = () => messages.filter((message) => message.type.startsWith("dg-webmcp:") && !["dg-webmcp:list", "dg-webmcp:code", "dg-webmcp:fetch-link"].includes(message.type));
	return { container, scripts, messages, writes, q, all, byText, click, flip, type, window };
}

async function addByLink(ctx: Awaited<ReturnType<typeof mount>>, link = "https://github.com/acme/s/blob/main/clip.js") {
	await ctx.click(ctx.q('[data-testid="add-open"]'));
	ctx.type('[aria-label="Script link"]', link);
	await ctx.click(ctx.byText("Fetch"));
}

const linkSeams = (overrides: Partial<typeof FETCHED> = {}): WebMcpRequestSeams => ({
	fetchLink: async () => ({ ...FETCHED, sha256: await sha(CODE), ...overrides }),
});

async function sha(text: string): Promise<string> {
	const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("Web MCP section", () => {
	it("is one verifiable root with a heading, the script count and the docs link", async () => {
		const { container, q } = await mount();
		expect(q("[data-verify-root]").getAttribute("data-verify-root")).toBe("webmcp-tab");
		expect(container.querySelectorAll("h2")).toHaveLength(1);
		expect(container.textContent).toContain("Web MCP");
		expect(container.textContent).toContain(`0 of ${WEBMCP_MAX_SCRIPTS} added scripts`);
		const link = q<HTMLAnchorElement>("a[href]");
		expect(link.getAttribute("href")).toBe(WEBMCP_DOCS_URL);
		expect(WEBMCP_DOCS_URL).toEndWith("/docs/webmcp-scripts.md");
		expect(link.textContent).toContain("How to install your own or third-party scripts");
	});

	it("lists a toggle row for each built-in first, on by default", async () => {
		const { all, q } = await mount();
		expect(all('[data-testid^="script-"]')).toHaveLength(BUILT_INS);
		const first = BUILT_IN_SCRIPTS[0];
		expect(q<HTMLInputElement>(`[data-testid="toggle-${first.id}"]`).checked).toBe(true);
		expect(q(`[data-testid="toggle-${first.id}"]`).getAttribute("role")).toBe("switch");
		expect(q(`[data-testid="script-${first.id}"]`).textContent).toContain("built in");
	});

	it("keeps mail and calendar tools and grants on their own built-in rows", async () => {
		const calendar: WebMcpGrantView = { kind: "remembered", site: "https://office.com", tool: "area:calendar", expiresAt: Date.UTC(2026, 11, 20) };
		const { q, click } = await mount({ grants: [outlookMail, calendar] });
		await click(q('[data-testid="script-outlook"] .pw-name'));
		await click(q('[data-testid="script-outlook-calendar"] .pw-name'));
		const mail = q<HTMLElement>('[data-testid="script-outlook"]');
		const events = q<HTMLElement>('[data-testid="script-outlook-calendar"]');
		expect(mail.textContent).toContain("dg_outlook_list");
		expect(mail.textContent).not.toContain("dg_outlook_calendar_list");
		expect(events.textContent).toContain("dg_outlook_calendar_list");
		expect(mail.querySelector('[data-testid="grant"]')?.textContent).toContain("mail (list and search)");
		expect(events.querySelector('[data-testid="grant"]')?.textContent).toContain("calendar (list and search events)");
		expect(mail.querySelectorAll('[data-testid="grant"]')).toHaveLength(1);
		expect(events.querySelectorAll('[data-testid="grant"]')).toHaveLength(1);
	});

	it("switches a built-in off and on through the background", async () => {
		const { q, flip, writes } = await mount();
		const id = BUILT_IN_SCRIPTS[0].id;
		const toggle = q<HTMLInputElement>(`[data-testid="toggle-${id}"]`);
		await flip(toggle, false);
		expect(writes()).toEqual([{ type: "dg-webmcp:set-enabled", id, enabled: false }]);
		expect(q<HTMLInputElement>(`[data-testid="toggle-${id}"]`).checked).toBe(false);
	});

	it("expands a row to its sites, its tools with approval badges and the collapsed legend", async () => {
		const { q, click, container } = await mount();
		const id = BUILT_IN_SCRIPTS[0].id;
		const name = q<HTMLButtonElement>(`[data-testid="script-${id}"] .pw-name`);
		expect(name.getAttribute("aria-expanded")).toBe("false");
		await click(name);
		expect(q(`[data-testid="script-${id}"] .pw-name`).getAttribute("aria-expanded")).toBe("true");
		const row = q<HTMLElement>(`[data-testid="script-${id}"]`);
		expect(row.textContent).toContain("https://outlook.office.com/*");
		expect(row.querySelector(".pw-class-area")?.textContent).toBe("area");
		expect(row.querySelector(".pw-class-each")?.textContent).toBe("each");
		const legend = row.querySelector("details") as unknown as HTMLDetailsElement;
		expect(legend.open).toBe(false);
		expect(legend.querySelector("summary")?.textContent).toBe("What do the approval badges mean?");
		expect(container.textContent).toContain(`${REMEMBER_DAYS} days`);
	});

	it("shows a grant under its script with an info button that opens the plain description", async () => {
		const { q, click } = await mount({ grants: [outlookMail, moveGrant] });
		const id = BUILT_IN_SCRIPTS[0].id;
		await click(q(`[data-testid="script-${id}"] .pw-name`));
		const grants = [...q<HTMLElement>(`[data-testid="script-${id}"]`).querySelectorAll('[data-testid="grant"]')];
		expect(grants).toHaveLength(2);
		const info = grants[0]?.querySelector(".pw-info") as unknown as HTMLButtonElement;
		const bubble = q<HTMLElement>(`#${info.getAttribute("aria-controls")}`);
		expect(info.getAttribute("aria-expanded")).toBe("false");
		expect(bubble.hidden).toBe(true);
		await click(info);
		expect(info.getAttribute("aria-expanded")).toBe("true");
		expect(bubble.hidden).toBe(false);
		expect(bubble.textContent).toContain("dg_outlook_list");
		expect(bubble.textContent).toContain(`${REMEMBER_DAYS} days`);
		expect(bubble.textContent).toContain("2026-12-20");
	});

	it("revokes one grant by its key and removes it from the list", async () => {
		const { q, click, messages } = await mount({ grants: [moveGrant] });
		const id = BUILT_IN_SCRIPTS[0].id;
		await click(q(`[data-testid="script-${id}"] .pw-name`));
		await click(q('[aria-label^="Revoke dg_outlook_move on live.com"]'));
		expect(messages.find((message) => message.type === MSG.webmcpRevoke)?.grant).toEqual(moveGrant);
		expect(q('[data-testid="grant"]')).toBeNull();
		expect(q(`[data-testid="script-${id}"]`).textContent).toContain("No grants");
	});

	it("shows a read-only site grant as Site access (read-only) for this session and revokes it by its own view", async () => {
		const scoped: WebMcpGrantView = { kind: "scoped", sessionId: "abcdef123456", site: "https://live.com", access: "read", source: "prompt" };
		const { q, click, messages } = await mount({ grants: [scoped] });
		const id = BUILT_IN_SCRIPTS[0].id;
		await click(q(`[data-testid="script-${id}"] .pw-name`));
		const line = q<HTMLElement>('[data-testid="grant"]');

		expect(line.querySelector("b")?.textContent).toContain("Site access (read-only)");
		expect(line.textContent).toContain("live.com · this session");
		await click(q('[aria-label^="Revoke Site access (read-only) on live.com"]'));
		expect(messages.find((message) => message.type === MSG.webmcpRevoke)?.grant).toEqual(scoped);
		expect(q('[data-testid="grant"]')).toBeNull();
	});

	it("keeps the newer view when an older refresh ends last", async () => {
		const hold: { next?: Promise<void> } = {};
		const { q, click, window } = await mount({ grants: [moveGrant], grantsHold: hold });
		const id = BUILT_IN_SCRIPTS[0].id;
		await click(q(`[data-testid="script-${id}"] .pw-name`));
		let release: () => void = () => {};
		hold.next = new Promise<void>((resolve) => (release = resolve));
		window.dispatchEvent(new window.Event("focus"));
		await settle();
		await click(q('[aria-label^="Revoke dg_outlook_move on live.com"]'));
		expect(q('[data-testid="grant"]')).toBeNull();
		release();
		await settle();
		expect(q('[data-testid="grant"]')).toBeNull();
	});

	it("shows the error and not an empty grant list when the grant lookup fails", async () => {
		const { q } = await mount({ grantsFail: "Storage is not readable." });
		expect(q('[role="status"]').textContent).toContain("Storage is not readable.");
	});

	it("keeps what the person typed on another tab when a pending link fetch ends", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		const ctx = await mount({ seams: { fetchLink: async () => (await gate, { ...FETCHED, sha256: await sha(CODE) }) } });
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		ctx.type('[aria-label="Script link"]', "https://github.com/acme/s/blob/main/clip.js");
		(ctx.byText("Fetch") as HTMLElement).click();
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		ctx.q<HTMLElement>('[data-testid="add-paste"]').click();
		const typed = ctx.q<HTMLTextAreaElement>("[data-webmcp-code]");
		typed.value = "my draft";
		release();
		await new Promise<void>((resolve) => setTimeout(resolve, 20));
		expect(typed.isConnected).toBe(true);
		expect(typed.value).toBe("my draft");
	});

	it("opens the add dialog on Link, Paste and File tabs", async () => {
		const { q, all, click } = await mount();
		await click(q('[data-testid="add-open"]'));
		expect(all('[role="tab"]').map((tab) => tab.textContent)).toEqual(["Link", "Paste", "File"]);
		expect(q('[data-testid="add-link"]').getAttribute("aria-selected")).toBe("true");
		await click(q('[data-testid="add-paste"]'));
		expect(q("[data-webmcp-code]")).not.toBeNull();
		await click(q('[data-testid="add-file"]'));
		expect(q('input[type="file"]')).not.toBeNull();
	});

	it("disables adding and shows the note when user scripts are unavailable", async () => {
		const { q, container } = await mount({ available: false });
		expect(container.textContent).toContain(WEBMCP_UNAVAILABLE_NOTE);
		expect(q<HTMLButtonElement>('[data-testid="add-open"]').disabled).toBe(true);
	});

	it("adds a pasted script off and needing approval, expanded with its code and every site", async () => {
		const { q, click, type, byText, writes, container } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "Flights");
		type("[data-webmcp-sites]", "https://flights.example.test/*\nhttps://deals.example.test/*");
		type("[data-webmcp-code]", `registerTool({ name: "dg_flights_find" });`);
		await click(byText("Add script"));
		expect(writes()).toEqual([
			{
				type: "dg-webmcp:add",
				name: "Flights",
				matches: ["https://flights.example.test/*", "https://deals.example.test/*"],
				code: `registerTool({ name: "dg_flights_find" });`,
				source: "paste",
			},
		]);
		const row = q<HTMLElement>('[data-testid="script-s1"]');
		expect(row.textContent).toContain("Needs approval");
		expect(row.textContent).toContain("https://deals.example.test/*");
		expect(row.querySelector("pre")?.textContent).toContain("dg_flights_find");
		expect(row.querySelector(".pw-class-each")?.textContent).toBe("each");
		expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(false);
	});

	it("approves a script, then toggles it off and on", async () => {
		const { q, click, flip, type, byText, writes } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "Flights");
		type("[data-webmcp-sites]", "https://flights.example.test/*");
		type("[data-webmcp-code]", "run();");
		await click(byText("Add script"));
		await click(q('[data-testid="approve-s1"]'));
		expect(writes().at(-1)).toMatchObject({ type: "dg-webmcp:approve", id: "s1" });
		const toggle = q<HTMLInputElement>('[data-testid="toggle-s1"]');
		expect(toggle.checked).toBe(true);
		await flip(toggle, false);
		expect(writes().at(-1)).toEqual({ type: "dg-webmcp:set-enabled", id: "s1", enabled: false });
	});

	it("removes a third-party row and gives a built-in no Remove button", async () => {
		const { q, click, type, byText, writes, all } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "Flights");
		type("[data-webmcp-sites]", "https://flights.example.test/*");
		type("[data-webmcp-code]", "run();");
		await click(byText("Add script"));
		await click(byText("Remove"));
		expect(writes().at(-1)).toEqual({ type: "dg-webmcp:remove", id: "s1" });
		expect(q('[data-testid="script-s1"]')).toBeNull();
		await click(q(`[data-testid="script-${BUILT_IN_SCRIPTS[0].id}"] .pw-name`));
		expect(all("button").filter((button) => button.textContent === "Remove")).toHaveLength(0);
	});

	it("shows the rejection and keeps the dialog open when add fails", async () => {
		const { q, click, type, byText, container, writes } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "Flights");
		type("[data-webmcp-sites]", "http://flights.example.test/*");
		type("[data-webmcp-code]", "run();");
		await click(byText("Add script"));
		expect(container.querySelector("dialog [role='alert']")?.textContent).toContain("match");
		expect(writes()).toHaveLength(1);
		expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
	});

	it("renders a hostile script name as text", async () => {
		const { q, click, type, byText } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "<img src=x onerror=alert(1)>");
		type("[data-webmcp-sites]", "https://a.example.test/*");
		type("[data-webmcp-code]", "run();");
		await click(byText("Add script"));
		const row = q<HTMLElement>('[data-testid="script-s1"]');
		expect(row.querySelector("img")).toBeNull();
		expect(row.textContent).toContain("<img src=x");
	});

	it("shows why an approved script is not running", async () => {
		const { q, click, type, byText, container } = await mount();
		await click(q('[data-testid="add-open"]'));
		await click(q('[data-testid="add-paste"]'));
		type("[data-webmcp-name]", "Flights");
		type("[data-webmcp-sites]", "https://flights.example.test/*");
		type("[data-webmcp-code]", "run();");
		await click(byText("Add script"));
		await click(q('[data-testid="approve-s1"]'));
		await click(q('[data-testid="script-s1"] .pw-name'));
		expect(container.querySelector('[data-testid="script-s1"] [data-webmcp-problem]')?.textContent).toBe(USER_SCRIPTS_OFF);
	});
});

describe("Web MCP section, header prefill", () => {
	const change = (ctx: Awaited<ReturnType<typeof mount>>, node: Element, type: string) =>
		node.dispatchEvent(new (ctx.window as unknown as { Event: typeof Event }).Event(type));

	it("prefills an empty name and sites from the header of pasted code", async () => {
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-paste"]'));
		ctx.type("[data-webmcp-code]", CODE);
		change(ctx, ctx.q("[data-webmcp-code]"), "input");
		expect(ctx.q<HTMLInputElement>("[data-webmcp-name]").value).toBe("Notion clip");
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("https://www.notion.so/*");
	});

	it("keeps a name and sites the person already typed", async () => {
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-paste"]'));
		ctx.type("[data-webmcp-name]", "Mine");
		ctx.type("[data-webmcp-sites]", "https://mine.example.test/*");
		ctx.type("[data-webmcp-code]", CODE);
		change(ctx, ctx.q("[data-webmcp-code]"), "input");
		expect(ctx.q<HTMLInputElement>("[data-webmcp-name]").value).toBe("Mine");
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("https://mine.example.test/*");
	});

	it("prefills the sites and uses the header name for a chosen file", async () => {
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-file"]'));
		const input = ctx.q<HTMLInputElement>('input[type="file"]');
		Object.defineProperty(input, "files", { value: [{ name: "clip.js", text: async () => CODE }] });
		change(ctx, input, "change");
		await settle();
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("https://www.notion.so/*");
		await ctx.click(ctx.byText("Add script"));
		expect(ctx.writes().at(-1)).toMatchObject({ name: "Notion clip", matches: ["https://www.notion.so/*"], source: "file", code: CODE });
	});
});

describe("Web MCP section, add dialog races", () => {
	const change = (ctx: Awaited<ReturnType<typeof mount>>, node: Element, type: string) =>
		node.dispatchEvent(new (ctx.window as unknown as { Event: typeof Event }).Event(type));

	it("replaces sites filled from the previous file when another file is chosen", async () => {
		const other = CODE.replace("notion.so", "example.test").replace("Notion clip", "Other");
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-file"]'));
		const input = ctx.q<HTMLInputElement>('input[type="file"]');
		for (const code of [CODE, other]) {
			Object.defineProperty(input, "files", { value: [{ name: "clip.js", text: async () => code }], configurable: true });
			change(ctx, input, "change");
			await settle();
		}
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("https://www.example.test/*");
	});

	it("clears sites from the previous file when the next file has no header", async () => {
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-file"]'));
		const input = ctx.q<HTMLInputElement>('input[type="file"]');
		for (const code of [CODE, "registerTool({});"]) {
			Object.defineProperty(input, "files", { value: [{ name: "clip.js", text: async () => code }], configurable: true });
			change(ctx, input, "change");
			await settle();
		}
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("");
	});

	it("recomputes the approval badges when the sites of a fetched script change", async () => {
		const code = `registerTool({ name: "dg_outlook_list" });`;
		const ctx = await mount({ seams: { fetchLink: async () => ({ ...FETCHED, code, matches: ["https://example.test/*"], tools: ["dg_outlook_list"], sha256: await sha(code) }) } });
		await addByLink(ctx);
		const badges = () => ctx.q<HTMLElement>('[data-testid="link-review"]').textContent ?? "";
		const before = badges();
		const sites = ctx.q<HTMLTextAreaElement>('[aria-label="Sites"]');
		sites.value = "https://outlook.office.com/*";
		sites.dispatchEvent(new (ctx.window as unknown as { Event: typeof Event }).Event("input"));
		expect(badges()).not.toBe(before);
	});

	it("keeps sites the person typed when another file is chosen", async () => {
		const ctx = await mount();
		await ctx.click(ctx.q('[data-testid="add-open"]'));
		await ctx.click(ctx.q('[data-testid="add-file"]'));
		const input = ctx.q<HTMLInputElement>('input[type="file"]');
		Object.defineProperty(input, "files", { value: [{ name: "a.js", text: async () => CODE }], configurable: true });
		change(ctx, input, "change");
		await settle();
		ctx.type("[data-webmcp-sites]", "https://mine.test/*");
		Object.defineProperty(input, "files", { value: [{ name: "b.js", text: async () => CODE }], configurable: true });
		change(ctx, input, "change");
		await settle();
		expect(ctx.q<HTMLTextAreaElement>("[data-webmcp-sites]").value).toBe("https://mine.test/*");
	});

	it("ignores a slow fetch from a dialog that was closed and opened again", async () => {
		const releases: (() => void)[] = [];
		const answers = [{ ...FETCHED, name: "Old", sha256: await sha(CODE) }, { ...FETCHED, name: "New", sha256: await sha(CODE) }];
		let n = 0;
		const ctx = await mount({
			seams: {
				fetchLink: async () => {
					const mine = answers[n++] as typeof FETCHED;
					await new Promise<void>((resolve) => releases.push(resolve));
					return mine;
				},
			},
		});
		const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
		ctx.q<HTMLElement>('[data-testid="add-open"]').click();
		ctx.type('[aria-label="Script link"]', "https://github.com/acme/s/blob/main/old.js");
		ctx.byText("Fetch").click();
		await wait();
		ctx.q<HTMLElement>('[data-testid="add-open"]').click();
		ctx.type('[aria-label="Script link"]', "https://github.com/acme/s/blob/main/new.js");
		ctx.byText("Fetch").click();
		await wait();
		releases[1]?.();
		await wait();
		releases[0]?.();
		await wait();
		expect(ctx.q<HTMLInputElement>('[data-testid="link-name"]').value).toBe("New");
	});
});

describe("Web MCP section, add from a link", () => {
	it("fetches once and reviews name, sites, tools, size, hash and the address it came from", async () => {
		const ctx = await mount({ seams: linkSeams() });
		await addByLink(ctx);
		expect(ctx.messages.filter((message) => message.type === "dg-webmcp:fetch-link")).toEqual([
			{ type: "dg-webmcp:fetch-link", url: "https://github.com/acme/s/blob/main/clip.js" },
		]);
		const review = ctx.q<HTMLElement>('[data-testid="link-review"]');
		expect(ctx.q<HTMLInputElement>('[data-testid="link-name"]').value).toBe("Notion clip");
		expect(review.textContent).toContain(FETCHED.fetchedFrom);
		expect(review.textContent).toContain("142 B");
		expect(review.textContent).toContain(await sha(CODE));
		expect(review.textContent).toContain("dg_notion_clip");
		expect(ctx.q<HTMLTextAreaElement>('[aria-label="Sites"]').value).toBe("https://www.notion.so/*");
		expect(ctx.q<HTMLElement>('[data-testid="link-code"]').textContent).toBe(CODE);
		expect(ctx.writes()).toEqual([]);
	});

	it("stores the reviewed script with source link and the origin, then approves it", async () => {
		const ctx = await mount({ seams: linkSeams() });
		await addByLink(ctx);
		await ctx.click(ctx.q('[data-testid="link-approve"]'));
		expect(ctx.writes()).toEqual([
			{
				type: "dg-webmcp:add",
				name: "Notion clip",
				matches: ["https://www.notion.so/*"],
				code: CODE,
				source: "link",
				origin: FETCHED.fetchedFrom,
			},
			{ type: "dg-webmcp:approve", id: "s1", sha256: await sha(CODE) },
		]);
		const row = ctx.q<HTMLElement>('[data-testid="script-s1"]');
		expect(row.textContent).toContain("from link");
		expect(ctx.q<HTMLInputElement>('[data-testid="toggle-s1"]').checked).toBe(true);
	});

	it("stores the sites the person edited", async () => {
		const ctx = await mount({ seams: linkSeams() });
		await addByLink(ctx);
		ctx.type('[aria-label="Sites"]', "https://notion.so/*\nhttps://www.notion.so/*");
		await ctx.click(ctx.q('[data-testid="link-approve"]'));
		expect(ctx.writes()[0]?.matches).toEqual(["https://notion.so/*", "https://www.notion.so/*"]);
	});

	it("warns when a redirect moved the fetch to another host", async () => {
		const ctx = await mount({ seams: linkSeams({ movedToHost: "objects.example.test" }) });
		await addByLink(ctx);
		const warning = ctx.q<HTMLElement>('[data-testid="link-moved"]');
		expect(warning.textContent).toContain("objects.example.test");
	});

	it("shows the fetch error and stores nothing", async () => {
		const ctx = await mount({
			seams: {
				fetchLink: async () => {
					throw new Error("Only https links are allowed.");
				},
			},
		});
		await addByLink(ctx, "http://example.test/a.js");
		expect(ctx.q('[role="alert"]')?.textContent).toContain("Only https links are allowed.");
		expect(ctx.writes()).toEqual([]);
	});

	it("tells the person to name the sites when the script has no header", async () => {
		const ctx = await mount({ seams: linkSeams({ matches: [] }) });
		await addByLink(ctx);
		expect(ctx.q<HTMLTextAreaElement>('[aria-label="Sites"]').value).toBe("");
		await ctx.click(ctx.q('[data-testid="link-approve"]'));
		expect(ctx.q('[role="alert"]')?.textContent).toContain("matches");
	});

	it("gives a link script no replace control and names its origin", async () => {
		const ctx = await mount({ seams: linkSeams() });
		await addByLink(ctx);
		await ctx.click(ctx.q('[data-testid="link-approve"]'));
		await ctx.click(ctx.q('[data-testid="script-s1"] .pw-name'));
		const row = ctx.q<HTMLElement>('[data-testid="script-s1"]');
		expect(row.querySelector('input[type="file"]')).toBeNull();
		expect(row.textContent).toContain(FETCHED.fetchedFrom);
		expect(row.textContent).toContain("add the link again");
	});
});

describe("Web MCP section source", () => {
	it.each(["webmcp-section.ts", "webmcp-add-dialog.ts"])("%s never registers scripts, stores data, fetches or writes markup itself", (file) => {
		const source = require("node:fs").readFileSync(new URL(`../entrypoints/options/${file}`, import.meta.url), "utf8") as string;
		expect(source).not.toMatch(/registerContentScripts|userScripts|innerHTML|storage\.|\bfetch\(/);
	});
});
