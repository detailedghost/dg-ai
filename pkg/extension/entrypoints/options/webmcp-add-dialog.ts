import { describeError, parseWebMcpMetadata, type WebMcpScriptRecord } from "@dg/common";
import { WEBMCP_MESSAGES, type WebMcpReply } from "@/lib/background/webmcp-scripts";
import type { FetchedWebMcpLink } from "@/lib/background/webmcp-link";
import { button, element } from "@/lib/features/dom";
import { CLASS_HELP, declaredTools } from "@/lib/features/webmcp-tools";

type Request = (message: { type: string; [key: string]: unknown }) => Promise<unknown>;
type Tab = "link" | "paste" | "file";
type ChosenFile = { name: string; text(): Promise<string> };

export const LINK_STEPS = ["Enter link", "Fetch once", "Review", "Approve"] as const;
const TABS: readonly { key: Tab; label: string }[] = [
	{ key: "link", label: "Link" },
	{ key: "paste", label: "Paste" },
	{ key: "file", label: "File" },
];
const SITES_LABEL = "Sites (one match pattern per line, up to 10)";

export const sizeLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
const lines = (text: string): string[] =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

export type AddDialog = { element: HTMLDialogElement; open(): void };

/** The add-a-script dialog: Link, Paste and File tabs that all end in the same stored, unapproved record. */
export function createAddDialog(
	doc: Document,
	{ request, onStored }: { request: Request; onStored: (message: string) => void },
): AddDialog {
	const dialog = element(doc, "dialog", "pw-dialog");
	dialog.setAttribute("aria-label", "Add a script");
	let tab: Tab = "link";
	let attempt = 0;
	let link: { step: "enter" | "fetching" | "review"; fetched?: FetchedWebMcpLink; url: string } = { step: "enter", url: "" };

	async function call<T>(message: { type: string; [key: string]: unknown }): Promise<T> {
		const reply = (await request(message)) as WebMcpReply | undefined;
		if (!reply) throw new Error("The extension background did not answer");
		if (!reply.ok) throw new Error(reply.error);
		return reply.value as T;
	}

	function field(label: string, control: HTMLElement): HTMLElement {
		const wrapper = element(doc, "label", "lbl", label);
		wrapper.appendChild(control);
		return wrapper;
	}

	function problem(): HTMLElement {
		const node = element(doc, "div", "status err");
		node.setAttribute("role", "alert");
		return node;
	}

	function finish(message: string): void {
		dialog.close();
		attempt++;
		link = { step: "enter", url: "" };
		onStored(message);
	}

	async function store(
		draft: { name: string; matches: string[]; code: string; source: Tab; origin?: string },
		failure: HTMLElement,
		done: string,
		afterAdd?: (record: WebMcpScriptRecord) => Promise<void>,
	): Promise<void> {
		let record: WebMcpScriptRecord;
		try {
			record = await call<WebMcpScriptRecord>({ type: WEBMCP_MESSAGES.add, ...draft });
		} catch (error) {
			failure.textContent = describeError(error);
			return;
		}
		try {
			await afterAdd?.(record);
			finish(done);
		} catch (error) {
			finish(`Added, but not approved: ${describeError(error)}`);
		}
	}

	function prefill(code: string, name: HTMLInputElement | undefined, sites: HTMLTextAreaElement): void {
		const header = parseWebMcpMetadata(code);
		if (name && name.value.trim() === "" && header.name !== undefined) name.value = header.name;
		if (sites.value.trim() === "" && header.matches.length > 0) sites.value = header.matches.join("\n");
	}

	function pasteForm(): HTMLElement {
		const name = element(doc, "input", "field");
		name.type = "text";
		name.setAttribute("data-webmcp-name", "");
		const sites = element(doc, "textarea", "field");
		sites.rows = 2;
		sites.placeholder = "https://acme.example.com/*";
		sites.setAttribute("data-webmcp-sites", "");
		const code = element(doc, "textarea", "field");
		code.rows = 6;
		code.setAttribute("data-webmcp-code", "");
		code.addEventListener("input", () => prefill(code.value, name, sites));
		const failure = problem();
		const form = element(doc, "form", "pw-form");
		form.append(
			field("Name", name),
			field(SITES_LABEL, sites),
			field("Code", code),
			button(doc, "btn", "Add script", () => {
				void store(
					{ name: name.value.trim(), matches: lines(sites.value), code: code.value, source: "paste" },
					failure,
					"Added. Approve it to run it.",
				);
			}),
			failure,
		);
		form.addEventListener("submit", (event) => event.preventDefault());
		return form;
	}

	function fileForm(): HTMLElement {
		const file = element(doc, "input", "field");
		file.type = "file";
		file.accept = ".js,.mjs,.txt";
		const sites = element(doc, "textarea", "field");
		sites.rows = 2;
		sites.placeholder = "https://acme.example.com/*";
		sites.setAttribute("data-webmcp-sites", "");
		let text: Promise<string> | undefined;
		let headerName: string | undefined;
		let filled = "";
		file.addEventListener("change", () => {
			const chosen = (file.files as unknown as ChosenFile[] | null)?.[0];
			const reading = chosen?.text();
			text = reading;
			void reading?.then((code) => {
				if (text !== reading) return;
				const header = parseWebMcpMetadata(code);
				headerName = header.name;
				const next = header.matches.join("\n");
				if (sites.value.trim() === "" || sites.value === filled) {
					sites.value = next;
					filled = next;
				}
			});
		});
		const failure = problem();
		const form = element(doc, "form", "pw-form");
		form.append(
			field("Script file", file),
			field(SITES_LABEL, sites),
			button(doc, "btn", "Add script", () => {
				const chosen = (file.files as unknown as ChosenFile[] | null)?.[0];
				if (!chosen) {
					failure.textContent = "Choose a file first.";
					return;
				}
				void (text ?? chosen.text()).then((code) =>
					store(
						{ name: headerName ?? chosen.name.replace(/\.[a-z]+$/i, ""), matches: lines(sites.value), code, source: "file" },
						failure,
						"Added. Approve it to run it.",
					),
				);
			}),
			failure,
		);
		form.addEventListener("submit", (event) => event.preventDefault());
		return form;
	}

	function steps(): HTMLElement {
		const reached = link.step === "enter" ? 0 : link.step === "fetching" ? 1 : 2;
		const list = element(doc, "ol", "pw-steps");
		list.setAttribute("aria-label", "Add from link");
		LINK_STEPS.forEach((label, index) => {
			const item = element(doc, "li", index < reached ? "done" : "", label);
			if (index === reached) item.setAttribute("aria-current", "step");
			list.appendChild(item);
		});
		return list;
	}

	function enterStep(failure = ""): HTMLElement {
		const url = element(doc, "input", "field");
		url.type = "url";
		url.value = link.url;
		url.placeholder = "https://github.com/you/scripts/blob/main/notion-clip.js";
		url.setAttribute("aria-label", "Script link");
		const error = problem();
		error.textContent = failure;
		const form = element(doc, "form", "pw-linkrow");
		const fetchNow = button(doc, "btn", "Fetch", () => void fetchLink(url.value));
		form.append(url, fetchNow);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			void fetchLink(url.value);
		});
		const wrapper = element(doc, "div");
		wrapper.append(
			form,
			element(
				doc,
				"p",
				"note",
				"A GitHub or CDN link, such as jsDelivr, unpkg or cdnjs. The extension fetches it once, shows what it found, and stores it only after you approve. It never updates by itself.",
			),
			error,
		);
		return wrapper;
	}

	async function fetchLink(raw: string): Promise<void> {
		const mine = ++attempt;
		link = { step: "fetching", url: raw.trim() };
		paint();
		try {
			const fetched = await call<FetchedWebMcpLink>({ type: WEBMCP_MESSAGES.fetchLink, url: link.url });
			if (mine !== attempt) return;
			link = { step: "review", url: link.url, fetched };
			if (tab === "link") paint();
		} catch (failure) {
			if (mine !== attempt) return;
			link = { step: "enter", url: raw.trim() };
			if (tab === "link") paint(describeError(failure));
		}
	}

	function reviewStep(fetched: FetchedWebMcpLink): HTMLElement {
		const name = element(doc, "input", "field");
		name.type = "text";
		name.value = fetched.name;
		name.setAttribute("data-testid", "link-name");
		const sites = element(doc, "textarea", "field");
		sites.rows = Math.max(2, Math.min(4, fetched.matches.length));
		sites.value = fetched.matches.join("\n");
		sites.setAttribute("aria-label", "Sites");
		const failure = problem();
		const detail = element(doc, "dl");
		const row = (term: string, value: Node | string, className = ""): void => {
			const cell = element(doc, "dd", className);
			cell.append(value);
			detail.append(element(doc, "dt", "", term), cell);
		};
		const tools = element(doc, "span");
		const showTools = (): void => {
			const declared = declaredTools(lines(sites.value), fetched.code);
			tools.replaceChildren();
			if (declared.length === 0) tools.textContent = "No dg_ tool names found in the code.";
			for (const view of declared) {
				const line = element(doc, "div");
				line.append(element(doc, "code", "", view.name), doc.createTextNode(" "), classBadge(doc, view.cls));
				tools.appendChild(line);
			}
		};
		showTools();
		sites.addEventListener("input", showTools);
		row("Fetched from", fetched.fetchedFrom, "mono");
		row("Size", sizeLabel(fetched.bytes));
		row("sha256", fetched.sha256, "mono");
		row("Tools", tools);
		const review = element(doc, "div", "pw-review");
		review.setAttribute("data-testid", "link-review");
		const code = element(doc, "pre", "field mb-2 overflow-auto", fetched.code);
		code.setAttribute("data-testid", "link-code");
		code.tabIndex = 0;
		code.setAttribute("aria-label", "Fetched code");
		review.append(field("Name", name), detail, field("Runs on (editable)", sites), element(doc, "h4", "lbl", "Review the code before you approve"), code);
		if (fetched.movedToHost !== undefined) {
			const moved = element(doc, "p", "status err", `The link moved to another host: ${fetched.movedToHost}. Check that you trust it before you approve.`);
			moved.setAttribute("data-testid", "link-moved");
			review.prepend(moved);
		}
		const approve = button(doc, "btn", "Approve and store", () => {
			void store(
				{ name: name.value.trim(), matches: lines(sites.value), code: fetched.code, source: "link", origin: fetched.fetchedFrom },
				failure,
				"Added from link and approved.",
				(record) => call({ type: WEBMCP_MESSAGES.approve, id: record.id, sha256: record.sha256 }),
			);
		});
		approve.setAttribute("data-testid", "link-approve");
		const cancel = button(doc, "btn", "Cancel", () => {
			attempt++;
			link = { step: "enter", url: link.url };
			paint();
		});
		const actions = element(doc, "div", "pw-actions");
		actions.append(approve, cancel);
		const wrapper = element(doc, "div");
		wrapper.append(
			review,
			actions,
			failure,
			element(doc, "p", "note", "Stored as a copy, like a pasted script. To pick up changes, add the link again."),
		);
		return wrapper;
	}

	function linkFlow(failure?: string): HTMLElement {
		const host = element(doc, "div");
		host.setAttribute("data-testid", "link-flow");
		host.appendChild(steps());
		if (link.step === "fetching") {
			const busy = element(doc, "p", "pw-busy", `Fetching ${link.url} ...`);
			busy.setAttribute("role", "status");
			host.appendChild(busy);
		} else if (link.step === "review" && link.fetched) host.appendChild(reviewStep(link.fetched));
		else host.appendChild(enterStep(failure));
		return host;
	}

	function paint(failure?: string): void {
		const bar = element(doc, "div", "pw-seg");
		bar.setAttribute("role", "tablist");
		bar.setAttribute("aria-label", "Add a script from");
		for (const entry of TABS) {
			const item = button(doc, "pw-seg-b", entry.label, () => {
				tab = entry.key;
				paint();
			});
			item.setAttribute("role", "tab");
			item.setAttribute("aria-selected", String(entry.key === tab));
			item.setAttribute("data-testid", `add-${entry.key}`);
			bar.appendChild(item);
		}
		const panel = tab === "paste" ? pasteForm() : tab === "file" ? fileForm() : linkFlow(failure);
		panel.setAttribute("role", "tabpanel");
		const note = element(doc, "p", "note", "A script runs with your session on the matched sites, so add only code you trust. Third-party scripts must name their tools dg_<site>_<verb>.");
		dialog.replaceChildren(
			element(doc, "h3", "sec-h", "Add a script"),
			bar,
			panel,
			note,
			button(doc, "btn btn-sm", "Close", () => dialog.close()),
		);
	}

	paint();
	return {
		element: dialog,
		open() {
			attempt++;
			link = { step: "enter", url: "" };
			paint();
			dialog.showModal();
		},
	};
}

export function classBadge(doc: Document, cls: keyof typeof CLASS_HELP): HTMLElement {
	const badge = element(doc, "span", `pw-class pw-class-${cls}`, cls);
	badge.title = CLASS_HELP[cls];
	return badge;
}
