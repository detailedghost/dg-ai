import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { injectScript } from "../src/prototype/inject";

const STOPPED =
	"This prototype server stopped. Your pick was not saved. Ask your agent to reopen it.";

const NOT_SAVED = "Your pick was not saved. Try again.";

type Reply = { ok: boolean; status?: number; body?: unknown } | "network-error";

function mount(reply: (url: string) => Reply, extraBody = "") {
	const window = new Window({ url: "http://localhost:4321/" });
	const { document } = window;
	document.body.innerHTML = `<div id="protobar"><textarea id="n">keep me</textarea><button id="approve">Approve</button></div>${extraBody}`;
	let tick: (() => void) | undefined;
	const w = window as unknown as Record<string, unknown>;
	w.setInterval = (fn: () => void) => {
		tick = fn;
		return 1;
	};
	const sent: unknown[] = [];
	let reloads = 0;
	w.fetch = async (url: string, init?: { body?: string }) => {
		if (init?.body) sent.push(JSON.parse(init.body));
		const r = reply(String(url));
		if (r === "network-error") throw new TypeError("fetch failed");
		return {
			ok: r.ok,
			status: r.status ?? (r.ok ? 200 : 500),
			json: async () => r.body ?? {},
		};
	};
	window.eval(injectScript("demo", []).replace(/^<script>|<\/script>\s*$/g, ""));
	(window.location as unknown as { reload: () => void }).reload = () => {
		reloads += 1;
	};
	return {
		document,
		sent,
		reloads: () => reloads,
		window: window as unknown as {
			prototypeDecide: (a: string, v: string, n: string) => Promise<boolean>;
			prototypePlanDecision: (d: string, n: string) => Promise<boolean>;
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
		expect(page.document.getElementById("_proto_not_saved")?.textContent).toBe(NOT_SAVED);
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

	test.each([403, 500])(
		"keeps a not-saved message after a live server answers %i, even across a good poll",
		async (status) => {
			const page = mount((url) =>
				url === "/prototype-decision"
					? { ok: false, status, body: { error: "no" } }
					: { ok: true, body: { token: "a" } },
			);
			expect(await page.window.prototypeDecide("confirm", "D", "keep me")).toBe(false);
			const message = page.document.getElementById("_proto_not_saved");
			expect(message?.textContent).toBe(NOT_SAVED);
			expect(banner(page.document as unknown as Document)).toBeNull();
			await page.poll();
			expect(page.document.getElementById("_proto_not_saved")?.textContent).toBe(NOT_SAVED);
			expect(
				(page.document.getElementById("approve") as unknown as HTMLButtonElement).disabled,
			).toBe(false);
			await page.window.prototypeDecide("confirm", "D", "");
			expect(page.document.getElementById("_proto_not_saved")?.textContent).toBe(NOT_SAVED);
		},
	);

	test("clears the not-saved message on the next successful click", async () => {
		let accept = false;
		const page = mount((url) =>
			url === "/prototype-decision"
				? accept
					? { ok: true, body: { ok: true } }
					: { ok: false, status: 500 }
				: { ok: true, body: { token: "a" } },
		);
		await page.window.prototypeDecide("confirm", "D", "");
		accept = true;
		expect(await page.window.prototypeDecide("confirm", "D", "")).toBe(true);
		expect(page.document.getElementById("_proto_not_saved")).toBeNull();
	});

	test("reloads on a 409 stale reply and sends the page reload token", async () => {
		let stale = false;
		const page = mount((url) =>
			url === "/prototype-decision"
				? stale
					? { ok: false, status: 409 }
					: { ok: true, body: { ok: true } }
				: { ok: true, body: { token: "tok" } },
		);
		await page.poll();
		expect(await page.window.prototypeDecide("confirm", "D", "")).toBe(true);
		expect(page.sent[0]).toMatchObject({ reloadToken: "tok" });
		stale = true;
		expect(await page.window.prototypeDecide("confirm", "D", "my note")).toBe(false);
		expect(page.document.getElementById("_proto_not_saved")).not.toBeNull();
		await new Promise((r) => setTimeout(r, 1300));
		expect(page.reloads()).toBe(1);
	});

	test("prototypePlanDecision resolves false and shows the stopped banner when the server is gone", async () => {
		const page = mount(() => "network-error");
		expect(await page.window.prototypePlanDecision("approved", "ok")).toBe(false);
		expect(banner(page.document as unknown as Document)).not.toBeNull();
		expect(page.document.getElementById("_proto_overlay")).toBeNull();
	});

	test("prototypePlanDecision resolves true and shows the overlay on success", async () => {
		const page = mount(() => ({ ok: true, body: { ok: true } }));
		expect(await page.window.prototypePlanDecision("rework", "more")).toBe(true);
		expect(page.document.getElementById("_proto_overlay")).not.toBeNull();
	});

	test("a failed form submit shows the stopped banner and no overlay", async () => {
		const page = mount(
			() => "network-error",
			`<form action="/prototype-decision"><input name="variant" value="A"><button type="submit">Send</button></form>`,
		);
		page.document.dispatchEvent(new (page.window as unknown as { Event: typeof Event }).Event("DOMContentLoaded"));
		const form = page.document.querySelector("form") as unknown as HTMLFormElement;
		form.dispatchEvent(new (page.window as unknown as { Event: typeof Event }).Event("submit", { cancelable: true }));
		await new Promise((r) => setTimeout(r, 10));
		expect(banner(page.document as unknown as Document)).not.toBeNull();
		expect(page.document.getElementById("_proto_overlay")).toBeNull();
	});
});
