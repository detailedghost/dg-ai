import type { Database } from "bun:sqlite";
import { withWrite } from "./ledger-db";

export const PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface PruneCounts {
	sessions: number;
	events: number;
	items: number;
}

const count = (db: Database, sql: string, cutoff: number): number =>
	(db.query(sql).get(cutoff, cutoff) as { n: number }).n;

const KEPT = "session_id IN (SELECT id FROM sessions WHERE last_activity_at >= ?)";

export function pruneLedger(db: Database, now: number, dryRun = false): PruneCounts {
	const cutoff = now - PRUNE_AGE_MS;
	const measure = (): PruneCounts => ({
		sessions: (db.query("SELECT count(*) AS n FROM sessions WHERE last_activity_at < ?").get(cutoff) as { n: number }).n,
		events: count(db, `SELECT count(*) AS n FROM events WHERE ${KEPT} AND at < ?`, cutoff),
		items: count(db, `SELECT count(*) AS n FROM items WHERE ${KEPT} AND status = 'done' AND done_at < ?`, cutoff),
	});
	if (dryRun) return measure();
	return withWrite(db, () => {
		const counts = measure();
		db.query("DELETE FROM sessions WHERE last_activity_at < ?").run(cutoff);
		db.query("DELETE FROM items WHERE status = 'done' AND done_at < ?").run(cutoff);
		db.query("DELETE FROM events WHERE at < ?").run(cutoff);
		return counts;
	});
}

export function pruneLine(counts: PruneCounts, dryRun: boolean): string {
	const verb = dryRun ? "would remove" : "removed";
	return `stat prune: ${verb} ${counts.sessions} session(s), ${counts.events} event(s), ${counts.items} item(s)`;
}
