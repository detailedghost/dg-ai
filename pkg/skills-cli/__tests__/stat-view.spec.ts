import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobState } from "../src/bg/records";
import { addItem, answerAsk, markDone, markSeen, readSession, type WriteContext } from "../src/stat/ledger";
import { openLedger } from "../src/stat/ledger-db";
import { renderEmoji } from "../src/stat/render-emoji";
import { assembleView } from "../src/stat/view";

const savedTz = process.env.TZ;
let dir: string;
let db: Database;
const HOUR = 60 * 60 * 1000;
const BASE = Date.UTC(2026, 11, 8, 9, 0);

const ctx = (sessionId: string, now: number, repo = "/repo"): WriteContext => ({ sessionId, now, repo: () => repo });
const view = (sessionId: string, now: number, jobs: JobState[] = []) => assembleView(db, sessionId, now, jobs, () => "/repo");

beforeEach(() => {
	process.env.TZ = "UTC";
	dir = mkdtempSync(join(tmpdir(), "stat-view-"));
	db = openLedger("write", join(dir, "stat.db"));
});
afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
	if (savedTz === undefined) delete process.env.TZ;
	else process.env.TZ = savedTz;
});

function job(id: string, state: JobState["state"], startedAt: number, command = "sleep 30"): JobState {
	return { id, command, cwd: "/repo", startedAt: new Date(startedAt).toISOString(), logFile: "", statusFile: "", pidFile: "", launcherPid: 2, kind: "shell", state, exitCode: null, pendingUpdate: null, drainOutput: null };
}

