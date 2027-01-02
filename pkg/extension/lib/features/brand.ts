import { element } from "./dom";

const SVG = "http://www.w3.org/2000/svg";
const FILL_ID = "dg-brand-ghost-fill";

export function svg(doc: Document, tag: string, attributes: Record<string, string>): SVGElement {
	const node = doc.createElementNS(SVG, tag);
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
	return node as SVGElement;
}

function ghost(doc: Document): SVGElement {
	const mark = svg(doc, "svg", { class: "brand-ghost", viewBox: "29 29 70 70", "aria-hidden": "true" });
	const gradient = svg(doc, "linearGradient", { id: FILL_ID, x1: "0", y1: "0", x2: "0", y2: "1" });
	gradient.append(
		svg(doc, "stop", { offset: "0", "stop-color": "#67e8f9" }),
		svg(doc, "stop", { offset: ".55", "stop-color": "#22d3ee" }),
		svg(doc, "stop", { offset: "1", "stop-color": "#6366f1" }),
	);
	const defs = svg(doc, "defs", {});
	defs.append(gradient);
	mark.append(
		defs,
		svg(doc, "path", {
			d: "M30 98 V64 A34 34 0 0 1 98 64 V98 L89.5 88 L81 98 L72.5 88 L64 98 L55.5 88 L47 98 L38.5 88 Z",
			fill: `url(#${FILL_ID})`,
			stroke: "#0e7490",
			"stroke-width": "2",
			"stroke-linejoin": "round",
		}),
		svg(doc, "ellipse", { cx: "54", cy: "60", rx: "9", ry: "11", fill: "#fff" }),
		svg(doc, "ellipse", { cx: "78", cy: "60", rx: "9", ry: "11", fill: "#fff" }),
		svg(doc, "circle", { cx: "58", cy: "62", r: "4.6", fill: "#1e1b4b" }),
		svg(doc, "circle", { cx: "82", cy: "62", r: "4.6", fill: "#1e1b4b" }),
	);
	return mark;
}

/** The ghost beside "DeeGee"; its size follows the font size of the element it sits in. */
export function brandMark<K extends "h1" | "span" = "h1">(doc: Document, tag: K = "h1" as K): HTMLElementTagNameMap[K] {
	const root = element(doc, tag, "brand");
	const name = element(doc, "span", "brand-name");
	name.append(element(doc, "b", "", "Dee"), "Gee");
	root.append(ghost(doc), name);
	return root;
}
