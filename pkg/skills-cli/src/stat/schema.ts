import type { MigrationStep } from "@dg/common/node";

export const SCHEMA_STEPS: MigrationStep[] = [
	{
		version: 1,
		run: (db) => {
			db.run(`CREATE TABLE sessions (
				id TEXT PRIMARY KEY,
				repo TEXT NOT NULL,
				started_at INTEGER NOT NULL,
				last_activity_at INTEGER NOT NULL,
				last_seen_at INTEGER,
				next_seq INTEGER NOT NULL DEFAULT 1
			) STRICT`);
			db.run(`CREATE TABLE items (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
				seq INTEGER NOT NULL,
				kind TEXT NOT NULL CHECK (kind IN ('task', 'agent', 'workflow')),
				text TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'parked', 'failed', 'done')),
				status_at INTEGER NOT NULL,
				eta TEXT,
				ref TEXT,
				ask_action TEXT,
				ask_reply TEXT,
				ask_blocking INTEGER NOT NULL DEFAULT 0,
				ask_at INTEGER,
				pinned INTEGER NOT NULL DEFAULT 0,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				done_at INTEGER,
				UNIQUE (session_id, seq)
			) STRICT`);
			db.run(`CREATE TABLE deps (
				item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
				after_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
				PRIMARY KEY (item_id, after_id)
			) STRICT`);
			db.run(`CREATE TABLE events (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
				at INTEGER NOT NULL,
				kind TEXT NOT NULL,
				seq INTEGER,
				text TEXT NOT NULL
			) STRICT`);
			db.run(
				"CREATE UNIQUE INDEX items_open_reply ON items(session_id, ask_reply) WHERE ask_reply IS NOT NULL AND status <> 'done'",
			);
			db.run("CREATE INDEX events_session_at ON events(session_id, at)");
			db.run("CREATE INDEX sessions_repo_started ON sessions(repo, started_at)");
			db.run("CREATE INDEX deps_after ON deps(after_id)");
		},
	},
];
