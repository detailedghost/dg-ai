import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "bun:test";
import { openPrompt, restorePromptGlobals } from "./utils/prompt-page-harness";

afterEach(restorePromptGlobals);

const REQUEST = { sessionId: "s1", siteKey: "https://outlook.office.com", named: "outlook.office.com and its subdomains", groupAvailable: true };
const answer = (id: string, fields: Record<string, unknown>) => ({ type: "dg-site-allow:answer", id, ...fields });

describe("site allow page", () => {
	it("focuses no button on open, so a stray Enter or Space cannot answer it", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		const focused = page.doc.activeElement;
		expect(focused?.tagName === "BUTTON" || focused?.tagName === "INPUT").toBe(false);
		expect(page.sent).toEqual([{ type: "dg-site-allow:get", id: page.id }]);
		await page.close();
	});

	it("names the site and offers Allow, Allow read-only, Allow (PHI) and Deny", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		expect(page.query(".site-big").textContent).toBe("outlook.office.com and its subdomains");
		expect([...page.doc.querySelectorAll(".optcard b")].map((node) => node.textContent)).toEqual([
			"Allow",
			"Allow read-only",
			"Allow (PHI: no page reads)",
			"Deny",
		]);
		expect(page.doc.body.textContent).not.toContain("own window");
		expect(page.query<HTMLInputElement>('input[value="allow"]').checked).toBe(true);
		await page.close();
	});

	it("leaves out the plain Allow card on a marked site, points to the popup, and sends the PHI choice by default", async () => {
		const page = await openPrompt("site-allow", { ...REQUEST, marked: true });
		expect([...page.doc.querySelectorAll(".optcard b")].map((node) => node.textContent)).toEqual(["Allow (PHI: no page reads)", "Deny"]);
		expect(page.doc.body.textContent).toContain("You flagged this site as PHI. To let agents read it, use the DeeGee popup.");
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toMatchObject({ choice: "phi" });
		await page.close();
	});

	it.each([true, false])("says that agents can read the page where Everything is on (marked: %p)", async (marked) => {
		const page = await openPrompt("site-allow", { ...REQUEST, marked, readable: ["https://chart.office.com"] });
		page.card("phi");

		const titles = [...page.doc.querySelectorAll(".optcard b")].map((node) => node.textContent);
		expect(titles).toContain("Allow (PHI)");
		expect(titles).not.toContain("Allow (PHI: no page reads)");
		expect(page.doc.body.textContent).toContain('"Everything" is on in the DeeGee popup for https://chart.office.com, so agents can read the page there until it ends.');
		expect(page.query(".rule").textContent).toContain("Allowed with no page reads, except on https://chart.office.com while \"Everything\" is on there,");
		await page.close();
	});

	it("sends Allow for this session only by default", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "allow", scope: "session", remember: "session" }));
		expect(page.closed()).toBe(1);
		await page.close();
	});

	it("sends Allow (PHI) for all sessions and 30 days", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.card("phi");
		page.choose("#prompt-scope", "all");
		page.choose("#prompt-remember", "30d");
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "phi", scope: "all", remember: "30d" }));
		await page.close();
	});

	it.each([
		["session", "30d"],
		["all", "session"],
	] as const)("sends the %s and %s combo as picked", async (scope, remember) => {
		const page = await openPrompt("site-allow", REQUEST);
		page.choose("#prompt-scope", scope);
		page.choose("#prompt-remember", remember);
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "allow", scope, remember }));
		await page.close();
	});

	it("states the effect of the current combo in the rule line", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		expect(page.query(".rule").textContent).toBe(
			"Allowed on outlook.office.com and its subdomains for this agent session until this dg session ends.",
		);
		page.card("phi");
		page.choose("#prompt-scope", "all");
		expect(page.query(".rule").textContent).toContain("Allowed with no page reads");
		expect(page.query(".rule").textContent).toContain("for all agent sessions until this dg session ends.");
		expect(page.query(".rule").textContent).toContain("The PHI choice carries over.");
		await page.close();
	});

	it("disables this session plus 30 days with no group key and sends nothing for it", async () => {
		const page = await openPrompt("site-allow", { ...REQUEST, groupAvailable: false });
		const thirty = page.query<HTMLOptionElement>('#prompt-remember option[value="30d"]');
		expect(thirty.disabled).toBe(true);
		page.choose("#prompt-remember", "30d");
		expect(page.query<HTMLButtonElement>(".act-ok").disabled).toBe(true);
		await page.click(".act-ok");
		expect(page.sent.map((message) => message.type)).toEqual(["dg-site-allow:get"]);
		await page.close();
	});

	it("resets Remember when Scope returns to this session and the combo is not allowed", async () => {
		const page = await openPrompt("site-allow", { ...REQUEST, groupAvailable: false });
		page.choose("#prompt-scope", "all");
		expect(page.query<HTMLOptionElement>('#prompt-remember option[value="30d"]').disabled).toBe(false);
		page.choose("#prompt-remember", "30d");
		page.choose("#prompt-scope", "session");
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "allow", scope: "session", remember: "session" }));
		await page.close();
	});

	it("hides Scope and Remember on Deny and shows the agent error with the reason box and chips", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.choose("#prompt-scope", "all");
		page.card("deny");
		expect(page.query<HTMLElement>(".rem").hidden).toBe(true);
		expect(page.query<HTMLElement>(".act-ok").hidden).toBe(true);
		expect(page.query<HTMLElement>(".act-deny").hidden).toBe(false);
		expect(page.query<HTMLElement>(".reason").hidden).toBe(false);
		expect(page.query(".agent-err").textContent).toBe(
			"The user clicked Deny in the browser; the agent may not use outlook.office.com and its subdomains. Nothing ran.",
		);
		expect([...page.doc.querySelectorAll(".chip")].map((node) => node.textContent)).toEqual([
			"Wrong account",
			"Ask me first",
			"Not this site",
		]);
		expect(page.query<HTMLTextAreaElement>("#prompt-reason").maxLength).toBe(300);
		await page.close();
	});

	it("sends Deny with session scope even after a wider scope was picked, and no reason key when empty", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.choose("#prompt-scope", "all");
		page.choose("#prompt-remember", "30d");
		page.card("deny");
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "deny", scope: "session", remember: "session" }));
		await page.close();
	});

	it("fills the reason from a chip, previews the agent error live and sends the reason", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.card("deny");
		await page.clickText("Ask me first");
		expect(page.query<HTMLTextAreaElement>("#prompt-reason").value).toBe("Ask me first");
		expect(page.query(".agent-err").textContent).toEndWith('Nothing ran. Reason from the user: "Ask me first"');
		page.type("#prompt-reason", "wrong‮ account");
		expect(page.query(".agent-err").textContent).toEndWith('Reason from the user: "wrong\\u202e account"');
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toEqual(
			answer(page.id, { choice: "deny", scope: "session", remember: "session", reason: "wrong‮ account" }),
		);
		await page.close();
	});

	it("answers only once", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		await page.click(".act-ok");
		await page.click(".act-ok");
		expect(page.sent.filter((message) => message.type === "dg-site-allow:answer")).toHaveLength(1);
		await page.close();
	});

	it("shows the gone state for an answered or expired request", async () => {
		const page = await openPrompt("site-allow", undefined);
		expect(page.query<HTMLElement>("#gone").hidden).toBe(false);
		expect(page.doc.querySelector(".act")).toBeNull();
		await page.close();
	});

	it("sends deny when Deny is clicked while Allow is still selected", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toEqual(answer(page.id, { choice: "deny", scope: "session", remember: "session" }));
		await page.close();
	});

	it("keeps hidden elements hidden even under the button display rule", () => {
		const css = readFileSync(new URL("../lib/features/prompt.css", import.meta.url), "utf8");
		expect(css).toMatch(/\.dgpop \[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
	});
});
