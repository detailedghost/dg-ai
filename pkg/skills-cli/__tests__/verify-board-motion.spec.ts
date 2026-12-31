import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const SKILLS = join(import.meta.dir, "../../../plugins/dg/skills");
const ASSETS = join(SKILLS, "verify/assets");

let window: Window | undefined;

afterEach(async () => {
	await window?.happyDOM.close();
	window = undefined;
});

function round(id: string) {
	return {
		id,
		title: id,
		images: [
			{ label: "desktop · light · a", before: "missing", after: "missing" },
		],
	};
}

async function mount(manifest: unknown) {
	window = new Window({ url: "http://127.0.0.1:4321/#overview" });
	const { document } = window;
	const html = readFileSync(join(ASSETS, "index.html"), "utf8");
	document.write(html.replace(/<script\b[^>]*><\/script>/g, ""));
	const pen: object = new Proxy({}, { get: () => () => undefined, set: () => true });
	const create = document.createElement.bind(document);
	document.createElement = ((tag: string) => {
		const node = create(tag);
		if (tag === "canvas") Object.assign(node, { getContext: () => pen, toDataURL: () => "data:image/png;base64," });
		return node;
	}) as typeof document.createElement;
	const w = window as unknown as Record<string, unknown>;
	w.setInterval = () => 1;
	w.fetch = async (url: string) => {
		const body = String(url).startsWith("/api/manifest")
			? JSON.stringify(manifest)
			: "{}";
		return {
			ok: true,
			status: 200,
			text: async () => body,
			json: async () => JSON.parse(body),
		};
	};
	window.eval(readFileSync(join(SKILLS, "proto/assets/dg-icons.js"), "utf8"));
	window.eval(readFileSync(join(ASSETS, "board.js"), "utf8"));
	for (let i = 0; i < 20 && !document.querySelector("#toc .upcoming"); i++)
		await new Promise((r) => setTimeout(r, 5));
	const calmed = (selector: string) =>
		[...document.querySelectorAll(selector)].map((node) =>
			node.classList.contains("calm"),
		);
	return { document, calmed };
}

describe("verify board motion", () => {
	test("every item an agent is still working on keeps its moving ring", async () => {
		const { calmed } = await mount({
			name: "motion",
			sections: [round("a-r1"), round("b-r1")],
			pending: [
				{ key: "a", title: "a-r1", follows: "a-r1" },
				{ key: "c", title: "C" },
				{ key: "d", title: "D" },
				{ key: "e", title: "E" },
			],
		});
		expect(calmed("#toc .dot.working")).toEqual([false, false, false, false, false]);
		expect(calmed("#summary .chip.working")).toEqual([false, false, false, false]);
		expect(calmed("#end li.working")).toEqual([false, false, false, false]);
	});

	test("only the first needs-attention marker in the contents pulses", async () => {
		const { calmed } = await mount({
			name: "motion",
			sections: [round("a-r1"), round("b-r1"), round("c-r1")],
			pending: [{ key: "d", title: "D" }],
		});
		expect(calmed("#toc .orb:not(.orb-count)")).toEqual([false, true, true]);
	});
});
