import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { pwExtInputAction } from "@/lib/background/pw-verbs/input";
import { pwExtPointerAction } from "@/lib/background/pw-verbs/pointer";
import { pwExtPageAction } from "@/lib/features/pw-ext-page";

const HIDDEN = "hidden: PHI site";
const LOST = `The target did not match exactly one element (details ${HIDDEN}).`;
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
const act = (action: Parameters<typeof pwExtPageAction>[0]) => pwExtPageAction(action, null, false, [], undefined, HIDDEN);

describe("a missing, a repeated and a stale target on a PHI page", () => {
	const ROWS = '<p class="row">Alice</p><p class="row">Bob</p><button id="go">Go</button>';

	it.each([
		["click", (target: string) => act({ kind: "click", target })],
		["fill", (target: string) => act({ kind: "fill", target, value: "x" })],
		["upload", (target: string) => act({ kind: "upload", target, base64: "aGk=", fileName: "a.txt", fileType: "text/plain" })],
	])("%s answers with one text for no match, many matches and a lost ref", (_name, run) => {
		page(ROWS);

		const replies = ["#missing", ".row", "e9"].map((target) => run(target));

		expect(replies).toEqual([{ error: LOST }, { error: LOST }, { error: LOST }]);
	});

	it("hover answers with one text for no match, many matches and a lost ref", () => {
		page(ROWS);

		const replies = ["#missing", ".row", "e9"].map((target) => pwExtPointerAction({ kind: "hover", target }, URL_OK, HIDDEN));

		expect(replies).toEqual([{ error: LOST }, { error: LOST }, { error: LOST }]);
	});

	it("drag answers with the same text when the second target is missing", () => {
		page(ROWS);

		expect(pwExtPointerAction({ kind: "drag", target: "#go", to: ".row" }, URL_OK, HIDDEN)).toEqual({ error: LOST });
	});

	it("check answers with one text for no match, many matches and a lost ref", () => {
		page(ROWS);

		const replies = ["#missing", ".row", "e9"].map((target) => pwExtInputAction({ kind: "check", target }, URL_OK, HIDDEN));

		expect(replies).toEqual([{ error: LOST }, { error: LOST }, { error: LOST }]);
	});

	it("keeps the counts and the ref advice on a page that is not PHI", () => {
		page(ROWS);

		expect(pwExtPageAction({ kind: "click", target: "#missing" })).toEqual({ error: "No element matches #missing." });
		expect(pwExtPageAction({ kind: "click", target: ".row" })).toEqual({ error: ".row matches 2 elements; use a ref from snapshot or a narrower selector." });
		expect(pwExtPageAction({ kind: "click", target: "e9" })).toEqual({ error: "Ref e9 not found. Run dg pw --ext snapshot again." });
		expect(pwExtPointerAction({ kind: "hover", target: ".row" }, URL_OK)).toEqual({ error: ".row matches 2 elements; use a ref from snapshot or a narrower selector." });
		expect(pwExtInputAction({ kind: "check", target: "#missing" }, URL_OK)).toEqual({ error: "No element matches #missing." });
	});
});

