import { readFileSync } from "node:fs";
import { Window } from "happy-dom";

type Sent = { type: string; id: string; [key: string]: unknown };
type Entry = "approve" | "site-allow";

const restore: Array<() => void> = [];
let opened = 0;

function setGlobal(name: string, value: unknown): void {
	const original = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	restore.push(() => {
		if (original) Object.defineProperty(globalThis, name, original);
		else Reflect.deleteProperty(globalThis, name);
	});
}

export function restorePromptGlobals(): void {
	for (const undo of restore.splice(0).reverse()) undo();
}

export async function openPrompt(entry: Entry, request: unknown) {
	const id = `id${++opened}`;
	const window = new Window({ url: `chrome-extension://dg/${entry}.html?id=${id}` });
	const html = readFileSync(new URL(`../../entrypoints/${entry}/index.html`, import.meta.url), "utf8");
	window.document.body.innerHTML = html.slice(html.indexOf("<main"), html.indexOf("<script"));
	const sent: Sent[] = [];
	let closed = 0;
	const getType = entry === "approve" ? "dg-approval:get" : "dg-site-allow:get";
	setGlobal("document", window.document);
	setGlobal("location", window.location);
	setGlobal("window", Object.assign(window, { close: () => void closed++ }));
	setGlobal("browser", {
		runtime: {
			sendMessage: async (message: Sent) => {
				sent.push(message);
				return message.type === getType ? request : true;
			},
		},
	});
	const fresh: string = `@/entrypoints/${entry}/main?${id}`;
	await import(fresh);
	await settle();
	const doc = window.document;
	const query = <T extends Element>(selector: string) => doc.querySelector(selector) as unknown as T;
	const fire = (node: Element, type: string) => node.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
	return {
		id,
		window,
		doc,
		sent,
		closed: () => closed,
		query,
		card(choice: string) {
			const radio = query<HTMLInputElement>(`input[value="${choice}"]`);
			radio.checked = true;
			fire(radio, "change");
		},
		choose(selector: string, value: string) {
			const select = query<HTMLSelectElement>(selector);
			select.value = value;
			fire(select, "change");
		},
		async click(selector: string) {
			query<HTMLButtonElement>(selector).click();
			await settle();
		},
		type(selector: string, text: string) {
			const field = query<HTMLTextAreaElement>(selector);
			field.value = text;
			fire(field, "input");
		},
		async clickText(text: string) {
			const found = [...doc.querySelectorAll("button")].find((node) => node.textContent === text);
			(found as unknown as HTMLButtonElement).click();
			await settle();
		},
		async close() {
			await window.happyDOM.close();
		},
	};
}

export async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}