describe("assembleView", () => {
	test("every open item lands in exactly one block and asks win over status", () => {
		addItem(db, ctx("s1", BASE), { text: "must", ask: { action: "do it", reply: "go", blocking: true }, status: "running" });
		addItem(db, ctx("s1", BASE), { text: "can", ask: { action: "maybe", reply: null, blocking: false }, status: "parked" });
		addItem(db, ctx("s1", BASE), { text: "queued" });
		addItem(db, ctx("s1", BASE), { text: "parked", status: "parked" });
		addItem(db, ctx("s1", BASE), { text: "failed", status: "failed" });
		addItem(db, ctx("s1", BASE), { text: "running", status: "running" });
		addItem(db, ctx("s1", BASE), { text: "done" });
		markDone(db, ctx("s1", BASE), "7");
		const v = view("s1", BASE + HOUR);
		const ids = [v.must, v.can, v.next, v.stuck].flatMap((rows) => rows.map((r) => r.id));
		const running = v.running.flatMap((r) => (r.source === "item" ? [r.id] : []));
		expect([...ids, ...running].sort()).toEqual([1, 2, 3, 4, 5, 6]);
		expect(v.must.map((r) => r.id)).toEqual([1]);
		expect(v.can.map((r) => r.id)).toEqual([2]);
		expect(v.next.map((r) => r.id)).toEqual([3]);
		expect(v.stuck.map((r) => r.id)).toEqual([4, 5]);
		expect(running).toEqual([6]);
	});

	test("a legacy ask with no reply word prints no reply and is not in the Reply line", () => {
		addItem(db, ctx("s1", BASE), { text: "Approve it", ask: { action: "Approve it", reply: null, blocking: true } });
		const out = renderEmoji(view("s1", BASE + 5 * 60_000), BASE + 5 * 60_000);
		expect(out).toContain("  1 👉 Approve it\n        waiting 5 m\n");
		expect(out).toContain("Full day: dg stat log");
		expect(out).not.toContain("Reply:");
	});

	test("no STUCK heading without parked or failed items", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		expect(renderEmoji(view("s1", BASE), BASE)).not.toContain("STUCK");
	});

	test("first view: no you last looked part and SINCE (never); a second view after markSeen has no SINCE", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		const first = renderEmoji(view("s1", BASE + 60_000), BASE + 60_000);
		expect(first.split("\n")[0]).toBe("This session · repo · started 09:00");
		expect(first).toContain("SINCE YOU LAST LOOKED (never)");
		markSeen(db, "s1", BASE + 60_000);
		const second = renderEmoji(view("s1", BASE + 2 * 60_000), BASE + 2 * 60_000);
		expect(second).not.toContain("SINCE");
		expect(second.split("\n")[0]).toBe("This session · repo · started 09:00 · you last looked 09:01");
	});

	test("an event at last_seen_at is not shown and a later one is", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		markSeen(db, "s1", BASE);
		expect(view("s1", BASE).since.rows).toEqual([]);
		markDone(db, ctx("s1", BASE + 1), "1");
		expect(view("s1", BASE + 2).since.rows.map((r) => r.kind)).toEqual(["done"]);
	});

	test("14 new events print ...and 4 earlier and the newest 10", () => {
		for (let i = 1; i <= 14; i++) addItem(db, ctx("s1", BASE + i * 1000), { text: `item ${i}` });
		const v = view("s1", BASE + HOUR);
		expect(v.since.hidden).toBe(4);
		expect(v.since.rows.map((r) => r.seq)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
		expect(renderEmoji(v, BASE + HOUR)).toContain("SINCE YOU LAST LOOKED (never)\n  ...and 4 earlier\n  09:00 ➕ 5 item 5");
	});

	test("a session with every item done and seen prints the header, one empty line and the log hint", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		markDone(db, ctx("s1", BASE), "1");
		markSeen(db, "s1", BASE);
		expect(renderEmoji(view("s1", BASE + 60_000), BASE + 60_000)).toBe(
			"This session · repo · started 09:00 · you last looked 09:00\n\nFull day: dg stat log\n",
		);
	});

	test("a session started on an earlier date prints the date", () => {
		addItem(db, ctx("s1", BASE - 24 * HOUR), { text: "A" });
		expect(renderEmoji(view("s1", BASE), BASE).split("\n")[0]).toBe("This session · repo · started 2026-12-07 09:00");
	});

	test("only running bg jobs of the given list show, oldest first, on one row", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		const jobs = [job("new", "running", BASE + 2 * 60_000, "echo a\necho b"), job("old", "running", BASE + 60_000), job("gone", "done", BASE)];
		const v = view("s1", BASE + 10 * 60_000, jobs);
		expect(v.running.map((r) => r.id)).toEqual(["old", "new"]);
		const out = renderEmoji(v, BASE + 10 * 60_000);
		expect(out).toContain("  bg 🔄    bg        sleep 30 · 9 m\n  bg 🔄    bg        echo a echo b · 8 m\n");
	});

	test("older sessions: blocking asks of the same repo and earlier start count; others do not", () => {
		addItem(db, ctx("old", BASE), { text: "a", ask: { action: "a", reply: "x", blocking: true } });
		addItem(db, ctx("old", BASE), { text: "b", ask: { action: "b", reply: "y", blocking: true } });
		addItem(db, ctx("old", BASE), { text: "c", ask: { action: "c", reply: "z", blocking: false } });
		addItem(db, ctx("elsewhere", BASE, "/other"), { text: "d", ask: { action: "d", reply: "q", blocking: true } });
		addItem(db, ctx("s1", BASE + HOUR), { text: "mine" });
		addItem(db, ctx("newer", BASE + 2 * HOUR), { text: "e", ask: { action: "e", reply: "w", blocking: true } });
		const v = view("s1", BASE + 3 * HOUR);
		expect(v.olderAsks).toEqual({ count: 2, sessionId: "old" });
		expect(renderEmoji(v, BASE + 3 * HOUR).trimEnd().split("\n").at(-1)).toBe(
			"Older sessions in this repo: 2 open ask(s) you must act on · dg stat checklist --session old · close with dg stat answer <ask id> --session old",
		);
		answerAsk(db, ctx("old", BASE + 3 * HOUR), "1");
		answerAsk(db, ctx("old", BASE + 3 * HOUR), "2");
		expect(view("s1", BASE + 3 * HOUR).olderAsks.count).toBe(0);
	});

	test("a new session with no row still sees the older line under No checklist yet", () => {
		addItem(db, ctx("old", BASE), { text: "a", ask: { action: "a", reply: "x", blocking: true } });
		const out = renderEmoji(view("fresh", BASE + HOUR), BASE + HOUR);
		expect(out).toBe(
			'No checklist yet. Add one with: dg stat add "<text>"\nOlder sessions in this repo: 1 open ask(s) you must act on · dg stat checklist --session old · close with dg stat answer <ask id> --session old\n',
		);
	});

	test("assembleView runs a fixed number of queries whatever the size", () => {
		const count = (n: number, session: string) => {
			for (let i = 0; i < n; i++) addItem(db, ctx(session, BASE), { text: `x${i}`, after: i > 0 ? [String(i)] : [] });
			let queries = 0;
			const original = db.query.bind(db);
			(db as unknown as { query: typeof db.query }).query = ((sql: string) => {
				queries++;
				return original(sql);
			}) as typeof db.query;
			view(session, BASE + HOUR);
			(db as unknown as { query: typeof db.query }).query = original;
			return queries;
		};
		expect(count(2, "small")).toBe(count(40, "big"));
	});

	test("a default view does not change last_activity_at", () => {
		addItem(db, ctx("s1", BASE), { text: "A" });
		const before = readSession(db, "s1")?.lastActivityAt;
		markSeen(db, "s1", BASE + HOUR);
		expect(readSession(db, "s1")?.lastActivityAt).toBe(before as number);
	});

	test("view.ts imports bg/records.ts and nothing from bg/jobs.ts or proxy", () => {
		const source = readFileSync(join(import.meta.dir, "../src/stat/view.ts"), "utf8");
		expect(source).toContain('from "../bg/records"');
		expect(source).not.toMatch(/bg\/jobs|\/proxy\//);
	});
});
