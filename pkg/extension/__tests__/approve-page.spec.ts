import { afterEach, describe, expect, it } from "bun:test";
import { openPrompt, restorePromptGlobals } from "./utils/prompt-page-harness";

afterEach(restorePromptGlobals);

const REQUEST = {
	title: "Allow send_email on outlook.office.com?",
	origin: "https://outlook.office.com",
	lines: ["Agent: claude-code", "Tool: send_email", 'Args: {"to":"sam@contoso.com","subject":"Q3","body":"Hi","cc":["a"],"bcc":[]}'],
	denyText: "The user denied send_email in the browser.",
};
const DURATIONS = { ...REQUEST, durations: true, groupAvailable: true };
const answer = (id: string, fields: Record<string, unknown>) => ({ type: "dg-approval:answer", id, ...fields });

describe("approve page", () => {
	it("focuses no button, so a stray Enter or Space cannot answer it", async () => {
		const page = await openPrompt("approve", { title: "T", origin: "https://a.test", lines: ["x"] });
		const focused = page.doc.activeElement;
		expect(focused?.tagName === "BUTTON" || focused?.tagName === "INPUT").toBe(false);
		expect(page.sent).toEqual([{ type: "dg-approval:get", id: page.id }]);
		await page.close();
	});

	it("offers Allow and Deny only, with no Scope or Remember when the request has no durations", async () => {
		const page = await openPrompt("approve", REQUEST);
		expect([...page.doc.querySelectorAll(".optcard b")].map((node) => node.textContent)).toEqual(["Allow", "Deny"]);
		expect(page.query<HTMLElement>(".rem").hidden).toBe(true);
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "allow", scope: "session", remember: "session" }));
		await page.close();
	});

	it("shows Scope and Remember when durations are offered and sends the picked combo", async () => {
		const page = await openPrompt("approve", DURATIONS);
		expect(page.query<HTMLElement>(".rem").hidden).toBe(false);
		page.choose("#prompt-scope", "all");
		page.choose("#prompt-remember", "30d");
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "allow", scope: "all", remember: "30d" }));
		await page.close();
	});

	it("cannot send this session plus 30 days when no group key exists", async () => {
		const page = await openPrompt("approve", { ...DURATIONS, groupAvailable: false });
		expect(page.query<HTMLOptionElement>('#prompt-remember option[value="30d"]').disabled).toBe(true);
		page.choose("#prompt-remember", "30d");
		await page.click(".act-ok");
		expect(page.sent.map((message) => message.type)).toEqual(["dg-approval:get"]);
		await page.close();
	});

	it("shows the field lines as key and value rows and the args as a key and value block", async () => {
		const page = await openPrompt("approve", REQUEST);
		expect([...page.doc.querySelectorAll(".kv dt")].map((node) => node.textContent)).toEqual(["Agent", "Tool"]);
		expect([...page.doc.querySelectorAll(".kv dd")].map((node) => node.textContent)).toEqual(["claude-code", "send_email"]);
		expect([...page.doc.querySelectorAll(".akv dt")].map((node) => node.textContent)).toEqual(["to", "subject", "body", "cc", "bcc"]);
		expect([...page.doc.querySelectorAll(".akv dd")].map((node) => node.textContent)).toEqual([
			"sam@contoso.com",
			"Q3",
			"Hi",
			'["a"]',
			"[]",
		]);
		expect(page.query(".args-h").textContent).toContain("5 fields");
		await page.close();
	});

	it("expands and collapses the args with Show all", async () => {
		const page = await openPrompt("approve", REQUEST);
		const args = page.query<HTMLElement>(".args");
		expect(args.classList.contains("open")).toBe(false);
		await page.clickText("Show all");
		expect(args.classList.contains("open")).toBe(true);
		expect(page.query(".lnk").textContent).toBe("Show less");
		expect(page.query(".lnk").getAttribute("aria-expanded")).toBe("true");
		await page.clickText("Show less");
		expect(args.classList.contains("open")).toBe(false);
		await page.close();
	});

	it("shows clipped args text as it is and escapes control characters in keys and values", async () => {
		const clipped = await openPrompt("approve", { ...REQUEST, lines: ['Args: {"note":"abc (40 more characters not shown)'] });
		expect(clipped.query(".akv dd").textContent).toBe('{"note":"abc (40 more characters not shown)');
		await clipped.close();
		const bidi = await openPrompt("approve", { ...REQUEST, lines: ['Args: {"k\\u202ee":"a\\u202eb"}'] });
		expect(bidi.query(".akv dt").textContent).toBe("k\\u202ee");
		expect(bidi.query(".akv dd").textContent).toBe("a\\u202eb");
		await bidi.close();
	});

	it("hides Scope and Remember on Deny and previews the agent error with the reason", async () => {
		const page = await openPrompt("approve", DURATIONS);
		page.choose("#prompt-scope", "all");
		page.card("deny");
		expect(page.query<HTMLElement>(".rem").hidden).toBe(true);
		expect(page.query(".agent-err").textContent).toBe("The user denied send_email in the browser.");
		page.type("#prompt-reason", "wrong mailbox");
		expect(page.query(".agent-err").textContent).toBe('The user denied send_email in the browser. Reason from the user: "wrong mailbox"');
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "deny", scope: "session", remember: "session", reason: "wrong mailbox" }));
		await page.close();
	});

	it("sends a plain Deny with no reason key", async () => {
		const page = await openPrompt("approve", REQUEST);
		page.card("deny");
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "deny", scope: "session", remember: "session" }));
		await page.close();
	});

	it("gives Confirm and Deny the same border and ink shadow", async () => {
		const css = await Bun.file(new URL("../lib/features/prompt.css", import.meta.url)).text();
		const block = (selector: string) => css.slice(css.indexOf(selector)).split("}")[0] ?? "";
		const base = block(".dgpop .act {");
		expect(base).toContain("border-color: var(--line)");
		expect(base).toContain("box-shadow: 0.25rem 0.25rem 0 var(--line)");
		expect(block(".dgpop .act-ok,")).toContain("border-color: var(--line)");
		expect(block(".dgpop .act-deny,")).toContain("border-color: var(--line)");
	});

	it("shows the gone state for an answered or expired request", async () => {
		const page = await openPrompt("approve", undefined);
		expect(page.query<HTMLElement>("#gone").hidden).toBe(false);
		expect(page.doc.querySelector(".act")).toBeNull();
		await page.close();
	});
});
