import { afterEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { DG_ALWAYS_KEY } from "@/lib/background/site-allow-prompt";
import { BROWSER_AUTOMATION_TEXT, mountBrowserAutomationSection } from "../entrypoints/options/browser-automation-section";
import { openPrompt, restorePromptGlobals } from "./utils/prompt-page-harness";

const windows = new Set<Window>();

afterEach(async () => {
	restorePromptGlobals();
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

function mount(initial: Record<string, unknown>) {
	const window = new Window();
	windows.add(window);
	const data = { ...initial };
	const container = window.document.createElement("div") as unknown as HTMLElement;
	window.document.body.append(container as never);
	const sent: Record<string, unknown>[] = [];
	const send = async (message: Record<string, unknown>) => {
		sent.push(message);
		if (message["turnOff"] === true) delete data[DG_ALWAYS_KEY];
		return { ok: true, on: data[DG_ALWAYS_KEY] === true };
	};
	const mounted = mountBrowserAutomationSection(container, { send });
	return { container, data, sent, ready: mounted.ready };
}

describe("the Browser automation section of the options page", () => {
	it("shows Off, says where it can be turned on, and has no button that turns it on", async () => {
		const { container, ready } = mount({});
		await ready;
		expect(container.textContent).toContain(BROWSER_AUTOMATION_TEXT.off);
		expect(container.textContent).toContain(BROWSER_AUTOMATION_TEXT.howOn);
		expect(container.querySelectorAll("button")).toHaveLength(0);
	});

	it("shows On and turns it off", async () => {
		const { container, data, sent, ready } = mount({ [DG_ALWAYS_KEY]: true });
		await ready;
		expect(container.textContent).toContain(BROWSER_AUTOMATION_TEXT.on);
		(container.querySelector("button") as HTMLButtonElement).click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(data[DG_ALWAYS_KEY]).toBeUndefined();
		expect(sent.at(-2)).toMatchObject({ turnOff: true });
		expect(container.textContent).toContain(BROWSER_AUTOMATION_TEXT.off);
	});
});

describe("the popup of a shared login question", () => {
	const REQUEST = { browser: "dg", kind: "login", sessionId: "s1", siteKey: "https://ehr.example.org", browserSession: "default", site: "https://portal.example.org" };

	it("selects No by default and sends always only with Yes and the box ticked", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		expect(page.query<HTMLInputElement>('input[value="deny"]').checked).toBe(true);
		expect([...page.doc.querySelectorAll(".optcard b")].map((node) => node.textContent)).toEqual(["No", "Yes, use the login"]);
		page.query<HTMLInputElement>('input[value="allow"]').click();
		page.query<HTMLInputElement>("#prompt-always").click();
		await page.click(".act-ok");
		expect(page.sent.at(-1)).toMatchObject({ choice: "allow", always: true });
		await page.close();
	});

	it("sends no always after a No", async () => {
		const page = await openPrompt("site-allow", REQUEST);
		page.query<HTMLInputElement>("#prompt-always").click();
		await page.click(".act-deny");
		expect(page.sent.at(-1)).toMatchObject({ choice: "deny" });
		expect(page.sent.at(-1)).not.toHaveProperty("always");
		await page.close();
	});
});
