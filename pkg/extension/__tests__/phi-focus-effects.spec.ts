import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { pwExtInputAction } from "@/lib/background/pw-verbs/input";
import { pwExtPointerAction } from "@/lib/background/pw-verbs/pointer";
import { pwExtPageAction } from "@/lib/features/pw-ext-page";

const HIDDEN = "hidden: PHI site";
const URL_OK = "https://app.example.test/home";

let window: Window;
const original = Object.getOwnPropertyDescriptor(globalThis, "document");

beforeEach(() => {
	window = new Window({ url: URL_OK });
	Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
});

afterEach(async () => {
	if (original) Object.defineProperty(globalThis, "document", original);
	else delete (globalThis as { document?: unknown }).document;
	await window.happyDOM.close();
});

const page = (html: string) => {
	window.document.body.innerHTML = html;
};
const el = <T>(selector: string) => window.document.querySelector(selector) as unknown as T;
const pointAt = (element: Element) => {
	(window.document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => element;
};
const press = (chord: string, hide?: string) => pwExtPageAction({ kind: "press", chord, key: chord, modifiers: [] }, null, false, [], undefined, hide);

describe("a pointer verb at a coordinate on a PHI page", () => {
	const run = (kind: "mousemove" | "mousedown" | "mouseup" | "mousewheel", hide?: string) => {
		const action = kind === "mousemove" ? { kind, x: 5, y: 6 } : kind === "mousewheel" ? { kind, dx: 0, dy: 0 } : { kind, button: "left" as const };
		return pwExtPointerAction(action, URL_OK, hide);
	};

	it.each(["mousemove", "mousedown", "mouseup", "mousewheel"] as const)("%s answers alike for two different elements and names no tag", (kind) => {
		page('<button id="a">Alice</button><textarea id="b"></textarea>');
		pointAt(el("#a"));
		pwExtPointerAction({ kind: "mousemove", x: 5, y: 6 }, URL_OK, HIDDEN);
		const first = run(kind, HIDDEN);
		pointAt(el("#b"));
		const second = run(kind, HIDDEN);

		expect(first).toEqual(second);
		expect(JSON.stringify(first)).not.toMatch(/<(button|textarea|body)>/);
	});

	it.each(["mousemove", "mousedown", "mouseup", "mousewheel"] as const)("%s still names the tag on a page that is not PHI", (kind) => {
		page('<button id="a">Alice</button>');
		pointAt(el("#a"));
		pwExtPointerAction({ kind: "mousemove", x: 5, y: 6 }, URL_OK);

		expect(JSON.stringify(run(kind))).toContain("<button>");
	});
});

describe("press Tab on a PHI page", () => {
	const GROUP = (checked: number) =>
		`<input id="start" aria-label="Start"><input type="radio" name="g" id="r1" ${checked === 1 ? "checked" : ""}><input type="radio" name="g" id="r2" ${checked === 2 ? "checked" : ""}><input type="radio" name="g" id="r3" ${checked === 3 ? "checked" : ""}><button id="end">End</button>`;
	const walk = (checked: number): unknown[] => {
		page(GROUP(checked));
		el<HTMLElement>("#start").focus();
		return [press("Tab", HIDDEN), press("Tab", HIDDEN), press("Tab", HIDDEN)];
	};

	it("does not say where the focus moved", () => {
		const replies = walk(0);

		expect(JSON.stringify(replies)).not.toContain("focus moved");
	});

	it("answers alike whichever radio holds the answer, so the order tells nothing", () => {
		const none = walk(0);

		expect(walk(1)).toEqual(none);
		expect(walk(2)).toEqual(none);
		expect(walk(3)).toEqual(none);
	});

	it("still moves the focus, so a later keypress goes to the same element as before", () => {
		page(GROUP(0));
		el<HTMLElement>("#start").focus();

		press("Tab", HIDDEN);

		expect(window.document.activeElement?.id).not.toBe("start");
	});

	it("still says where the focus moved on a page that is not PHI", () => {
		page(GROUP(2));
		el<HTMLElement>("#start").focus();

		expect(press("Tab")).toEqual({ detail: expect.stringContaining("focus moved to") });
	});
});

describe("a keypress on a PHI page does not name the focused element", () => {
	it("press says only that a key went to the focused element", () => {
		page('<input id="a" aria-label="Alice"><button id="b">Bob</button>');
		el<HTMLElement>("#b").focus();

		expect(press("Shift", HIDDEN)).toEqual({ detail: "pressed Shift on the focused element" });
	});

	it.each([
		["a form with a button", '<form><input id="a"><button>Discharge Alice</button></form>'],
		["a form with an image button", '<form><input id="a"><input type="image" alt="Alice"></form>'],
		["a form with a disabled button", '<form><input id="a"><button disabled>Alice</button></form>'],
		["a form with no button", '<form><input id="a"></form>'],
		["no form", '<input id="a">'],
		["a button", '<button id="a">Alice</button>'],
	])("press Enter gives one reply for %s and still acts", (_name, html) => {
		page(html);
		let acted = 0;
		for (const type of ["click", "submit"]) window.document.addEventListener(type, (event) => (acted++, event.preventDefault()));
		el<HTMLElement>("#a").focus();

		expect(press("Enter", HIDDEN)).toEqual({ detail: "pressed Enter on the focused element" });
		expect(acted > 0).toBe(!/disabled|^<input/.test(html));
	});

	it("type with submit gives one reply for a field in a form and one outside", () => {
		const reply = (html: string) => {
			page(html);
			el<HTMLElement>("#a").focus();
			return pwExtInputAction({ kind: "type", text: "ab", submit: true }, null, HIDDEN);
		};

		expect(reply('<form><input id="a"></form>')).toEqual(reply('<input id="a">'));
	});

	it("keydown, keyup and type name no role", () => {
		page('<input id="a" aria-label="Alice">');
		el<HTMLElement>("#a").focus();

		const replies = [
			pwExtInputAction({ kind: "keydown", key: "Shift" }, null, HIDDEN),
			pwExtInputAction({ kind: "keyup", key: "Shift" }, null, HIDDEN),
			pwExtInputAction({ kind: "type", text: "ab" }, null, HIDDEN),
		];

		expect(replies).toEqual([
			{ detail: "pressed Shift down on the focused element" },
			{ detail: "released Shift on the focused element" },
			{ detail: "typed 2 characters into the focused element" },
		]);
	});

	it.each([
		["a read-only field", "readonly", "the focused element is read-only or disabled."],
		["a field that the page removes", "", "Typed only 0 of 2 characters into the focused element; the page blocked the rest."],
	])("type names no role when it fails on %s", (_name, attribute, error) => {
		page(`<input id="a" aria-label="Alice" ${attribute}>`);
		el<HTMLElement>("#a").focus();
		el<HTMLElement>("#a").addEventListener("keydown", (event) => event.preventDefault());

		expect(pwExtInputAction({ kind: "type", text: "ab" }, null, HIDDEN)).toEqual({ error });
	});

	it("names the role as before on a page that is not PHI", () => {
		page('<input id="a" aria-label="Alice">');
		el<HTMLElement>("#a").focus();

		expect(pwExtInputAction({ kind: "type", text: "ab" }, null)).toEqual({ detail: 'typed 2 characters into textbox "Alice"' });
	});
});
