import { browser } from "wxt/browser";
import { button, element } from "@/lib/features/dom";
import { DG_BROWSER_MSG } from "@/lib/dg-browser-messages";

export const BROWSER_AUTOMATION_TEXT = {
	heading: "Browser automation",
	on: "Always allow shared logins in the browser that dg opens: On",
	off: "Always allow shared logins in the browser that dg opens: Off",
	turnOff: "Turn off",
	howOn: "You can turn this on only in the question that this extension shows when an agent needs a shared login.",
} as const;

type Send = (message: Record<string, unknown>) => Promise<unknown>;

/** Shows the setting and turns it off. Nothing here turns it on: only the question popup does. */
export function mountBrowserAutomationSection(
	container: HTMLElement,
	{ send = (message) => browser.runtime.sendMessage(message) }: { send?: Send } = {},
): { ready: Promise<void> } {
	const doc = container.ownerDocument;
	const root = element(doc, "section", "panel");
	root.setAttribute("data-verify-root", "browser-automation");
	const body = element(doc, "div");
	root.append(element(doc, "h2", "sec-h", BROWSER_AUTOMATION_TEXT.heading), body);
	container.append(root);

	const ask = async (extra: Record<string, unknown>): Promise<boolean> => ((await send({ type: DG_BROWSER_MSG.always, ...extra }).catch(() => undefined)) as { on?: unknown } | undefined)?.on === true;

	async function render(): Promise<void> {
		const on = await ask({});
		body.replaceChildren(element(doc, "p", "note", on ? BROWSER_AUTOMATION_TEXT.on : BROWSER_AUTOMATION_TEXT.off));
		if (on) {
			const row = element(doc, "div", "row");
			row.append(
				button(doc, "btn", BROWSER_AUTOMATION_TEXT.turnOff, () => {
					void ask({ turnOff: true }).then(render);
				}),
			);
			body.append(row);
		} else body.append(element(doc, "p", "note", BROWSER_AUTOMATION_TEXT.howOn));
	}

	return { ready: render() };
}
