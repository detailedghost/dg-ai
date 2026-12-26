import { browser } from "wxt/browser";
import { DG_ALWAYS_KEY } from "@/lib/background/site-allow-prompt";
import { button, element } from "@/lib/features/dom";

export const BROWSER_AUTOMATION_TEXT = {
	heading: "Browser automation",
	on: "Always allow shared logins in the browser that dg opens: On",
	off: "Always allow shared logins in the browser that dg opens: Off",
	turnOff: "Turn off",
	howOn: "You can turn this on only in the question that this extension shows when an agent needs a shared login.",
} as const;

type Store = { get(key: string): Promise<Record<string, unknown>>; remove(key: string): Promise<void> };

/** Shows the setting and turns it off. Nothing here turns it on: only the question popup does. */
export function mountBrowserAutomationSection(
	container: HTMLElement,
	{ store = browser.storage.local as unknown as Store }: { store?: Store } = {},
): { ready: Promise<void> } {
	const doc = container.ownerDocument;
	const root = element(doc, "section", "panel");
	root.setAttribute("data-verify-root", "browser-automation");
	const body = element(doc, "div");
	root.append(element(doc, "h2", "sec-h", BROWSER_AUTOMATION_TEXT.heading), body);
	container.append(root);

	async function render(): Promise<void> {
		const held = await store.get(DG_ALWAYS_KEY).catch((): Record<string, unknown> => ({}));
		const on = held[DG_ALWAYS_KEY] === true;
		body.replaceChildren(element(doc, "p", "note", on ? BROWSER_AUTOMATION_TEXT.on : BROWSER_AUTOMATION_TEXT.off));
		if (on) {
			const row = element(doc, "div", "row");
			row.append(
				button(doc, "btn", BROWSER_AUTOMATION_TEXT.turnOff, () => {
					void store.remove(DG_ALWAYS_KEY).then(render);
				}),
			);
			body.append(row);
		} else body.append(element(doc, "p", "note", BROWSER_AUTOMATION_TEXT.howOn));
	}

	return { ready: render() };
}
