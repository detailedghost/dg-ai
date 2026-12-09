import { parseKeyChord } from "@dg/common";

/** The three chrome.debugger calls trusted input uses, and nothing else. */
export type DebuggerApi = {
	attach(target: { tabId: number }, version: string): Promise<void>;
	sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>): Promise<unknown>;
	detach(target: { tabId: number }): Promise<void>;
};

export type Point = { x: number; y: number };
export type Step = { method: "Input.dispatchMouseEvent" | "Input.dispatchKeyEvent" | "Input.insertText"; params: Record<string, unknown> };

export type ProbeResult = ({ x: number; y: number; w: number; h: number; vw: number; vh: number; label: string } | { error: string });
export type IframeRect = { left: number; top: number; vw: number; vh: number };

/** Self-contained; runs in the page. Scrolls the target to the middle, then reports its center in that frame's viewport. */
export function pwExtTrustedProbe(target: string, expectUrl: string | null): ProbeResult {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	const win = window as unknown as Window & Record<symbol, unknown>;
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	let found: Element | undefined;
	if (/^e\d+$/.test(target)) {
		found = (win[Symbol.for("dg.pwExt.refs")] as Map<string, Element> | undefined)?.get(target);
		if (!found || !found.isConnected) return { error: `Ref ${target} not found. Run dg pw --ext snapshot again.` };
	} else {
		let matches: Element[];
		try {
			matches = deep(document).filter((el) => el.matches(target));
		} catch {
			return { error: `${target} is not a valid CSS selector or ref.` };
		}
		if (matches.length === 0) return { error: `No element matches ${target}.` };
		if (matches.length > 1) return { error: `${target} matches ${matches.length} elements; use a ref from snapshot or a narrower selector.` };
		found = matches[0];
	}
	const el = found as Element;
	if ((el as HTMLButtonElement).disabled) return { error: `<${el.tagName.toLowerCase()}> is disabled.` };
	(el as HTMLElement).scrollIntoView?.({ block: "center", inline: "center" });
	const box = el.getBoundingClientRect();
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const x = box.left + box.width / 2;
	const y = box.top + box.height / 2;
	if (box.width <= 0 || box.height <= 0 || x < 0 || y < 0 || x >= vw || y >= vh)
		return { error: `<${el.tagName.toLowerCase()}> is not visible in the viewport after scrolling; nothing was sent.` };
	return { x, y, w: box.width, h: box.height, vw, vh, label: `<${el.tagName.toLowerCase()}>` };
}

/**
 * Self-contained; runs in a parent frame. Where the content of its Nth iframe starts in that frame's viewport, border and padding included.
 * Refuses an iframe that is scaled, rotated or zoomed, itself or through an ancestor, because the lift assumes plain offsets.
 */
export function pwExtIframeRect(index: number, expectUrl: string | null): IframeRect | { error: string } | null {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return null;
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	const frame = deep(document).filter((el) => el.matches("iframe,frame"))[index] as HTMLElement | undefined;
	if (!frame) return null;
	const plain = (value: string): boolean => {
		if (value === "" || value === "none" || /^(translate(?:3d|X|Y|Z)?\([^)]*\)\s*)+$/.test(value)) return true;
		const numbers = /^matrix3d?\(([^)]*)\)$/.exec(value)?.[1]?.split(",").map(Number);
		if (!numbers) return false;
		const [a, b, c, d] = value.startsWith("matrix3d") ? [numbers[0], numbers[1], numbers[4], numbers[5]] : numbers;
		return a === 1 && b === 0 && c === 0 && d === 1;
	};
	const zoomed = (value: string | undefined): boolean => {
		if (!value || value === "normal") return false;
		const number = parseFloat(value);
		return Number.isNaN(number) || number !== (value.endsWith("%") ? 100 : 1);
	};
	for (let node: Element | null = frame; node; ) {
		const style = window.getComputedStyle(node);
		const own = (node as HTMLElement).style;
		if (zoomed(style.zoom) || zoomed(own?.zoom))
			return { error: "The iframe or one of its ancestors has a CSS zoom, so pw --ext will not aim real input at it." };
		const transform = style.transform || own?.transform || "";
		const single = [style.scale, style.rotate, own?.scale, own?.rotate].some((value) => value && value !== "none" && value !== "1" && value !== "0deg");
		if (!plain(transform) || single || /scale|rotate|skew|matrix|perspective/.test(own?.transform ?? ""))
			return { error: "The iframe or one of its ancestors has a CSS scale, rotation or skew transform, so pw --ext will not aim real input at it." };
		node = node.parentElement ?? ((node.getRootNode() as ShadowRoot).host ?? null);
	}
	const box = frame.getBoundingClientRect();
	const padding = window.getComputedStyle(frame);
	return {
		left: box.left + frame.clientLeft + (parseFloat(padding.paddingLeft) || 0),
		top: box.top + frame.clientTop + (parseFloat(padding.paddingTop) || 0),
		vw: window.innerWidth,
		vh: window.innerHeight,
	};
}