describe("check and uncheck on a PHI page", () => {
	it("answer the same for a box that was already in the wanted state", () => {
		page('<input id="a" type="checkbox" aria-label="Test Patient Alpha"><input id="b" type="checkbox" checked aria-label="Test Patient Beta">');

		expect(pwExtInputAction({ kind: "check", target: "#a" }, URL_OK, HIDDEN)).toEqual({ detail: `checked checkbox (name ${HIDDEN}), if the page allowed it` });
		expect(pwExtInputAction({ kind: "check", target: "#b" }, URL_OK, HIDDEN)).toEqual({ detail: `checked checkbox (name ${HIDDEN}), if the page allowed it` });
		expect(pwExtInputAction({ kind: "uncheck", target: "#a" }, URL_OK, HIDDEN)).toEqual({ detail: `unchecked checkbox (name ${HIDDEN}), if the page allowed it` });
		expect(pwExtInputAction({ kind: "uncheck", target: "#a" }, URL_OK, HIDDEN)).toEqual({ detail: `unchecked checkbox (name ${HIDDEN}), if the page allowed it` });
	});

	it.each(["check", "uncheck"] as const)("%s answers the same for a box that the page does not let change, whatever its state", (kind) => {
		page('<input id="a" type="checkbox"><input id="b" type="checkbox" checked>');
		for (const id of ["#a", "#b"]) el<HTMLElement>(id).addEventListener("click", (event) => event.preventDefault());

		const replies = ["#a", "#b"].map((target) => pwExtInputAction({ kind, target }, URL_OK, HIDDEN));

		expect(replies[0]).toEqual({ detail: `${kind}ed checkbox (name ${HIDDEN}), if the page allowed it` });
		expect(replies[1]).toEqual(replies[0] as never);
	});

	it.each(["check", "uncheck"] as const)("%s leaves the page scrolled to the same place for both states", (kind) => {
		const views = ["#a", "#b"].map((target) => {
			page('<input id="a" type="checkbox"><input id="b" type="checkbox" checked>');
			let view = "where it was";
			const box = el<HTMLElement>(target);
			Object.assign(box, {
				scrollIntoView: (how: ScrollIntoViewOptions) => void (view = `${how.block} ${how.inline}`),
				focus: (how?: FocusOptions) => void (how?.preventScroll || view === "center center" || (view = "nearest edge")),
			});

			pwExtInputAction({ kind, target }, URL_OK, HIDDEN);

			return view;
		});

		expect(views).toEqual(["center center", "center center"]);
	});

	it.each((["check", "uncheck"] as const).flatMap((kind) => ["", "hidden", "moves focus"].map((how) => [kind, how] as const)))("%s leaves the focus in one place for both states, so a later type says nothing (%s)", (kind, how) => {
		const typed = ["#a", "#b"].map((target) => {
			page('<input id="note"><input id="next"><input id="a" type="checkbox"><input id="b" type="checkbox" checked>');
			const box = el<HTMLInputElement>(target);
			if (how === "hidden") box.focus = () => undefined;
			if (how === "moves focus") box.addEventListener("click", () => el<HTMLElement>("#next").focus());
			el<HTMLElement>("#note").focus();
			pwExtInputAction({ kind, target }, URL_OK, HIDDEN);
			return pwExtInputAction({ kind: "type", text: "x" }, URL_OK, HIDDEN);
		});

		expect(typed[0]).toEqual({ error: "No text field has focus. Click or fill one first." });
		expect(typed[1]).toEqual(typed[0] as never);
	});

	it.each(["check", "uncheck"] as const)("%s puts the focus on the box that the page drew in place of the clicked one", (kind) => {
		page(`<input id="note"><p><input id="a" type="checkbox" ${kind === "check" ? "" : "checked"}></p>`);
		el<HTMLElement>("#a").addEventListener("click", () => {
			el<HTMLElement>("p").innerHTML = '<input id="a" type="checkbox">';
			el<HTMLElement>("#note").focus();
		});

		pwExtInputAction({ kind, target: "#a" }, URL_OK, HIDDEN);

		expect(window.document.activeElement?.id).toBe("a");
	});

	it("a key gives one reply with and without a focused element, so it does not tell if the page drew the box again", () => {
		const press = (key: string) => pwExtPageAction({ kind: "press", chord: key, modifiers: [], key }, undefined, false, [], undefined, HIDDEN);
		const replies = ["", "#note"].map((focused) => {
			page('<input id="note">');
			if (focused) el<HTMLElement>(focused).focus();
			return [press("Escape"), pwExtInputAction({ kind: "keydown", key: "Shift" }, URL_OK, HIDDEN), pwExtInputAction({ kind: "keyup", key: "Shift" }, URL_OK, HIDDEN)];
		});

		expect(replies[0]?.[0]).toEqual({ detail: "pressed Escape on the focused element" });
		expect(replies[0]).toEqual(replies[1] as never);
	});

	it("check does not move the focus to a box that is already checked on a page that is not PHI", () => {
		page('<input id="note"><input id="b" type="checkbox" checked>');
		el<HTMLElement>("#note").focus();

		pwExtInputAction({ kind: "check", target: "#b" }, URL_OK);

		expect(window.document.activeElement?.id).toBe("note");
	});

	it("still say that a box was already checked on a page that is not PHI", () => {
		page('<input id="b" type="checkbox" checked aria-label="Agree">');

		expect(pwExtInputAction({ kind: "check", target: "#b" }, URL_OK)).toEqual({ detail: 'checkbox "Agree" was already checked' });
	});
});

describe("a select and a combobox on a PHI page", () => {
	const SELECT = '<select id="s"><option value="a">Alpha One</option><option value="b">Beta Two</option></select>';

	it("fill does not look an option up, so a present and an absent option answer alike", () => {
		page(SELECT);

		const present = act({ kind: "fill", target: "#s", value: "Beta Two" });
		const absent = act({ kind: "fill", target: "#s", value: "Missing" });

		expect(present).toEqual(absent);
		expect(present).toEqual({ error: `A select on a PHI page (${HIDDEN}) is not filled by option text. Nothing was changed.` });
		expect(el<HTMLSelectElement>("#s").selectedIndex).toBe(0);
	});

	it("pick does not look an option up in a native select or a combobox", async () => {
		page(`${SELECT}<input id="c" role="combobox" aria-controls="lb"><ul id="lb" role="listbox"><li role="option">Alpha One</li></ul>`);

		const replies = [];
		for (const target of ["#s", "#c"]) for (const option of ["Alpha One", "Missing"]) replies.push(await act({ kind: "pick", target, option }));

		const refused = { error: `A combobox on a PHI page (${HIDDEN}) is not filled by option text. Nothing was changed.` };
		expect(replies).toEqual([refused, refused, refused, refused]);
	});

	it("fill and pick still choose an option on a page that is not PHI", async () => {
		page(SELECT);

		expect(pwExtPageAction({ kind: "fill", target: "#s", value: "Beta Two" })).toEqual({ detail: 'selected "Beta Two" in combobox' });
		expect(await pwExtPageAction({ kind: "pick", target: "#s", option: "Missing" })).toEqual({ error: 'combobox has no option "Missing". Options: "Alpha One", "Beta Two".' });
	});
});
