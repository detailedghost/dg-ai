import type { Database } from "bun:sqlite";
import type { JobState } from "../bg/records";
import { listItems, readSession } from "./ledger";
import type { Item, ItemKind, ItemStatus } from "./model";

export interface ViewHeader {
	repo: string;
	startedAt: number;
	lastSeenAt: number | null;
}

export interface AskRow {
	id: number;
	action: string;
	reply: string | null;
	askAt: number;
	pinned: boolean;
	unblocks: number[];
}

export interface PlanRow {
	id: number;
	text: string;
	status: ItemStatus;
	pinned: boolean;
	after: number[];
}

export type RunningRow =
	| { source: "item"; id: number; kind: ItemKind; text: string; pinned: boolean; since: number }
	| { source: "bg"; id: string; command: string; since: number };

export interface SinceRow {
	at: number;
	kind: string;
	seq: number | null;
	text: string;
}

export interface LedgerView {
	empty: boolean;
	header: ViewHeader;
	must: AskRow[];
	can: AskRow[];
	next: PlanRow[];
	stuck: PlanRow[];
	running: RunningRow[];
	since: { rows: SinceRow[]; hidden: number };
	replyWords: string[];
	olderAsks: { count: number; sessionId: string | null };
}

export const SINCE_CAP = 10;

const hasOpenAsk = (item: Item) => item.ask !== null && item.status !== "done";

export function readEvents(db: Database, sessionId: string, after: number | null, limit?: number): SinceRow[] {
	const floor = after ?? Number.MIN_SAFE_INTEGER;
	const sql = `SELECT at, kind, seq, text FROM (SELECT id, at, kind, seq, text FROM events WHERE session_id = ? AND at > ? ORDER BY at DESC, id DESC${limit === undefined ? "" : " LIMIT ?"}) ORDER BY at, id`;
	const params: (string | number)[] = [sessionId, floor];
	if (limit !== undefined) params.push(limit);
	return db.query(sql).all(...params) as SinceRow[];
}

function countEvents(db: Database, sessionId: string, after: number | null): number {
	return (
		db
			.query("SELECT count(*) AS n FROM events WHERE session_id = ? AND at > ?")
			.get(sessionId, after ?? Number.MIN_SAFE_INTEGER) as { n: number }
	).n;
}

function olderAsks(db: Database, sessionId: string, repo: string, startedAt: number | null): LedgerView["olderAsks"] {
	const rows = db
		.query(
			`SELECT s.id AS id, s.last_activity_at AS last, count(i.id) AS n
			FROM sessions s JOIN items i ON i.session_id = s.id
			WHERE s.repo = ? AND s.id <> ? AND (? IS NULL OR s.started_at < ?)
				AND i.status <> 'done' AND i.ask_action IS NOT NULL AND i.ask_blocking = 1
			GROUP BY s.id`,
		)
		.all(repo, sessionId, startedAt, startedAt) as { id: string; last: number; n: number }[];
	const count = rows.reduce((sum, row) => sum + row.n, 0);
	const newest = rows.reduce<{ id: string; last: number } | null>(
		(best, row) => (!best || row.last > best.last ? row : best),
		null,
	);
	return { count, sessionId: newest?.id ?? null };
}

export function assembleView(
	db: Database,
	sessionId: string,
	now: number,
	bgJobs: readonly JobState[],
	fallbackRepo: () => string,
): LedgerView {
	const session = readSession(db, sessionId);
	const items = listItems(db, sessionId);
	const open = items.filter((item) => item.status !== "done");
	const openIds = new Set(open.map((item) => item.seq));
	const waitingOn = (seq: number) =>
		open.filter((item) => item.after.includes(seq)).map((item) => item.seq);
	const askRow = (item: Item): AskRow => ({
		id: item.seq,
		action: item.ask?.action ?? item.text,
		reply: item.ask?.reply ?? null,
		askAt: item.ask?.at ?? item.statusAt,
		pinned: item.pinned,
		unblocks: waitingOn(item.seq),
	});
	const planRow = (item: Item): PlanRow => ({
		id: item.seq,
		text: item.text,
		status: item.status,
		pinned: item.pinned,
		after: item.after.filter((seq) => openIds.has(seq)),
	});
	const asked = open.filter(hasOpenAsk);
	const must = asked.filter((item) => item.ask?.blocking).map(askRow);
	const can = asked.filter((item) => !item.ask?.blocking).map(askRow);
	const plain = open.filter((item) => !hasOpenAsk(item));
	const lastSeenAt = session?.lastSeenAt ?? null;
	const running: RunningRow[] = [
		...plain
			.filter((item) => item.status === "running")
			.map((item): RunningRow => ({ source: "item", id: item.seq, kind: item.kind, text: item.text, pinned: item.pinned, since: item.statusAt })),
		...bgJobs
			.filter((job) => job.state === "running")
			.map((job): RunningRow => ({ source: "bg", id: job.id, command: job.command, since: Date.parse(job.startedAt) }))
			.sort((a, b) => a.since - b.since),
	];
	const total = session ? countEvents(db, sessionId, lastSeenAt) : 0;
	const rows = session ? readEvents(db, sessionId, lastSeenAt, SINCE_CAP) : [];
	const repo = session?.repo ?? fallbackRepo();
	const empty = !session || (items.length === 0 && running.length === 0 && total === 0);
	return {
		empty,
		header: { repo, startedAt: session?.startedAt ?? now, lastSeenAt },
		must,
		can,
		next: plain.filter((item) => item.status === "queued").map(planRow),
		stuck: plain.filter((item) => item.status === "parked" || item.status === "failed").map(planRow),
		running,
		since: { rows, hidden: Math.max(0, total - rows.length) },
		replyWords: [...must, ...can].map((row) => row.reply).filter((word): word is string => word !== null),
		olderAsks: olderAsks(db, sessionId, repo, session?.startedAt ?? null),
	};
}
