import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { pwExtDialogs } from "@/lib/features/pw-ext-dialog-main";

let window: Window;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

beforeEach(() => {
	window = new Window({ url: "https://app.example.test/" });
	Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
});

afterEach(async () => {
	if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
	else delete (globalThis as { document?: unknown }).document;
	await window.happyDOM.close();
});

type PageDialogs = {
	alert(message?: unknown): void;
	confirm(message?: unknown): boolean;
	prompt(message?: unknown, defaultValue?: unknown): string | null;
};

const page = () => window as unknown as PageDialogs;

describe("dialog shim", () => {
	it("dismisses each dialog by default, records it, and never blocks", () => {
		expect(pwExtDialogs({ kind: "install" })).toEqual({ dialogs: [] });
		page().alert("Saved");
		expect(page().confirm("Delete 3 items?")).toBe(false);
		expect(page().prompt("Name?", "Ada")).toBeNull();
		const state = pwExtDialogs({ kind: "read", markSeen: false });
		expect(state).toEqual({
			dialogs: [
				{ type: "alert", message: "Saved", answer: "dismiss", by: "default", seen: false, at: expect.any(Number) },
				{ type: "confirm", message: "Delete 3 items?", answer: "dismiss", by: "default", seen: false, at: expect.any(Number) },
				{
					type: "prompt",
					message: "Name?",
					defaultValue: "Ada",
					answer: "dismiss",
					by: "default",
					seen: false,
					at: expect.any(Number),
				},
			],
		});
	});

	it("forgets the set answer and the old dialogs when the capture epoch changes", () => {
		pwExtDialogs({ kind: "install" }, undefined, 10, "one");
		page().alert("Test Patient Alpha");
		pwExtDialogs({ kind: "answer", answer: "accept" }, undefined, 10, "one");
		expect(pwExtDialogs({ kind: "read", markSeen: false }, undefined, 10, "one")).toMatchObject({ dialogs: [{ message: "Test Patient Alpha" }], pending: { answer: "accept" } });

		expect(pwExtDialogs({ kind: "read", markSeen: false }, undefined, 10, "two")).toEqual({ dialogs: [] });
		expect(page().confirm("Delete?")).toBe(false);
	});

	it.each([
		["pagehide", () => window],
		["freeze", () => window.document],
	])("forgets the set answer at %s, so a page that a revoke did not reach cannot use it later", (type, target) => {
		pwExtDialogs({ kind: "install" });
		pwExtDialogs({ kind: "answer", answer: "accept" });

		target().dispatchEvent(new window.Event(type));

		expect(page().confirm("Delete?")).toBe(false);
	});

	it("forgets the set answer on forget", () => {
		pwExtDialogs({ kind: "install" });
		pwExtDialogs({ kind: "answer", answer: "accept" });

		expect(pwExtDialogs({ kind: "forget" })).toEqual({ dialogs: [] });
		expect(page().confirm("Delete?")).toBe(false);
	});

	it("answers the next dialog once from the set policy, then goes back to dismiss", () => {
		pwExtDialogs({ kind: "install" });
		pwExtDialogs({ kind: "answer", answer: "accept", text: "Grace" });
		expect(pwExtDialogs({ kind: "read", markSeen: false })).toMatchObject({
			pending: { answer: "accept", withText: true },
		});
		expect(page().prompt("Name?", "Ada")).toBe("Grace");
		expect(page().prompt("Again?")).toBeNull();
		pwExtDialogs({ kind: "answer", answer: "accept" });
		expect(page().prompt("Name?", "Ada")).toBe("Ada");
		pwExtDialogs({ kind: "answer", answer: "accept" });
		expect(page().confirm("Sure?")).toBe(true);
		const state = pwExtDialogs({ kind: "read", markSeen: false }) as { dialogs: { by: string }[]; pending?: unknown };
		expect(state.dialogs.map((dialog) => dialog.by)).toEqual(["policy", "default", "policy", "policy"]);
		expect(state.pending).toBeUndefined();
	});

	it("marks dialogs seen only when asked", () => {
		pwExtDialogs({ kind: "install" });
		page().alert("one");
		pwExtDialogs({ kind: "read", markSeen: true });
		const state = pwExtDialogs({ kind: "read", markSeen: false }) as { dialogs: { seen: boolean }[] };
		expect(state.dialogs[0]?.seen).toBe(true);
	});

	it("wraps the dialogs once per document", () => {
		pwExtDialogs({ kind: "install" });
		const wrapped = page().confirm;
		pwExtDialogs({ kind: "install" });
		expect(page().confirm).toBe(wrapped);
	});

	it("keeps the last 10 dialogs and bounds each text raw, with an ellipsis at the cut", () => {
		pwExtDialogs({ kind: "install" });
		for (let i = 0; i < 15; i++) page().alert(`${i} ${"m".repeat(3000)}`);
		const { dialogs } = pwExtDialogs({ kind: "read", markSeen: false }) as { dialogs: { message: string }[] };
		expect(dialogs).toHaveLength(10);
		expect(dialogs[0]?.message).toStartWith("5 ");
		expect(dialogs.every((dialog) => dialog.message.length === 2001 && dialog.message.endsWith("…"))).toBe(true);
	});

	it("returns dialog text raw for the background to mask", () => {
		pwExtDialogs({ kind: "install" });
		page().alert("token=zzzzzzzzzzzz ada@clinic.test");
		const { dialogs } = pwExtDialogs({ kind: "read", markSeen: false }) as { dialogs: { message: string }[] };
		expect(dialogs[0]?.message).toBe("token=zzzzzzzzzzzz ada@clinic.test");
	});

	it("restores the native dialogs on remove, even through a kept reference, and never wraps that page again", () => {
		let nativeCalls = 0;
		const native = () => {
			nativeCalls++;
			return true;
		};
		(window as unknown as Record<string, unknown>).confirm = native;
		pwExtDialogs({ kind: "install" });
		const kept = page().confirm;
		pwExtDialogs({ kind: "answer", answer: "accept" });
		pwExtDialogs({ kind: "remove" });
		expect(page().confirm).toBe(native);
		expect(kept.call(window, "x")).toBe(true);
		expect(pwExtDialogs({ kind: "install" }, undefined, 10)).toEqual({ dialogs: [] });
		for (const action of [{ kind: "read", markSeen: false }, { kind: "answer", answer: "accept" }] as const)
			expect(pwExtDialogs(action, undefined, 10)).toEqual({ error: expect.stringContaining("until the page loads again") });
		expect(page().confirm).toBe(native);
		expect(page().confirm("again")).toBe(true);
		expect(nativeCalls).toBe(2);
	});

	it("drops the dialog records on remove, so the next session cannot read them", () => {
		pwExtDialogs({ kind: "install" });
		page().alert("orchid-maple");
		pwExtDialogs({ kind: "remove" });
		expect(JSON.stringify(pwExtDialogs({ kind: "read", markSeen: false }))).not.toContain("orchid-maple");
	});

	it("clears the records and the pending answer when another agent group takes the tab", () => {
		pwExtDialogs({ kind: "install" }, undefined, 10);
		page().alert("orchid-maple");
		pwExtDialogs({ kind: "answer", answer: "accept" }, undefined, 10);
		expect(pwExtDialogs({ kind: "read", markSeen: false }, undefined, 11)).toEqual({ dialogs: [] });
		expect(page().confirm("Sure?")).toBe(false);
	});

	it("removes the shim even after the page changed its URL in place", () => {
		const native = () => true;
		(window as unknown as Record<string, unknown>).confirm = native;
		pwExtDialogs({ kind: "install" });
		window.history.pushState({}, "", "/other");
		pwExtDialogs({ kind: "remove" });
		expect(page().confirm).toBe(native);
	});

	it("installs nothing on remove when the page has no shim", () => {
		const native = page().alert;
		expect(pwExtDialogs({ kind: "remove" })).toEqual({ dialogs: [] });
		expect(page().alert).toBe(native);
	});

	it("returns an opaque error, never page text, when the shim fails", () => {
		Object.defineProperty(window, Symbol.for("dg.pwExt.dialogs"), {
			get() {
				throw new Error(`${"x".repeat(195)}orchid-maple`);
			},
		});
		expect(pwExtDialogs({ kind: "read", markSeen: false })).toEqual({ error: "Dialog handling failed on this page." });
	});

	it("never installs from a read or an answer", () => {
		const native = page().confirm;
		expect(pwExtDialogs({ kind: "read", markSeen: true })).toEqual({ dialogs: [] });
		expect(pwExtDialogs({ kind: "answer", answer: "accept" })).toEqual({
			error: expect.stringContaining("has no dialog shim"),
		});
		expect(page().confirm).toBe(native);
	});

	it("drops an answer that arrives after its deadline", () => {
		pwExtDialogs({ kind: "install" });
		expect(pwExtDialogs({ kind: "answer", answer: "accept", until: Date.now() - 1 })).toEqual({
			error: expect.stringContaining("too late"),
		});
		expect(page().confirm("Sure?")).toBe(false);
	});

	it("refuses a document other than the tab's", () => {
		expect(pwExtDialogs({ kind: "install" }, "https://other.example.test/")).toEqual({
			error: expect.stringContaining("changed"),
		});
	});
});
