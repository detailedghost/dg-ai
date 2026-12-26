import { describe, expect, it, mock } from "bun:test";
import { Window } from "happy-dom";
import { createPhiAllowances } from "@/lib/background/phi-allowance";
import { phiAllowanceBadge, phiBadgeText, registerPhiIndicator } from "@/lib/background/phi-indicator";

const PHI = "https://chart.phi.test";

function area() {
	const held = new Map<string, unknown>();
	return {
		get: async (keys: string | string[] | null) =>
			keys === null ? Object.fromEntries(held) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => held.has(key)).map((key) => [key, held.get(key)])),
		set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => held.set(key, value)),
		remove: async (keys: string | string[]) => void (Array.isArray(keys) ? keys : [keys]).forEach((key) => held.delete(key)),
	};
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness() {
	const allowances = createPhiAllowances({ storage: { session: area() } });
	const calls: { tabId: number; text: string | null }[] = [];
	const tabs = [{ id: 1, url: `${PHI}/a` }, { id: 2, url: "https://plain.test/" }];
	let updated!: (tabId: number, change: { status?: string }, tab: { url?: string }) => void;
	registerPhiIndicator({
		api: {
			tabs: { query: async () => tabs, onUpdated: { addListener: (fn) => (updated = fn) }, onRemoved: { addListener: () => {} } },
			scripting: { executeScript: mock(async ({ target, args }) => void calls.push({ tabId: target.tabId, text: args[0] })) },
		},
		allowances,
	});
	return { allowances, calls, updated: (...args: Parameters<typeof updated>) => updated(...args) };
}

describe("the on-page PHI allowance note", () => {
	it("names the allowance in the tabs of that origin only", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		await flush();

		expect(h.calls).toEqual([{ tabId: 1, text: phiBadgeText("capture") }]);
		expect(phiBadgeText("capture")).toBe("PHI is okay here: recording and prototypes only");
	});

	it("shows the wider allowance by its own name", async () => {
		const h = harness();
		await h.allowances.set(PHI, "all");
		await flush();

		expect(h.calls[0]?.text).toBe("PHI is okay here: everything");
	});

	it("removes the note when the allowance ends", async () => {
		const h = harness();
		await h.allowances.set(PHI, "all");
		await flush();
		await h.allowances.set(PHI, "off");
		await flush();

		expect(h.calls.at(-1)).toEqual({ tabId: 1, text: null });
	});

	it("paints a tab that finishes loading on an allowed origin", async () => {
		const h = harness();
		await h.allowances.set(PHI, "capture");
		await flush();
		h.calls.length = 0;
		h.updated(1, { status: "complete" }, { url: `${PHI}/b` });
		await flush();

		expect(h.calls).toHaveLength(1);
	});

	it("puts a note in the page and takes it out again", () => {
		const window = new Window();
		(globalThis as any).document = window.document;
		phiAllowanceBadge("PHI is okay here: everything");
		expect(window.document.getElementById("__dgPhiAllowance")).not.toBeNull();
		phiAllowanceBadge(null);
		expect(window.document.getElementById("__dgPhiAllowance")).toBeNull();
		Reflect.deleteProperty(globalThis, "document");
	});
});
