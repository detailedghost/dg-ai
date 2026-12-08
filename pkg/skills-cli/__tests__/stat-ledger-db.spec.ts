import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForwardOnlyVersionError } from "@dg/common/node";
import { ledgerPath, openLedger, withWrite } from "../src/stat/ledger-db";

let dir: string;
let path: string;
let savedState: string | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "stat-ledger-"));
	path = join(dir, "stat.db");
	savedState = process.env["AI_STATE_DIR"];
});
afterEach(() => {
	if (savedState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedState;
	rmSync(dir, { recursive: true, force: true });
});

const now = 1_700_000_000_000;

function seedSession(db: Database, id: string): void {
	db.query(
		"INSERT INTO sessions (id, repo, started_at, last_activity_at) VALUES (?, '/repo', ?, ?)",
	).run(id, now, now);
}

function seedItem(db: Database, session: string, seq: number, extra: Record<string, unknown> = {}): number {
	const row = {
		kind: "task",
		status: "queued",
		ask_reply: null,
		...extra,
	};
	const result = db
		.query(
			"INSERT INTO items (session_id, seq, kind, text, status, status_at, ask_reply, created_at, updated_at) VALUES (?, ?, ?, 'text', ?, ?, ?, ?, ?)",
		)
		.run(session, seq, row.kind as string, row.status as string, now, row.ask_reply as string | null, now, now);
	return Number(result.lastInsertRowid);
}

const names = (db: Database, type: string) =>
	(db.query("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type) as { name: string }[]).map((r) => r.name);

describe("ledger-db", () => {
	test("ledgerPath is stat/stat.db under the state root with no project bucket", () => {
		process.env["AI_STATE_DIR"] = dir;
		expect(ledgerPath()).toBe(join(dir, "stat", "stat.db"));
	});

	test("a write open creates the four tables and four indexes at user_version 1", () => {
		const db = openLedger("write", path);
		expect(names(db, "table")).toEqual(["deps", "events", "items", "sessions"]);
		expect(names(db, "index")).toEqual([
			"deps_after",
			"events_session_at",
			"items_open_reply",
			"sessions_repo_started",
		]);
		expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(1);
		db.close();
	});

	test("a second write open runs no step and keeps rows", () => {
		const first = openLedger("write", path);
		seedSession(first, "s1");
		first.close();
		const second = openLedger("write", path);
		expect((second.query("SELECT count(*) AS n FROM sessions").get() as { n: number }).n).toBe(1);
		second.close();
	});

	test("a handle has busy_timeout 5000 and foreign_keys 1", () => {
		const db = openLedger("write", path);
		expect(Object.values(db.query("PRAGMA busy_timeout").get() as object)[0]).toBe(5000);
		expect((db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
		db.close();
	});

	test("a read open of a missing file returns null and creates no file", () => {
		expect(openLedger("read", path)).toBeNull();
		expect(existsSync(path)).toBe(false);
	});

	test("a read open of an existing file opens it", () => {
		openLedger("write", path).close();
		const db = openLedger("read", path);
		expect(db).not.toBeNull();
		db?.close();
	});

	test("withWrite commits on return and rolls back when fn throws", () => {
		const db = openLedger("write", path);
		expect(withWrite(db, () => { seedSession(db, "kept"); return 7; })).toBe(7);
		expect(() => withWrite(db, () => { seedSession(db, "lost"); throw new Error("boom"); })).toThrow("boom");
		expect((db.query("SELECT id FROM sessions").all() as { id: string }[]).map((r) => r.id)).toEqual(["kept"]);
		db.close();
	});

	test("the reply index rejects a second open item with the same reply in one session", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		seedItem(db, "s1", 1, { ask_reply: "go" });
		expect(() => seedItem(db, "s1", 2, { ask_reply: "go" })).toThrow();
		db.close();
	});

	test("the reply index allows the word in two sessions, many NULLs, and again after done", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		seedSession(db, "s2");
		seedItem(db, "s1", 1, { ask_reply: "go" });
		seedItem(db, "s2", 1, { ask_reply: "go" });
		seedItem(db, "s1", 2);
		seedItem(db, "s1", 3);
		db.query("UPDATE items SET status = 'done' WHERE session_id = 's1' AND seq = 1").run();
		expect(() => seedItem(db, "s1", 4, { ask_reply: "go" })).not.toThrow();
		db.close();
	});

	test("deleting a session removes its items, deps and events", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		const a = seedItem(db, "s1", 1);
		const b = seedItem(db, "s1", 2);
		db.query("INSERT INTO deps (item_id, after_id) VALUES (?, ?)").run(b, a);
		db.query("INSERT INTO events (session_id, at, kind, seq, text) VALUES ('s1', ?, 'added', 1, 'text')").run(now);
		db.query("DELETE FROM sessions WHERE id = 's1'").run();
		for (const table of ["items", "deps", "events"]) {
			expect((db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
		}
		db.close();
	});

	test("deleting an item removes its deps rows and keeps its events", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		const a = seedItem(db, "s1", 1);
		const b = seedItem(db, "s1", 2);
		db.query("INSERT INTO deps (item_id, after_id) VALUES (?, ?)").run(b, a);
		db.query("INSERT INTO events (session_id, at, kind, seq, text) VALUES ('s1', ?, 'added', 1, 'text')").run(now);
		db.query("DELETE FROM items WHERE id = ?").run(a);
		expect((db.query("SELECT count(*) AS n FROM deps").get() as { n: number }).n).toBe(0);
		expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(1);
		db.close();
	});

	test("a second item with the same session_id and seq fails", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		seedItem(db, "s1", 1);
		expect(() => seedItem(db, "s1", 1)).toThrow();
		db.close();
	});

	test("kind bug and status blocked-user fail the CHECK constraints", () => {
		const db = openLedger("write", path);
		seedSession(db, "s1");
		expect(() => seedItem(db, "s1", 1, { kind: "bug" })).toThrow();
		expect(() => seedItem(db, "s1", 2, { status: "blocked-user" })).toThrow();
		db.close();
	});

	test("user_version 99 throws ForwardOnlyVersionError in both modes and stays 99", () => {
		const raw = new Database(path, { create: true });
		raw.run("PRAGMA user_version = 99");
		raw.close();
		expect(() => openLedger("write", path)).toThrow(ForwardOnlyVersionError);
		expect(() => openLedger("read", path)).toThrow(ForwardOnlyVersionError);
		const check = new Database(path);
		expect((check.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(99);
		check.close();
	});

	test.skipIf(process.platform === "win32")("files are mode 0600 and the stat directory 0700", () => {
		process.env["AI_STATE_DIR"] = dir;
		const target = ledgerPath();
		const db = openLedger("write", target);
		seedSession(db, "s1");
		for (const suffix of ["", "-wal", "-shm"]) {
			const file = target + suffix;
			if (existsSync(file)) expect(statSync(file).mode & 0o777).toBe(0o600);
		}
		expect(statSync(join(dir, "stat")).mode & 0o777).toBe(0o700);
		db.close();
	});
});