/** Self-contained; runs in the target's frame. Whether the element under the point is the target or inside it. */
export function pwExtHitTest(target: string, x: number, y: number, expectUrl: string | null): { ok: true } | { error: string } {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	const win = window as unknown as Window & Record<symbol, unknown>;
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	let el: Element | undefined;
	if (/^e\d+$/.test(target)) el = (win[Symbol.for("dg.pwExt.refs")] as Map<string, Element> | undefined)?.get(target);
	else {
		try {
			const found = deep(document).filter((node) => node.matches(target));
			if (found.length > 1) return { error: `${target} matches ${found.length} elements; nothing was sent.` };
			el = found[0];
		} catch {
			el = undefined;
		}
	}
	if (!el || !el.isConnected) return { error: `${target} is gone; nothing was sent.` };
	let hit: Element | null = document.elementFromPoint(x, y);
	for (let depth = 0; hit && depth < 16; depth++) {
		const root = shadowOf(hit);
		const inner = root?.elementFromPoint(x, y);
		if (!inner || inner === hit) break;
		hit = inner;
	}
	if (hit && unreadable(hit)) return { error: "The element at the point hides its content, so pw --ext cannot tell what gets the input; nothing was sent." };
	if (hit?.matches("iframe,frame,object,embed"))
		return { error: "The point is over an embedded document, which would get the input; pw --ext will not aim at it. Use a ref inside it; nothing was sent." };
	for (let node: Node | null = hit; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null)
		if (node === el) return { ok: true };
	return { error: "something covers the target; nothing was sent." };
}

/** Self-contained; runs in a parent frame. Whether the element at the point is its Nth iframe. */
export function pwExtHitTestIframe(index: number, x: number, y: number, expectUrl: string | null): { ok: true } | { error: string } {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	const frame = deep(document).filter((el) => el.matches("iframe,frame"))[index];
	if (!frame) return { error: "The iframe is gone; nothing was sent." };
	let hit: Element | null = document.elementFromPoint(x, y);
	for (let depth = 0; hit && depth < 16; depth++) {
		const root = shadowOf(hit);
		const inner = root?.elementFromPoint(x, y);
		if (!inner || inner === hit) break;
		hit = inner;
	}
	if (hit && unreadable(hit)) return { error: "The element at the point hides its content, so pw --ext cannot tell what gets the input; nothing was sent." };
	for (let node: Node | null = hit; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null)
		if (node === frame) return { ok: true };
	return { error: "something covers the target; nothing was sent." };
}

/**
 * Self-contained; runs in the top frame. Reads only the tag, id, role and label of the element at a point, through
 * open shadow roots, and whether that element is an iframe, frame, object or embed.
 */
