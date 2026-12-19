import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { brandMark } from "@/lib/features/brand";

const windows = new Set<Window>();

afterEach(async () => {
	await Promise.all([...windows].map((window) => window.happyDOM.close()));
	windows.clear();
});

function docOf(): Document {
	const window = new Window();
	windows.add(window);
	return window.document as unknown as Document;
}

const css = readFileSync(new URL("../entrypoints/options/style.css", import.meta.url), "utf8");

function rulesFor(selector: string): string {
	return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
		.filter(([, selectors]) => (selectors as string).split(",").some((part) => part.trim() === selector))
		.map(([, , body]) => body)
		.join(";");
}

describe("brandMark", () => {
	it("renders a heading with the ghost and DeeGee, Dee bold and Gee light", () => {
		const mark = brandMark(docOf());

		expect(mark.tagName).toBe("H1");
		expect(mark.textContent).toBe("DeeGee");
		expect(mark.querySelector(".brand-name b")?.textContent).toBe("Dee");
	});

	it("hides the ghost from assistive tech and crops its viewBox to the drawing", () => {
		const ghost = brandMark(docOf()).querySelector("svg");

		expect(ghost?.getAttribute("aria-hidden")).toBe("true");
		expect(ghost?.getAttribute("viewBox")).toBe("29 29 70 70");
		expect(ghost?.getAttribute("width")).toBeNull();
	});

	it("can render as a span inside another heading", () => {
		expect(brandMark(docOf(), "span").tagName).toBe("SPAN");
	});
});

describe("brand styles", () => {
	it("centers the ghost on the letters by trimming the text box to the cap height", () => {
		expect(rulesFor(".brand")).toMatch(/align-items:\s*center/);
		expect(rulesFor(".brand-name")).toMatch(/text-box:\s*trim-both cap alphabetic/);
	});

	it("sizes the ghost from the font size", () => {
		expect(rulesFor(".brand-ghost")).toMatch(/height:\s*[\d.]+em/);
		expect(rulesFor(".brand-ghost")).toMatch(/width:\s*[\d.]+em/);
	});

	it("uses no nudge to align the two", () => {
		const rules = [".brand", ".brand-ghost", ".brand-name"].map(rulesFor).join(";");

		expect(rules).not.toMatch(/transform|translate|position|top:|margin-top|vertical-align|padding-top/);
	});
});

describe("popup brand layout", () => {
	it("styles only direct children of .grow as block names so the brand stays on one line", () => {
		const popupCss = readFileSync(new URL("../entrypoints/popup/style.css", import.meta.url), "utf8");

		expect(popupCss).not.toMatch(/\.grow\s+b\s*[,{]/);
		expect(popupCss).toMatch(/\.grow\s*>\s*b\s*\{/);
	});
});
