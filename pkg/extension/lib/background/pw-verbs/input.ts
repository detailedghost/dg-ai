import { type InputRequest, type InputResult, validate } from "@dg/common/pw-ext-verbs/input";
import type { BrowserTab } from "@/lib/background/agent-tabs";
import { FRAME_GONE, type FrameGate, type FrameRegistry, frameTarget, inFrame, namedBy } from "@/lib/background/frames";
import { guardedInject } from "@/lib/background/inject-guard";
import { openGuard, PHI_FLAGGED_DURING, PHI_HIDDEN, refNotFound } from "@/lib/background/phi-hidden";
import type { SessionControl } from "@/lib/background/session-control";
import { siteOf } from "@/lib/background/site-key";
import { guardedTab } from "@/lib/background/tab-guards";

export type InputPageAction =
	| { kind: "check" | "uncheck"; target: string }
	| { kind: "type"; text: string; submit?: true }
	| { kind: "keydown" | "keyup"; key: string };

type InputPageResult = { detail: string } | { error: string };

export type NameGate = (input: { sessionId: string; url: string; phiSites?: readonly string[] }) => Promise<boolean>;

export type InputDeps = {
	hidesNames: NameGate;
	control: Pick<SessionControl, "allowed">;
	agentTabs: {
		owns(agent: { sessionId: string; tabId: number }): Promise<boolean>;
		selected(agent: { sessionId: string }): Promise<{ tabId: number } | undefined>;
	};
	browserApi: {
		tabs: { get(tabId: number): Promise<BrowserTab> };
		scripting: {
			executeScript(injection: {
				target: { tabId: number; frameIds?: number[]; documentIds?: string[] };
				func: typeof pwExtInputAction;
				args: [InputPageAction, string | null, ...string[]];
			}): Promise<{ result?: unknown }[]>;
		};
	};
};

function pageAction(request: InputRequest): InputPageAction {
	switch (request.verb) {
		case "check":
		case "uncheck":
			return { kind: request.verb, target: request.target };
		case "type":
			return { kind: "type", text: request.text, ...(request.submit ? { submit: true as const } : {}) };
		case "keydown":
		case "keyup":
			return { kind: request.verb, key: request.key };
	}
}

function isPageResult(value: unknown): value is InputPageResult {
	if (typeof value !== "object" || value === null) return false;
	const { detail, error } = value as { detail?: unknown; error?: unknown };
	return typeof detail === "string" || typeof error === "string";
}

/** Handles check, uncheck, type, keydown and keyup on one tab of the caller's agent tab group. */
export function createInputHandler({ agentTabs, browserApi, frames, frameGate, hidesNames, control }: InputDeps & { frames?: FrameRegistry; frameGate?: FrameGate }) {
	return async function handleInput(raw: unknown, context: { sessionId: string; signal?: AbortSignal; phiSites?: readonly string[]; pageUrl?: string; hidden?: boolean }): Promise<InputResult> {
		let request: InputRequest;
		try {
			request = validate(raw);
		} catch {
			return { ok: false, error: "Unsupported pw --ext request." };
		}
		const { sessionId } = context;
		const found = await guardedTab({ agentTabs, tabs: browserApi.tabs, sessionId, requested: request.tabId }, context.pageUrl === undefined ? {} : { pageUrl: context.pageUrl });
		if (!found.ok) return { ok: false, error: found.error };
		const { tabId, tab } = found;
		const site = siteOf(tab.url);
		const action = pageAction(request);
		const ref = "target" in action ? action.target : undefined;
		const hides = () => hidesNames({ sessionId, url: tab.url, ...(context.phiSites ? { phiSites: context.phiSites } : {}) });
		const hide = context.hidden ?? (await hides().catch(() => true));
		const located = ref === undefined ? undefined : frameTarget(frames, tabId, ref, { write: true, hidden: hide });
		if (located && !located.ok) return { ok: false, error: located.error };
		const frameId = located?.frameId;
		const gated = frameId === undefined ? undefined : await frameGate?.({ sessionId, tabId, frameId, ...(context.phiSites ? { phiSites: context.phiSites } : {}) });
		if (frameId !== undefined && (!gated || (hide && gated === FRAME_GONE))) return { ok: false, error: refNotFound(ref, hide) };
		if (typeof gated === "string") return { ok: false, error: `${ref} is in a frame pw --ext may not use (${gated}). Nothing ran.` };
		const sent = located && "target" in action ? { ...action, target: located.target } : action;
		const frameHidden = async () => gated !== undefined && (await hidesNames({ sessionId, url: gated.address }).catch(() => true));
		let injected: Awaited<ReturnType<typeof guardedInject<{ result?: unknown }[]>>>;
		try {
			injected = await guardedInject(
				{ tabs: browserApi.tabs, agentTabs },
				{
					tabId,
					sessionId,
					url: tab.url,
					...(tab.groupId === undefined ? {} : { groupId: tab.groupId }),
					...(context.signal ? { signal: context.signal } : {}),
					...openGuard({
						hidden: hide,
						hides,
						frameHidden,
						allowed: () => control.allowed(sessionId, site.key),
						notAllowed: `pw --ext: ${site.name} is not on this session's allowed sites; nothing ran.`,
					}),
				},
				() =>
					browserApi.scripting.executeScript({
						target: inFrame(tabId, gated),
						func: pwExtInputAction,
						args: [sent, gated === undefined ? tab.url : gated.url || null, ...(hide ? [PHI_HIDDEN] : [])],
					}),
			);
		} catch (error) {
			if (frameId === undefined) throw error;
			return { ok: false, error: refNotFound(ref, hide) };
		}
		if (!injected.ok) return { ok: false, error: injected.error };
		if (await frameHidden()) return { ok: false, error: PHI_FLAGGED_DURING };
		const [frame] = injected.value;
		const result = frame?.result;
		if (!isPageResult(result)) return { ok: false, error: "The page returned an unexpected result." };
		return "error" in result
			? { ok: false, error: located?.ok && ref !== undefined ? namedBy(result.error, located.target, ref) : result.error }
			: { ok: true, data: { text: `### Result\n${result.detail}` } };
	};
}

