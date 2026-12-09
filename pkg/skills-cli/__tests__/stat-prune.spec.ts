import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addItem, listItems, markDone } from "../src/stat/ledger";
import { openLedger } from "../src/stat/ledger-db";
import { PRUNE_AGE_MS, pruneLedger, pruneLine } from "../src/stat/ledger-prune";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
let dir: string;
let db: Database;

const at = (sessionId: string, now: number) => ({ sessionId, now, repo: () => "/repo" });
const count = (table: string) => (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "stat-prune-"));
	db = openLedger("write", join(dir, "stat.db"));
});
afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("pruneLedger", () => {
	test("the age is 30 days", () => {
		expect(PRUNE_AGE_MS).toBe(30 * DAY);
	});

	test("deletes a session idle 31 days and keeps one idle 29 days", () => {
		addItem(db, at("old", NOW - 31 * DAY), { text: "A" });
		addItem(db, at("new", NOW - 29 * DAY), { text: "B" });
		const counts = pruneLedger(db, NOW);
		expect(counts).toEqual({ sessions: 1, events: 0, items: 0 });
		expect((db.query("SELECT id FROM sessions").all() as { id: string }[]).map((r) => r.id)).toEqual(["new"]);
	});

	test("in a kept session deletes an old done item and old event and keeps an old open item", () => {
		addItem(db, at("s1", NOW - 31 * DAY), { text: "open" });
		addItem(db, at("s1", NOW - 31 * DAY), { text: "finished" });
		markDone(db, at("s1", NOW - 31 * DAY), "2");
		addItem(db, at("s1", NOW), { text: "fresh" });
		const counts = pruneLedger(db, NOW);
		expect(counts).toEqual({ sessions: 0, events: 3, items: 1 });
		expect(listItems(db, "s1").map((i) => i.text)).toEqual(["open", "fresh"]);
	});

	test("dry run reports the same counts and deletes nothing", () => {
		addItem(db, at("old", NOW - 31 * DAY), { text: "A" });
		const before = count("events");
		expect(pruneLedger(db, NOW, true)).toEqual({ sessions: 1, events: 0, items: 0 });
		expect(count("sessions")).toBe(1);
		expect(count("events")).toBe(before);
	});

	test("pruneLine wording", () => {
		expect(pruneLine({ sessions: 1, events: 2, items: 3 }, false)).toBe("stat prune: removed 1 session(s), 2 event(s), 3 item(s)");
		expect(pruneLine({ sessions: 0, events: 0, items: 0 }, true)).toBe("stat prune: would remove 0 session(s), 0 event(s), 0 item(s)");
	});
});
