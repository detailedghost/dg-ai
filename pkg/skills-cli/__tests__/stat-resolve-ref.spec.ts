import { describe, expect, test } from "bun:test";
import type { Item } from "../src/stat/model";
import { isSeqRef, resolveRef } from "../src/stat/resolve-ref";

const item = (seq: number, text: string, status: Item["status"] = "queued"): Item => ({
	id: seq,
	sessionId: "s1",
	seq,
	kind: "task",
	text,
	status,
	statusAt: 0,
	eta: null,
	ref: null,
	ask: null,
	pinned: false,
	after: [],
	createdAt: 0,
	updatedAt: 0,
	doneAt: status === "done" ? 0 : null,
});

const items = [item(1, "Phone listener"), item(2, "Phone docs", "done"), item(3, "Cleanup 2024"), item(4, "Cleanup old")];

describe("resolveRef", () => {
	test("digits and #digits are the seq", () => {
		expect(resolveRef("done", "2", items).seq).toBe(2);
		expect(resolveRef("done", "#2", items).seq).toBe(2);
		expect(isSeqRef("#12")).toBe(true);
		expect(isSeqRef("a1")).toBe(false);
	});

	test("digits only are always a seq, even when text contains them", () => {
		expect(() => resolveRef("done", "2024", items)).toThrow("done: no item 2024 in this session");
	});

	test("a unique open match wins over done matches", () => {
		expect(resolveRef("done", "phone", items).seq).toBe(1);
	});

	test("a done item matches when no open item does", () => {
		expect(resolveRef("status", "docs", items).seq).toBe(2);
	});

	test("an ambiguous match lists every candidate with its id", () => {
		expect(() => resolveRef("done", "cleanup", items)).toThrow(
			'done: "cleanup" matches 2 items; be more specific:\n  3 Cleanup 2024\n  4 Cleanup old',
		);
	});

	test("no match keeps today's wording", () => {
		expect(() => resolveRef("done", "nothing", items)).toThrow('done: no checklist item matches "nothing"');
	});
});
