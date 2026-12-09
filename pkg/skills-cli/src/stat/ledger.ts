import type { Database } from "bun:sqlite";
import { withWrite } from "./ledger-db";
import { type Item, type ItemKind, type ItemStatus, sanitizeText, type Session } from "./model";
import { resolveRef } from "./resolve-ref";

export interface WriteContext {
	sessionId: string;
	now: number;
	repo: () => string;
}

export interface AskInput {
	action: string;
	reply: string | null;
	blocking: boolean;
}

export interface AddInput {
	text: string;
	kind?: ItemKind;
	ref?: string;
	eta?: string;
	status?: ItemStatus;
	ask?: AskInput;
	after?: string[];
}

type SessionRow = {
	id: string;
	repo: string;
	started_at: number;
	last_activity_at: number;
	last_seen_at: number | null;
	next_seq: number;
};

type ItemRow = {
	id: number;
	session_id: string;
	seq: number;
	kind: ItemKind;
	text: string;
	status: ItemStatus;
	status_at: number;
	eta: string | null;
	ref: string | null;
	ask_action: string | null;
	ask_reply: string | null;
	ask_blocking: number;
	ask_at: number | null;
	pinned: number;
	created_at: number;
	updated_at: number;
	done_at: number | null;
};

function toSession(row: SessionRow): Session {
	return {
		id: row.id,
		repo: row.repo,
		startedAt: row.started_at,
		lastActivityAt: row.last_activity_at,
		lastSeenAt: row.last_seen_at,
		nextSeq: row.next_seq,
	};
}

