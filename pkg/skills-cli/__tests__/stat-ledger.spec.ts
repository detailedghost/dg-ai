import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	addItem,
	answerAsk,
	listItems,
	markDone,
	readSession,
	setAsk,
	setLegacyAsk,
	setPinned,
	setStatus,
	type WriteContext,
} from "../src/stat/ledger";
import { openLedger } from "../src/stat/ledger-db";
import { legacyStatus } from "../src/stat/project-json";

let dir: string;
let db: Database;
let clock = 1_000;
let repoCalls = 0;

const ctx = (sessionId = "s1"): WriteContext => ({
	sessionId,
	now: ++clock,
	repo: () => {
		repoCalls++;
		return "/repo";
	},
});

const events = (sessionId = "s1") =>
	db.query("SELECT kind, seq, text FROM events WHERE session_id = ? ORDER BY id").all(sessionId) as {
		kind: string;
		seq: number;
		text: string;
	}[];

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "stat-ledger-"));
	db = openLedger("write", join(dir, "stat.db"));
	repoCalls = 0;
});
afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("ledger writers", () => {
	test("ids come from next_seq and are never used twice", () => {
		addItem(db, ctx(), { text: "A" });
		addItem(db, ctx(), { text: "B" });
		markDone(db, ctx(), "1");
		const c = addItem(db, ctx(), { text: "C" });
		expect(c.seq).toBe(3);
		expect(listItems(db, "s1").map((i) => [i.seq, i.status])).toEqual([
			[1, "done"],
			[2, "queued"],
			[3, "queued"],
		]);
	});

	test("the first write inserts the session with repo() once and later writes touch last_activity_at", () => {
		addItem(db, ctx(), { text: "A" });
		const first = readSession(db, "s1");
		addItem(db, ctx(), { text: "B" });
		const second = readSession(db, "s1");
		expect(repoCalls).toBe(1);
		expect(first?.repo).toBe("/repo");
		expect(second?.startedAt).toBe(first?.startedAt as number);
		expect((second?.lastActivityAt ?? 0) > (first?.lastActivityAt ?? 0)).toBe(true);
	});

	test("--after stores a deps row, may name a done item, and a failed add leaves next_seq", () => {
		addItem(db, ctx(), { text: "A" });
		markDone(db, ctx(), "1");
		const b = addItem(db, ctx(), { text: "B", after: ["1"] });
		expect(b.after).toEqual([1]);
		expect(() => addItem(db, ctx(), { text: "C", after: ["9"] })).toThrow("add: no item 9 in this session");
		expect(readSession(db, "s1")?.nextSeq).toBe(3);
	});

	test("add, done and status append one event each; ask, answer, pin and unpin append none", () => {
		addItem(db, ctx(), { text: "A" });
		setStatus(db, ctx(), "1", "running");
		setAsk(db, ctx(), "1", { action: "do it", reply: "go", blocking: true });
		answerAsk(db, ctx(), "1");
		setPinned(db, ctx(), "1", true);
		setPinned(db, ctx(), "1", false);
		markDone(db, ctx(), "1");
		expect(events().map((e) => e.kind)).toEqual(["add", "running", "done"]);
		expect(events()[0]?.text).toBe("A");
	});

	test("done on a done item changes nothing and adds no event", () => {
		addItem(db, ctx(), { text: "A" });
		const first = markDone(db, ctx(), "1");
		const again = markDone(db, ctx(), "1");
		expect(again.doneAt).toBe(first.doneAt);
		expect(events().filter((e) => e.kind === "done")).toHaveLength(1);
	});

	test("status queued on a done item reopens it with done_at null at its id position", () => {
		addItem(db, ctx(), { text: "A" });
		addItem(db, ctx(), { text: "B" });
		markDone(db, ctx(), "1");
		const reopened = setStatus(db, ctx(), "1", "queued");
		expect(reopened.doneAt).toBeNull();
		expect(listItems(db, "s1").filter((i) => i.status !== "done").map((i) => i.seq)).toEqual([1, 2]);
	});

	test("a legacy ask clears on a status change; an ask with a reply word survives", () => {
		addItem(db, ctx(), { text: "A", ask: { action: "A", reply: null, blocking: true } });
		addItem(db, ctx(), { text: "B", ask: { action: "Reload", reply: "go", blocking: true } });
		expect(setStatus(db, ctx(), "1", "running").ask).toBeNull();
		expect(setStatus(db, ctx(), "2", "running").ask?.reply).toBe("go");
	});

	test("done clears an open ask and frees its reply word", () => {
		addItem(db, ctx(), { text: "A", ask: { action: "x", reply: "go", blocking: true } });
		expect(markDone(db, ctx(), "1").ask).toBeNull();
		expect(() => addItem(db, ctx(), { text: "B", ask: { action: "y", reply: "go", blocking: false } })).not.toThrow();
	});

	test("a reply word clash fails with the open ask id and adds nothing", () => {
		addItem(db, ctx(), { text: "A", ask: { action: "x", reply: "go", blocking: true } });
		expect(() => addItem(db, ctx(), { text: "B", ask: { action: "y", reply: "go", blocking: false } })).toThrow(
			'add: reply word "go" is already used by open ask 1',
		);
		expect(listItems(db, "s1")).toHaveLength(1);
	});

	test("ask replaces an open ask and fails on a done item", () => {
		addItem(db, ctx(), { text: "A" });
		setAsk(db, ctx(), "1", { action: "first", reply: "a", blocking: false });
		const replaced = setAsk(db, ctx(), "1", { action: "second", reply: "b", blocking: true });
		expect(replaced.ask).toMatchObject({ action: "second", reply: "b", blocking: true });
		markDone(db, ctx(), "1");
		expect(() => setAsk(db, ctx(), "1", { action: "x", reply: "c", blocking: false })).toThrow("ask: item 1 is done");
	});

	test("answer fails on an item with no open ask", () => {
		addItem(db, ctx(), { text: "A" });
		expect(() => answerAsk(db, ctx(), "1")).toThrow("answer: item 1 has no open ask");
	});

	test("legacy status blocked-user sets an ask, keeps the status, and only flips blocking on an open ask", () => {
		addItem(db, ctx(), { text: "A" });
		setStatus(db, ctx(), "1", "running");
		const asked = setLegacyAsk(db, ctx(), "1", true);
		expect(asked.status).toBe("running");
		expect(legacyStatus(asked)).toBe("blocked-user");
		const flipped = setLegacyAsk(db, ctx(), "1", false);
		expect(flipped.ask?.action).toBe("A");
		expect(legacyStatus(flipped)).toBe("needs-user");
	});

	test("legacy status on a done item reopens it as queued and sets the ask", () => {
		addItem(db, ctx(), { text: "A" });
		markDone(db, ctx(), "1");
		const item = setLegacyAsk(db, ctx(), "1", true);
		expect(item.status).toBe("queued");
		expect(legacyStatus(item)).toBe("blocked-user");
	});

	test("done with requireSession fails for an unknown session and makes no row", () => {
		expect(() => markDone(db, ctx("nope"), "1", { requireSession: true })).toThrow('done: no session "nope" in the ledger');
		expect(readSession(db, "nope")).toBeNull();
	});

	test("two sessions keep their own ids and items", () => {
		addItem(db, ctx("s1"), { text: "A" });
		addItem(db, ctx("s2"), { text: "B" });
		expect(listItems(db, "s1").map((i) => i.text)).toEqual(["A"]);
		expect(listItems(db, "s2").map((i) => [i.seq, i.text])).toEqual([[1, "B"]]);
	});
});