export function pwExtPointInfo(
	x: number,
	y: number,
	expectUrl: string | null,
): { vw: number; vh: number; desc: string; overFrame: boolean } | { error: string } {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	const unreadable = (el: Element): boolean => !dom?.openOrClosedShadowRoot && el.tagName.includes("-") && !el.shadowRoot;
	let hit: Element | null = document.elementFromPoint(x, y);
	for (let depth = 0; hit && depth < 16; depth++) {
		const root = shadowOf(hit);
		const inner = root?.elementFromPoint(x, y);
		if (!inner || inner === hit) break;
		hit = inner;
	}
	if (hit && unreadable(hit)) return { error: "The element at the point hides its content, so pw --ext cannot tell what gets the input; nothing was sent." };
	const base = { vw: window.innerWidth, vh: window.innerHeight };
	if (!hit) return { ...base, desc: "nothing", overFrame: false };
	const tag = hit.tagName.toLowerCase();
	const role = hit.getAttribute("role");
	const label = (hit.getAttribute("aria-label") ?? hit.getAttribute("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
	const desc = `${tag}${hit.id ? `#${hit.id}` : ""}${role ? `[role=${role}]` : ""}${label ? ` "${label}"` : ""}`;
	return { ...base, desc, overFrame: hit.matches("iframe,frame,object,embed") };
}

/**
 * Self-contained; runs in a frame. Whether this frame holds the focus itself (`inner` null), or the Nth iframe element of
 * this frame does. Refuses when focus sits in an object or embed, whose document cannot be told apart.
 */
export function pwExtFocusedFrame(expectUrl: string | null): { inner: number | null } | { error: string } {
	if (typeof expectUrl === "string" && location.href !== expectUrl) return { error: "The page changed; nothing was done. Retry." };
	const dom = (globalThis as unknown as { chrome?: { dom?: { openOrClosedShadowRoot?(el: Element): ShadowRoot | null } } }).chrome?.dom;
	const shadowOf = (el: Element): ShadowRoot | null => (el.namespaceURI === "http://www.w3.org/1999/xhtml" ? dom?.openOrClosedShadowRoot?.(el) : null) ?? el.shadowRoot;
	let active: Element | null = document.activeElement;
	for (let depth = 0; active && depth < 16; depth++) {
		const inner = shadowOf(active)?.activeElement;
		if (!inner) break;
		active = inner;
	}
	if (!active) return { inner: null };
	if (!dom?.openOrClosedShadowRoot && active.tagName.includes("-") && !active.shadowRoot)
		return { error: "The focused element hides its content, so pw --ext cannot tell which page gets the keys; nothing was sent." };
	if (active.matches("object,embed")) return { error: "The focus is in an object or embed element, so pw --ext cannot tell which page gets the keys; nothing was sent." };
	if (!active.matches("iframe,frame")) return { inner: null };
	const deep = (root: ParentNode): Element[] =>
		Array.from(root.querySelectorAll("*")).flatMap((el) => {
			const inner = shadowOf(el);
			return inner ? [el, ...deep(inner)] : [el];
		});
	const index = deep(document).filter((el) => el.matches("iframe,frame")).indexOf(active);
	return index < 0 ? { error: "The focused iframe could not be found; nothing was sent." } : { inner: index };
}

export const topPoint = (point: Point, offsets: readonly { left: number; top: number }[]): Point => ({
	x: point.x + offsets.reduce((sum, offset) => sum + offset.left, 0),
	y: point.y + offsets.reduce((sum, offset) => sum + offset.top, 0),
});

export const withinViewport = (point: Point, view: { vw: number; vh: number }): boolean =>
	point.x >= 0 && point.y >= 0 && point.x < view.vw && point.y < view.vh;

const mouse = (params: Record<string, unknown>): Step => ({ method: "Input.dispatchMouseEvent", params: { pointerType: "mouse", ...params } });

export function mouseSequence(kind: "click" | "dblclick" | "hover", at: Point): Step[] {
	const base = { x: at.x, y: at.y };
	const moved = mouse({ type: "mouseMoved", ...base, button: "none", buttons: 0 });
	const press = (clickCount: number) => mouse({ type: "mousePressed", ...base, button: "left", buttons: 1, clickCount });
	const release = (clickCount: number) => mouse({ type: "mouseReleased", ...base, button: "left", buttons: 0, clickCount });
	if (kind === "hover") return [moved];
	if (kind === "click") return [moved, press(1), release(1)];
	return [moved, press(1), release(1), press(2), release(2)];
}

export function wheelSequence(at: Point, dx: number, dy: number): Step[] {
	return [
		mouse({ type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0 }),
		mouse({ type: "mouseWheel", x: at.x, y: at.y, button: "none", buttons: 0, deltaX: dx, deltaY: dy }),
	];
}

const MODIFIER_BITS = { Alt: 1, Control: 2, ControlOrMeta: 2, Meta: 4, Shift: 8 } as const;
const MODIFIER_CODES: Record<string, { code: string; vk: number }> = {
	Alt: { code: "AltLeft", vk: 18 },
	Control: { code: "ControlLeft", vk: 17 },
	ControlOrMeta: { code: "ControlLeft", vk: 17 },
	Meta: { code: "MetaLeft", vk: 91 },
	Shift: { code: "ShiftLeft", vk: 16 },
};
const NAMED_KEYS: Record<string, number> = {
	Enter: 13,
	Tab: 9,
	Escape: 27,
	Backspace: 8,
	Delete: 46,
	ArrowLeft: 37,
	ArrowUp: 38,
	ArrowRight: 39,
	ArrowDown: 40,
	Home: 36,
	End: 35,
	PageUp: 33,
	PageDown: 34,
	Space: 32,
};

function keyInfo(key: string): { key: string; code: string; vk: number; text?: string } {
	if (key in NAMED_KEYS) {
		const vk = NAMED_KEYS[key] as number;
		return key === "Space" ? { key: " ", code: "Space", vk, text: " " } : { key, code: key, vk, ...(key === "Enter" ? { text: "\r" } : {}) };
	}
	if (/^[a-z]$/i.test(key)) return { key, code: `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), text: key };
	if (/^\d$/.test(key)) return { key, code: `Digit${key}`, vk: key.charCodeAt(0), text: key };
	if ([...key].length === 1) return { key, code: "", vk: 0, text: key };
	throw new Error(`pw --ext does not know the key ${key} for trusted input.`);
}

export function keySequence(chord: string, mac = false): Step[] {
	const asked = parseKeyChord(chord);
	if (!asked) throw new Error(`${chord} is not a key chord.`);
	const parsed = { ...asked, modifiers: asked.modifiers.map((modifier) => (modifier === "ControlOrMeta" ? (mac ? "Meta" : "Control") : modifier)) };
	const info = keyInfo(parsed.key);
	let bits = 0;
	const steps: Step[] = [];
	const event = (params: Record<string, unknown>): Step => ({ method: "Input.dispatchKeyEvent", params });
	for (const modifier of parsed.modifiers) {
		bits |= MODIFIER_BITS[modifier];
		const { code, vk } = MODIFIER_CODES[modifier] as { code: string; vk: number };
		steps.push(event({ type: "keyDown", key: modifier, code, windowsVirtualKeyCode: vk, modifiers: bits }));
	}
	const typed = parsed.modifiers.every((modifier) => modifier === "Shift");
	steps.push(
		event({ type: "keyDown", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, modifiers: bits, ...(typed && info.text !== undefined ? { text: info.text } : {}) }),
		event({ type: "keyUp", key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, modifiers: bits }),
	);
	for (const modifier of [...parsed.modifiers].reverse()) {
		const { code, vk } = MODIFIER_CODES[modifier] as { code: string; vk: number };
		steps.push(event({ type: "keyUp", key: modifier, code, windowsVirtualKeyCode: vk, modifiers: bits }));
		bits &= ~MODIFIER_BITS[modifier];
	}
	return steps;
}

export function releaseOf(steps: readonly Step[], index: number): Step | undefined {
	const press = steps[index]?.params;
	const type = press?.type === "mousePressed" ? "mouseReleased" : press?.type === "keyDown" ? "keyUp" : undefined;
	if (!press || !type) return undefined;
	return steps.slice(index + 1).find((step) => step.params.type === type && step.params.key === press.key && step.params.clickCount === press.clickCount);
}

export const isRelease = (step: Step): boolean => step.params.type === "mouseReleased" || step.params.type === "keyUp";

export const typeSequence = (text: string): Step[] => [{ method: "Input.insertText", params: { text } }];