export function readSession(db: Database, id: string): Session | null {
	const row = db.query("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | null;
	return row ? toSession(row) : null;
}

export function listItems(db: Database, sessionId: string): Item[] {
	const rows = db
		.query("SELECT * FROM items WHERE session_id = ? ORDER BY seq")
		.all(sessionId) as ItemRow[];
	const deps = db
		.query(
			"SELECT d.item_id AS item_id, a.seq AS seq FROM deps d JOIN items a ON a.id = d.after_id JOIN items i ON i.id = d.item_id WHERE i.session_id = ? ORDER BY a.seq",
		)
		.all(sessionId) as { item_id: number; seq: number }[];
	const after = new Map<number, number[]>();
	for (const dep of deps) after.set(dep.item_id, [...(after.get(dep.item_id) ?? []), dep.seq]);
	return rows.map((row) => ({
		id: row.id,
		sessionId: row.session_id,
		seq: row.seq,
		kind: row.kind,
		text: row.text,
		status: row.status,
		statusAt: row.status_at,
		eta: row.eta,
		ref: row.ref,
		ask:
			row.ask_action === null
				? null
				: {
						action: row.ask_action,
						reply: row.ask_reply,
						blocking: row.ask_blocking === 1,
						at: row.ask_at,
					},
		pinned: row.pinned === 1,
		after: after.get(row.id) ?? [],
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		doneAt: row.done_at,
	}));
}

function touchSession(db: Database, ctx: WriteContext): Session {
	const existing = readSession(db, ctx.sessionId);
	if (existing) {
		db.query("UPDATE sessions SET last_activity_at = ? WHERE id = ?").run(ctx.now, ctx.sessionId);
		return { ...existing, lastActivityAt: ctx.now };
	}
	db.query(
		"INSERT INTO sessions (id, repo, started_at, last_activity_at) VALUES (?, ?, ?, ?)",
	).run(ctx.sessionId, ctx.repo(), ctx.now, ctx.now);
	return readSession(db, ctx.sessionId) as Session;
}

function requireSession(db: Database, verb: string, ctx: WriteContext): void {
	if (!readSession(db, ctx.sessionId)) {
		throw new Error(`${verb}: no session "${ctx.sessionId}" in the ledger`);
	}
	db.query("UPDATE sessions SET last_activity_at = ? WHERE id = ?").run(ctx.now, ctx.sessionId);
}

function appendEvent(db: Database, ctx: WriteContext, kind: string, item: { seq: number; text: string }): void {
	db.query("INSERT INTO events (session_id, at, kind, seq, text) VALUES (?, ?, ?, ?, ?)").run(
		ctx.sessionId,
		ctx.now,
		kind,
		item.seq,
		item.text,
	);
}

function checkReply(db: Database, verb: string, sessionId: string, reply: string | null, selfId: number | null): void {
	if (reply === null) return;
	const clash = db
		.query(
			"SELECT seq FROM items WHERE session_id = ? AND ask_reply = ? AND status <> 'done' AND id IS NOT ?",
		)
		.get(sessionId, reply, selfId) as { seq: number } | null;
	if (clash) {
		throw new Error(`${verb}: reply word "${reply}" is already used by open ask ${clash.seq}`);
	}
}

function find(db: Database, verb: string, ctx: WriteContext, ref: string): Item {
	return resolveRef(verb, ref, listItems(db, ctx.sessionId));
}

function reread(db: Database, sessionId: string, id: number): Item {
	return listItems(db, sessionId).find((item) => item.id === id) as Item;
}

export function addItem(db: Database, ctx: WriteContext, input: AddInput): Item {
	return withWrite(db, () => {
		const session = touchSession(db, ctx);
		const items = listItems(db, ctx.sessionId);
		const afterIds = (input.after ?? []).map((ref) => resolveRef("add", ref, items).id);
		checkReply(db, "add", ctx.sessionId, input.ask?.reply ?? null, null);
		const text = sanitizeText(input.text);
		const seq = session.nextSeq;
		db.query("UPDATE sessions SET next_seq = ? WHERE id = ?").run(seq + 1, ctx.sessionId);
		const result = db
			.query(
				`INSERT INTO items (session_id, seq, kind, text, status, status_at, eta, ref,
					ask_action, ask_reply, ask_blocking, ask_at, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				ctx.sessionId,
				seq,
				input.kind ?? "task",
				text,
				input.status ?? "queued",
				ctx.now,
				input.eta ?? null,
				input.ref ?? null,
				input.ask?.action ?? null,
				input.ask?.reply ?? null,
				input.ask?.blocking ? 1 : 0,
				input.ask ? ctx.now : null,
				ctx.now,
				ctx.now,
			);
		const id = Number(result.lastInsertRowid);
		for (const afterId of new Set(afterIds)) {
			db.query("INSERT INTO deps (item_id, after_id) VALUES (?, ?)").run(id, afterId);
		}
		appendEvent(db, ctx, "add", { seq, text });
		return reread(db, ctx.sessionId, id);
	});
}

const CLEAR_ASK = "ask_action = NULL, ask_reply = NULL, ask_blocking = 0, ask_at = NULL";

export function markDone(
	db: Database,
	ctx: WriteContext,
	ref: string,
	opts: { requireSession?: boolean } = {},
): Item {
	return withWrite(db, () => {
		if (opts.requireSession) requireSession(db, "done", ctx);
		else touchSession(db, ctx);
		const item = find(db, "done", ctx, ref);
		if (item.status === "done") return item;
		db.query(
			`UPDATE items SET status = 'done', status_at = ?, done_at = ?, updated_at = ?, ${CLEAR_ASK} WHERE id = ?`,
		).run(ctx.now, ctx.now, ctx.now, item.id);
		appendEvent(db, ctx, "done", item);
		return reread(db, ctx.sessionId, item.id);
	});
}

export function setStatus(
	db: Database,
	ctx: WriteContext,
	ref: string,
	status: ItemStatus,
	eta?: string,
): Item {
	if (status === "done") return markDone(db, ctx, ref);
	return withWrite(db, () => {
		touchSession(db, ctx);
		const item = find(db, "status", ctx, ref);
		const sets = ["status = ?", "status_at = ?", "done_at = NULL", "updated_at = ?"];
		const params: (string | number)[] = [status, ctx.now, ctx.now];
		if (eta !== undefined) {
			sets.push("eta = ?");
			params.push(eta);
		}
		if (item.ask !== null && item.ask.reply === null) sets.push(CLEAR_ASK);
		db.query(`UPDATE items SET ${sets.join(", ")} WHERE id = ?`).run(...params, item.id);
		appendEvent(db, ctx, status, item);
		return reread(db, ctx.sessionId, item.id);
	});
}

export function setAsk(db: Database, ctx: WriteContext, ref: string, ask: AskInput): Item {
	return withWrite(db, () => {
		touchSession(db, ctx);
		const item = find(db, "ask", ctx, ref);
		if (item.status === "done") throw new Error(`ask: item ${item.seq} is done`);
		checkReply(db, "ask", ctx.sessionId, ask.reply, item.id);
		db.query(
			"UPDATE items SET ask_action = ?, ask_reply = ?, ask_blocking = ?, ask_at = ?, updated_at = ? WHERE id = ?",
		).run(ask.action, ask.reply, ask.blocking ? 1 : 0, ctx.now, ctx.now, item.id);
		return reread(db, ctx.sessionId, item.id);
	});
}

export function setLegacyAsk(db: Database, ctx: WriteContext, ref: string, blocking: boolean): Item {
	return withWrite(db, () => {
		touchSession(db, ctx);
		const item = find(db, "status", ctx, ref);
		if (item.status === "done") {
			db.query(
				"UPDATE items SET status = 'queued', status_at = ?, done_at = NULL, updated_at = ? WHERE id = ?",
			).run(ctx.now, ctx.now, item.id);
			appendEvent(db, ctx, "queued", item);
		}
		if (item.ask && item.status !== "done") {
			db.query("UPDATE items SET ask_blocking = ?, updated_at = ? WHERE id = ?").run(
				blocking ? 1 : 0,
				ctx.now,
				item.id,
			);
		} else {
			db.query(
				"UPDATE items SET ask_action = ?, ask_reply = NULL, ask_blocking = ?, ask_at = ?, updated_at = ? WHERE id = ?",
			).run(item.text, blocking ? 1 : 0, ctx.now, ctx.now, item.id);
		}
		return reread(db, ctx.sessionId, item.id);
	});
}

export function answerAsk(
	db: Database,
	ctx: WriteContext,
	ref: string,
	opts: { requireSession?: boolean } = {},
): Item {
	return withWrite(db, () => {
		if (opts.requireSession) requireSession(db, "answer", ctx);
		else touchSession(db, ctx);
		const item = find(db, "answer", ctx, ref);
		if (item.ask === null || item.status === "done") {
			throw new Error(`answer: item ${item.seq} has no open ask`);
		}
		db.query(`UPDATE items SET ${CLEAR_ASK}, updated_at = ? WHERE id = ?`).run(ctx.now, item.id);
		return reread(db, ctx.sessionId, item.id);
	});
}

export function setPinned(db: Database, ctx: WriteContext, ref: string, pinned: boolean): Item {
	return withWrite(db, () => {
		touchSession(db, ctx);
		const item = find(db, pinned ? "pin" : "unpin", ctx, ref);
		db.query("UPDATE items SET pinned = ?, updated_at = ? WHERE id = ?").run(pinned ? 1 : 0, ctx.now, item.id);
		return reread(db, ctx.sessionId, item.id);
	});
}

export function markSeen(db: Database, sessionId: string, now: number): void {
	try {
		db.query("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, sessionId);
	} catch {}
}
