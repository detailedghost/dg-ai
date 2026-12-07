import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { injectScript } from "../src/prototype/inject";

const STOPPED =
	"This prototype server stopped. Your pick was not saved. Ask your agent to reopen it.";

type Reply = { ok: boolean; status?: number; body?: unknown } | "network-error";

function mount(reply: (url: string) => Reply) {
	const window = new Window({ url: "http://localhost:4321/" });
	const { document } = window;
	document.body.innerHTML = `<div id="protobar"><textarea id="n">keep me</textarea><button id="approve">Approve</button></div>`;
	let tick: (() => void) | undefined;
	const w = window as unknown as Record<string, unknown>;
	w.setInterval = (fn: () => void) => {
		tick = fn;
		return 1;
	};
	w.fetch = async (url: string) => {
		const r = reply(String(url));
		if (r === "network-error") throw new TypeError("fetch failed");
		return {
			ok: r.ok,
			status: r.status ?? (r.ok ? 200 : 500),
			json: async () => r.body ?? {},
		};
	};
	window.eval(injectScript("demo", []).replace(/^<script>|<\/script>\s*$/g, ""));
	return {
		document,
		window: window as unknown as {
			prototypeDecide: (a: string, v: string, n: string) => Promise<boolean>;
		},
		poll: async () => {
			tick?.();
			await new Promise((r) => setTimeout(r, 5));
		},
	};
}

const banner = (d: Document) => d.getElementById("_proto_stopped");

describe("decision client", () => {
	test("shows the stopped banner and keeps the note when the server is gone", async () => {
		const page = mount(() => "network-error");
		const ok = await page.window.prototypeDecide("confirm", "D", "keep me");
		expect(ok).toBe(false);
		expect(banner(page.document as unknown as Document)?.textContent).toBe(STOPPED);
		expect(
			(page.document.getElementById("n") as unknown as HTMLTextAreaElement).value,
		).toBe("keep me");
		expect(page.document.getElementById("_proto_overlay")).toBeNull();
	});

	test("does not report success on a non-2xx reply", async () => {
		const page = mount(() => ({ ok: false, status: 500, body: { ok: true } }));
		expect(await page.window.prototypeDecide("confirm", "D", "")).toBe(false);
		expect(banner(page.document as unknown as Document)).not.toBeNull();
	});

	test("does not report success on a 2xx reply without ok:true", async () => {
		const page = mount(() => ({ ok: true, body: {} }));
		expect(await page.window.prototypeDecide("confirm", "D", "")).toBe(false);
	});

	test("reports success only on a 2xx reply with ok:true", async () => {
		const page = mount((url) =>
			url === "/prototype-decision"
				? { ok: true, body: { ok: true, waiter: true } }
				: { ok: true, body: { token: "a" } },
		);
		expect(await page.window.prototypeDecide("confirm", "D", "")).toBe(true);
		expect(banner(page.document as unknown as Document)).toBeNull();
		expect(page.document.getElementById("_proto_overlay")).not.toBeNull();
	});

	test("shows the banner and disables decision buttons after three failed polls", async () => {
		let up = false;
		const page = mount(() => (up ? { ok: true, body: { token: "a" } } : "network-error"));
		await page.poll();
		await page.poll();
		expect(banner(page.document as unknown as Document)).toBeNull();
		await page.poll();
		expect(banner(page.document as unknown as Document)?.textContent).toBe(STOPPED);
		expect(
			(page.document.getElementById("approve") as unknown as HTMLButtonElement).disabled,
		).toBe(true);
		up = true;
		await page.poll();
		expect(banner(page.document as unknown as Document)).toBeNull();
		expect(
			(page.document.getElementById("approve") as unknown as HTMLButtonElement).disabled,
		).toBe(false);
	});
});