/** Self-contained action that scripting.executeScript runs in the tab's isolated world. */
export function pwExtInputAction(action: InputPageAction, expectUrl?: string | null, hide?: string): InputPageResult {
	const doc = document;
	const win = doc.defaultView as unknown as typeof globalThis & Record<symbol, unknown>;
	const REFS = Symbol.for("dg.pwExt.refs");
	const SECRET_NAME = /pass|secret|token|otp|cvv|cvc|ssn|pin\b|api[-_]?key/i;
	const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "number"]);
	const MODIFIER_FLAGS: Record<string, string> = {
		Shift: "shiftKey",
		Control: "ctrlKey",
		Alt: "altKey",
		Meta: "metaKey",
	};
	const NAME_MAX = 80;

	const typeOf = (el: Element): string => (el.tagName === "INPUT" ? (el as HTMLInputElement).type.toLowerCase() : "");

	const role = (el: Element): string => {
		const type = typeOf(el);
		if (type === "checkbox" || type === "radio") return type;
		if (el.tagName === "BUTTON" || ["button", "submit", "reset", "image"].includes(type)) return "button";
		if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return "textbox";
		return el.tagName.toLowerCase();
	};

	const nameOf = (el: Element): string => {
		const direct = el.getAttribute("aria-label");
		const label = Array.from(doc.querySelectorAll("label")).find(
			(candidate) => candidate.contains(el) || (el.id !== "" && candidate.htmlFor === el.id),
		);
		const text = direct ?? label?.textContent ?? (el.tagName === "BUTTON" ? el.textContent : "") ?? "";
		return text.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
	};

	const describe = (el: Element): string => {
		if (hide !== undefined) return `${role(el)} (name ${hide})`;
		const name = nameOf(el);
		return name ? `${role(el)} "${name}"` : role(el);
	};

	const lost = (text: string): string => (hide === undefined ? text : `The target did not match exactly one element (details ${hide}).`);

	const candidates = (target: string): Element[] | string => {
		if (/^e\d+$/.test(target)) {
			const found = (win[REFS] as Map<string, Element> | undefined)?.get(target);
			if (!found || !found.isConnected) return lost(`Ref ${target} not found. Run dg pw --ext snapshot again.`);
			return [found];
		}
		try {
			return Array.from(doc.querySelectorAll(target));
		} catch {
			return `${target} is not a valid CSS selector or ref.`;
		}
	};

	const resolve = (target: string): Element | string => {
		const matches = candidates(target);
		if (typeof matches === "string") return matches;
		if (matches.length === 0) return lost(`No element matches ${target}.`);
		if (matches.length > 1)
			return lost(`${target} matches ${matches.length} elements; use a ref from snapshot or a narrower selector.`);
		return matches[0] as Element;
	};

	const pointerClick = (el: Element): void => {
		(el as HTMLElement).scrollIntoView?.({ block: "center", inline: "center" });
		const box = el.getBoundingClientRect();
		const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
		const g = win as unknown as typeof globalThis;
		const send = (type: string, init: Record<string, unknown> = {}): boolean => {
			const base = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, view: win as unknown as Window, button: 0, buttons: 0, detail: 0, ...init };
			const Ctor = type.startsWith("pointer") && g.PointerEvent ? g.PointerEvent : g.MouseEvent;
			return el.dispatchEvent(new Ctor(type, Ctor === g.MouseEvent ? base : { pointerType: "mouse", isPrimary: true, ...base }));
		};
		const quiet = { bubbles: false, cancelable: false };
		send("pointerover");
		send("pointerenter", quiet);
		send("mouseover");
		send("mouseenter", quiet);
		send("pointermove");
		send("mousemove");
		send("pointerdown", { buttons: 1, detail: 1 });
		const notPrevented = send("mousedown", { buttons: 1, detail: 1 });
		if (notPrevented) {
			const focusable = el.closest("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable='true']") as HTMLElement | null;
			focusable?.focus?.({ preventScroll: true });
		}
		send("pointerup", { detail: 1 });
		send("mouseup", { detail: 1 });
		send("click", { detail: 1 });
	};

	const setChecked = (target: string, wanted: boolean): InputPageResult => {
		const el = resolve(target);
		if (typeof el === "string") return { error: el };
		const type = typeOf(el);
		if (type !== "checkbox" && type !== "radio") return { error: `${describe(el)} is not a checkbox or radio button.` };
		const input = el as HTMLInputElement;
		if (input.disabled) return { error: `${describe(el)} is disabled.` };
		if (type === "radio" && !wanted) return { error: `${describe(el)} is a radio button; a radio button cannot be unchecked.` };
		if (hide !== undefined) {
			if (input.checked !== wanted) pointerClick(input);
			return { detail: `${wanted ? "checked" : "unchecked"} ${describe(el)}, if the page allowed it` };
		}
		if (input.checked === wanted) return { detail: `${describe(el)} was already ${wanted ? "checked" : "unchecked"}` };
		pointerClick(input);
		if (input.checked !== wanted) return { error: `${describe(el)} did not change state; the page blocked it.` };
		return { detail: `${wanted ? "checked" : "unchecked"} ${describe(el)}` };
	};

	const keyInit = (key: string, down: boolean) => {
		const flag = MODIFIER_FLAGS[key];
		return {
			key,
			code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === " " ? "Space" : key,
			bubbles: true,
			cancelable: true,
			composed: true,
			...(flag && down ? { [flag]: true } : {}),
		};
	};

	const secretField = (el: Element): boolean =>
		typeOf(el) === "password" ||
		SECRET_NAME.test(`${el.getAttribute("name") ?? ""} ${el.id} ${el.getAttribute("autocomplete") ?? ""}`);

	const setValue = (el: Element, value: string): void => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set?.call(el, value);
	};

	const insert = (field: HTMLInputElement | HTMLTextAreaElement, char: string): void => {
		const value = field.value;
		const start = field.selectionStart ?? value.length;
		const end = field.selectionEnd ?? value.length;
		setValue(field, value.slice(0, start) + char + value.slice(end));
		try {
			field.setSelectionRange(start + char.length, start + char.length);
		} catch {}
		field.dispatchEvent(new win.InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: char }));
	};

	const typeText = (text: string, submit: boolean): InputPageResult => {
		const active = doc.activeElement;
		const typable =
			active !== null &&
			(active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && (TEXT_INPUTS.has(typeOf(active)) || typeOf(active) === "password")));
		if (!typable) return { error: "No text field has focus. Click or fill one first." };
		const field = active as HTMLInputElement | HTMLTextAreaElement;
		if (secretField(field))
			return { error: "pw --ext type never types into a secret field. Use fill with --value-env or --value-stdin." };
		const label = hide === undefined ? describe(field) : "the focused element";
		if (field.disabled || field.readOnly) return { error: `${label} is read-only or disabled.` };
		const chars = Array.from(text);
		let typed = 0;
		for (const char of chars) {
			const send = (kind: string): boolean => field.dispatchEvent(new win.KeyboardEvent(kind, keyInit(char, true)));
			if (!send("keydown") || !field.isConnected) break;
			insert(field, char);
			send("keyup");
			typed++;
		}
		if (typed < chars.length)
			return { error: `Typed only ${typed} of ${chars.length} characters into ${label}; the page blocked the rest.` };
		const form = (field as HTMLInputElement).form;
		if (submit) form?.requestSubmit();
		const suffix = submit && form && hide === undefined ? "; submitted the form" : "";
		return { detail: `typed ${typed} character${typed === 1 ? "" : "s"} into ${label}${suffix}` };
	};

	const pressKey = (key: string, down: boolean): InputPageResult => {
		const active = doc.activeElement;
		const target = active && active !== doc.body ? active : (doc.body ?? doc.documentElement);
		const label = target === doc.body || target === doc.documentElement ? "the page" : hide === undefined ? describe(target) : "the focused element";
		const name = key === "Space" ? " " : key;
		target.dispatchEvent(new win.KeyboardEvent(down ? "keydown" : "keyup", keyInit(name, down)));
		return { detail: down ? `pressed ${key} down on ${label}` : `released ${key} on ${label}` };
	};

	if (typeof expectUrl === "string" && (doc.location?.href ?? doc.URL) !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	switch (action.kind) {
		case "check":
			return setChecked(action.target, true);
		case "uncheck":
			return setChecked(action.target, false);
		case "type":
			return typeText(action.text, action.submit === true);
		case "keydown":
			return pressKey(action.key, true);
		case "keyup":
			return pressKey(action.key, false);
	}
}
