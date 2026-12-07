import type { Database } from "bun:sqlite";
import type { MigrationStep } from "./sqlite";

function createV1Tables(db: Database): void {
	db.run(`CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		workset TEXT,
		role TEXT,
		created_at TEXT NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE messages (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		role TEXT NOT NULL,
		created_at TEXT NOT NULL,
		body_ciphertext BLOB NOT NULL,
		body_iv BLOB NOT NULL,
		body_tag BLOB NOT NULL,
		attachment_id TEXT,
		claim_id TEXT,
		claimed_at INTEGER,
		delivered_at INTEGER
	) STRICT`);

	db.run(`CREATE TABLE status_events (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		created_at TEXT NOT NULL,
		progress_ciphertext BLOB NOT NULL,
		progress_iv BLOB NOT NULL,
		progress_tag BLOB NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE assets (
		id TEXT PRIMARY KEY,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		created_at TEXT NOT NULL,
		filename_ciphertext BLOB NOT NULL,
		filename_iv BLOB NOT NULL,
		filename_tag BLOB NOT NULL,
		content_type TEXT NOT NULL,
		byte_length INTEGER NOT NULL,
		deleted_at TEXT,
		state TEXT NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE command_invocations (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		created_at TEXT NOT NULL,
		argv_ciphertext BLOB NOT NULL,
		argv_iv BLOB NOT NULL,
		argv_tag BLOB NOT NULL,
		stdout_ciphertext BLOB NOT NULL,
		stdout_iv BLOB NOT NULL,
		stdout_tag BLOB NOT NULL,
		stderr_ciphertext BLOB NOT NULL,
		stderr_iv BLOB NOT NULL,
		stderr_tag BLOB NOT NULL,
		truncated INTEGER NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE crypto_meta (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		format_version INTEGER NOT NULL,
		key_id TEXT NOT NULL,
		key_source TEXT NOT NULL,
		wrapped_data_key BLOB NOT NULL
	) STRICT`);
}

function createV2Additions(db: Database): void {
	db.run(`ALTER TABLE messages ADD COLUMN subagent_name TEXT`);
	db.run(`ALTER TABLE command_invocations ADD COLUMN label TEXT`);
	db.run(`CREATE TABLE command_manifests (
		session_id TEXT PRIMARY KEY REFERENCES sessions(id),
		updated_at TEXT NOT NULL,
		commands_ciphertext BLOB NOT NULL,
		commands_iv BLOB NOT NULL,
		commands_tag BLOB NOT NULL,
		subagents_ciphertext BLOB NOT NULL,
		subagents_iv BLOB NOT NULL,
		subagents_tag BLOB NOT NULL
	) STRICT`);
}

function createV3AssetStateCheck(db: Database): void {
	db.run(`CREATE TABLE assets_v3 (
		id TEXT PRIMARY KEY,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		created_at TEXT NOT NULL,
		filename_ciphertext BLOB NOT NULL,
		filename_iv BLOB NOT NULL,
		filename_tag BLOB NOT NULL,
		content_type TEXT NOT NULL,
		byte_length INTEGER NOT NULL,
		deleted_at TEXT,
		state TEXT NOT NULL CHECK (state IN ('active', 'deleted'))
	) STRICT`);
	db.run(`INSERT INTO assets_v3 (
		id, session_id, created_at,
		filename_ciphertext, filename_iv, filename_tag,
		content_type, byte_length, deleted_at, state
	) SELECT
		id, session_id, created_at,
		filename_ciphertext, filename_iv, filename_tag,
		content_type, byte_length, deleted_at,
		CASE WHEN state IN ('active', 'deleted') THEN state ELSE 'deleted' END
	FROM assets`);
	db.run("DROP TABLE assets");
	db.run("ALTER TABLE assets_v3 RENAME TO assets");
}

function createV4Indexes(db: Database): void {
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_messages_pending ON messages(session_id, role, seq) WHERE delivered_at IS NULL",
	);
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages(session_id, seq)",
	);
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_assets_session_state ON assets(session_id, state)",
	);
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_status_events_session ON status_events(session_id, seq)",
	);
}

function createV5AckIndex(db: Database): void {
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_messages_claim_id ON messages(claim_id) WHERE claim_id IS NOT NULL",
	);
}

function createV6AgentMessages(db: Database): void {
	db.run(`CREATE TABLE agent_messages (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		sender_session_id TEXT NOT NULL REFERENCES sessions(id),
		sender_identity TEXT NOT NULL,
		recipient_identity TEXT NOT NULL,
		created_at TEXT NOT NULL,
		body_ciphertext BLOB NOT NULL,
		body_iv BLOB NOT NULL,
		body_tag BLOB NOT NULL,
		claim_id TEXT,
		claimed_at INTEGER,
		delivered_at INTEGER
	) STRICT`);

	db.run(
		"CREATE INDEX idx_agent_messages_pending ON agent_messages(recipient_identity, seq) WHERE delivered_at IS NULL",
	);
	db.run(
		"CREATE INDEX idx_agent_messages_claim_id ON agent_messages(claim_id) WHERE claim_id IS NOT NULL",
	);
}

function createV7ScheduledJobs(db: Database): void {
	db.run(`CREATE TABLE scheduled_jobs (
		id TEXT PRIMARY KEY,
		label TEXT NOT NULL UNIQUE,
		created_at TEXT NOT NULL,
		argv_ciphertext BLOB NOT NULL,
		argv_iv BLOB NOT NULL,
		argv_tag BLOB NOT NULL,
		cwd TEXT NOT NULL,
		interval_ms INTEGER NOT NULL,
		enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
		notify_identity TEXT,
		last_run_at TEXT,
		next_run_at TEXT NOT NULL,
		last_exit_code INTEGER,
		last_error_ciphertext BLOB,
		last_error_iv BLOB,
		last_error_tag BLOB,
		last_stderr_ciphertext BLOB,
		last_stderr_iv BLOB,
		last_stderr_tag BLOB
	) STRICT`);

	db.run(`CREATE TABLE feed_items (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
		fingerprint TEXT NOT NULL,
		created_at TEXT NOT NULL,
		title_ciphertext BLOB NOT NULL,
		title_iv BLOB NOT NULL,
		title_tag BLOB NOT NULL,
		meta_ciphertext BLOB,
		meta_iv BLOB,
		meta_tag BLOB,
		url_ciphertext BLOB,
		url_iv BLOB,
		url_tag BLOB,
		read_at TEXT
	) STRICT`);

	db.run(
		"CREATE UNIQUE INDEX idx_feed_items_dedupe ON feed_items(job_id, fingerprint)",
	);
	db.run(
		"CREATE INDEX idx_feed_items_unread ON feed_items(job_id, seq) WHERE read_at IS NULL",
	);
	db.run("CREATE INDEX idx_feed_items_job_seq ON feed_items(job_id, seq)");
	db.run(
		"CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(next_run_at) WHERE enabled = 1",
	);
}

function createV8CronJobs(db: Database): void {
	db.run(`CREATE TABLE scheduled_jobs_v8 (
		id TEXT PRIMARY KEY,
		label TEXT NOT NULL UNIQUE,
		created_at TEXT NOT NULL,
		argv_ciphertext BLOB NOT NULL,
		argv_iv BLOB NOT NULL,
		argv_tag BLOB NOT NULL,
		cwd TEXT NOT NULL,
		interval_ms INTEGER,
		cron_expr TEXT,
		enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
		notify_identity TEXT,
		last_run_at TEXT,
		next_run_at TEXT NOT NULL,
		last_exit_code INTEGER,
		last_error_ciphertext BLOB,
		last_error_iv BLOB,
		last_error_tag BLOB,
		last_stderr_ciphertext BLOB,
		last_stderr_iv BLOB,
		last_stderr_tag BLOB,
		CHECK (interval_ms IS NOT NULL OR cron_expr IS NOT NULL)
	) STRICT`);
	db.run(`INSERT INTO scheduled_jobs_v8 (
		id, label, created_at,
		argv_ciphertext, argv_iv, argv_tag,
		cwd, interval_ms, enabled, notify_identity,
		last_run_at, next_run_at, last_exit_code,
		last_error_ciphertext, last_error_iv, last_error_tag,
		last_stderr_ciphertext, last_stderr_iv, last_stderr_tag
	) SELECT
		id, label, created_at,
		argv_ciphertext, argv_iv, argv_tag,
		cwd, interval_ms, enabled, notify_identity,
		last_run_at, next_run_at, last_exit_code,
		last_error_ciphertext, last_error_iv, last_error_tag,
		last_stderr_ciphertext, last_stderr_iv, last_stderr_tag
	FROM scheduled_jobs`);

	db.run(`CREATE TABLE feed_items_v8 (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		job_id TEXT NOT NULL REFERENCES scheduled_jobs_v8(id) ON DELETE CASCADE,
		fingerprint TEXT NOT NULL,
		created_at TEXT NOT NULL,
		title_ciphertext BLOB NOT NULL,
		title_iv BLOB NOT NULL,
		title_tag BLOB NOT NULL,
		meta_ciphertext BLOB,
		meta_iv BLOB,
		meta_tag BLOB,
		url_ciphertext BLOB,
		url_iv BLOB,
		url_tag BLOB,
		read_at TEXT
	) STRICT`);
	db.run(`INSERT INTO feed_items_v8 (
		seq, id, job_id, fingerprint, created_at,
		title_ciphertext, title_iv, title_tag,
		meta_ciphertext, meta_iv, meta_tag,
		url_ciphertext, url_iv, url_tag, read_at
	) SELECT
		seq, id, job_id, fingerprint, created_at,
		title_ciphertext, title_iv, title_tag,
		meta_ciphertext, meta_iv, meta_tag,
		url_ciphertext, url_iv, url_tag, read_at
	FROM feed_items`);

	db.run("DROP TABLE feed_items");
	db.run("DROP TABLE scheduled_jobs");
	db.run("ALTER TABLE scheduled_jobs_v8 RENAME TO scheduled_jobs");
	db.run("ALTER TABLE feed_items_v8 RENAME TO feed_items");

	db.run(
		"CREATE UNIQUE INDEX idx_feed_items_dedupe ON feed_items(job_id, fingerprint)",
	);
	db.run(
		"CREATE INDEX idx_feed_items_unread ON feed_items(job_id, seq) WHERE read_at IS NULL",
	);
	db.run("CREATE INDEX idx_feed_items_job_seq ON feed_items(job_id, seq)");
	db.run(
		"CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(next_run_at) WHERE enabled = 1",
	);
}

function createV9OverwatchBoard(db: Database): void {
	db.run(`CREATE TABLE IF NOT EXISTS overwatch_lanes (
		chat_key TEXT PRIMARY KEY,
		chat_ciphertext BLOB NOT NULL,
		chat_iv BLOB NOT NULL,
		chat_tag BLOB NOT NULL,
		task_ciphertext BLOB NOT NULL,
		task_iv BLOB NOT NULL,
		task_tag BLOB NOT NULL,
		stage TEXT NOT NULL CHECK (stage IN ('review', 'ci', 'e2e', 'merge', 'done')),
		mr_ciphertext BLOB,
		mr_iv BLOB,
		mr_tag BLOB,
		eta_ciphertext BLOB,
		eta_iv BLOB,
		eta_tag BLOB,
		next_ciphertext BLOB,
		next_iv BLOB,
		next_tag BLOB,
		url_ciphertext BLOB,
		url_iv BLOB,
		url_tag BLOB,
		kind TEXT NOT NULL CHECK (kind IN ('chat', 'background')),
		publisher_ciphertext BLOB NOT NULL,
		publisher_iv BLOB NOT NULL,
		publisher_tag BLOB NOT NULL,
		updated_at TEXT NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE IF NOT EXISTS overwatch_merges (
		id TEXT PRIMARY KEY,
		mr_ciphertext BLOB NOT NULL,
		mr_iv BLOB NOT NULL,
		mr_tag BLOB NOT NULL,
		title_ciphertext BLOB NOT NULL,
		title_iv BLOB NOT NULL,
		title_tag BLOB NOT NULL,
		at TEXT NOT NULL
	) STRICT`);

	db.run(`CREATE TABLE IF NOT EXISTS overwatch_settings (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		go_live_ciphertext BLOB,
		go_live_iv BLOB,
		go_live_tag BLOB,
		go_no_go_ciphertext BLOB,
		go_no_go_iv BLOB,
		go_no_go_tag BLOB
	) STRICT`);

	db.run(
		"CREATE INDEX IF NOT EXISTS idx_overwatch_merges_at ON overwatch_merges(at)",
	);
}

function addColumn(
	db: Database,
	table: string,
	column: string,
	definition: string,
): void {
	const columns = db.query(`PRAGMA table_info(${table})`).all() as {
		name: string;
	}[];
	if (columns.some((entry) => entry.name === column)) return;
	db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function dropColumn(db: Database, table: string, column: string): void {
	const columns = db.query(`PRAGMA table_info(${table})`).all() as {
		name: string;
	}[];
	if (!columns.some((entry) => entry.name === column)) return;
	db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}

function createV13DropAwaitingAgent(db: Database): void {
	dropColumn(db, "sessions", "awaiting_agent");
}

function createV14ScheduledMove(db: Database): void {
	addColumn(db, "scheduled_jobs", "moved_at", "TEXT");
	addColumn(db, "scheduled_jobs", "renamed_from", "TEXT");
}

function createV11ChatSessions(db: Database): void {
	addColumn(db, "sessions", "cwd", "TEXT");
	addColumn(db, "sessions", "agent_identity", "TEXT");
	addColumn(db, "sessions", "state", "TEXT NOT NULL DEFAULT 'active'");
	addColumn(db, "sessions", "awaiting_agent", "INTEGER NOT NULL DEFAULT 0");
	addColumn(db, "sessions", "cli_attached", "INTEGER NOT NULL DEFAULT 0");
	addColumn(db, "sessions", "created_at_ms", "INTEGER");
	addColumn(db, "sessions", "last_activity_at", "INTEGER");
	addColumn(db, "sessions", "cli_quiet_since", "INTEGER");
	addColumn(db, "sessions", "cli_detached_at", "INTEGER");
	addColumn(db, "sessions", "closed_at", "INTEGER");
	addColumn(db, "sessions", "token_ciphertext", "BLOB");
	addColumn(db, "sessions", "token_iv", "BLOB");
	addColumn(db, "sessions", "token_tag", "BLOB");
	db.run(`CREATE TABLE IF NOT EXISTS archived_sessions (
		id TEXT PRIMARY KEY,
		workset TEXT,
		role TEXT,
		cwd TEXT,
		agent_identity TEXT,
		reason TEXT NOT NULL,
		created_at TEXT NOT NULL,
		archived_at INTEGER NOT NULL,
		last_activity_at INTEGER,
		closed_at INTEGER
	) STRICT`);
	db.run("CREATE INDEX IF NOT EXISTS idx_sessions_state ON sessions(state)");
	db.run(
		"CREATE INDEX IF NOT EXISTS idx_archived_sessions_at ON archived_sessions(archived_at)",
	);
}

function createV10Inbox(db: Database): void {
	db.run(`CREATE TABLE inbox_profiles (
		name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 128),
		provider TEXT NOT NULL CHECK(provider IN ('protonmail', 'gmail', 'outlook')),
		profile_ciphertext BLOB NOT NULL,
		profile_iv BLOB NOT NULL CHECK(length(profile_iv) = 12),
		profile_tag BLOB NOT NULL CHECK(length(profile_tag) = 16)
	) STRICT`);
	db.run(`CREATE TABLE inbox_auth_caches (
		name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
		provider TEXT NOT NULL CHECK(provider IN ('protonmail', 'gmail', 'outlook')),
		cache_ciphertext BLOB NOT NULL,
		cache_iv BLOB NOT NULL CHECK(length(cache_iv) = 12),
		cache_tag BLOB NOT NULL CHECK(length(cache_tag) = 16),
		PRIMARY KEY(name, provider)
	) STRICT`);
}

function createV12ChannelReview(db: Database): void {
	db.run(`CREATE TABLE channel_review_state (
		env TEXT PRIMARY KEY CHECK (env IN ('dev', 'prod')),
		state_json TEXT NOT NULL CHECK (json_valid(state_json) AND json_type(state_json) = 'object'),
		revision INTEGER NOT NULL DEFAULT 0,
		updated_at TEXT NOT NULL,
		legacy_source TEXT,
		imported_at TEXT
	) STRICT`);
	db.run(`CREATE VIEW channel_review_requests AS
		SELECT s.env, h.key AS message_id,
			json_extract(h.value, '$.status') AS status,
			json_extract(h.value, '$.at') AS updated_at,
			json_extract(h.value, '$.chatId') AS chat_id
		FROM channel_review_state s, json_each(s.state_json, '$.handled') h`);
	db.run(`CREATE VIEW channel_review_current AS
		SELECT env,
			json_extract(state_json, '$.current.messageId') AS message_id,
			json_extract(state_json, '$.current.chatId') AS chat_id,
			json_extract(state_json, '$.current.url') AS url,
			json_extract(state_json, '$.current.number') AS pr_number,
			json_extract(state_json, '$.current.startedAt') AS started_at,
			json_extract(state_json, '$.current.pid') AS pid,
			json_extract(state_json, '$.current.pidStart') AS pid_start
		FROM channel_review_state WHERE json_type(state_json, '$.current') = 'object'`);
}

function createV15DropChannelReview(db: Database): void {
	db.run("DROP VIEW IF EXISTS channel_review_requests");
	db.run("DROP VIEW IF EXISTS channel_review_current");
	db.run("DROP TABLE IF EXISTS channel_review_state");
}

function createV16SessionFriendlyName(db: Database): void {
	addColumn(db, "sessions", "friendly_name", "TEXT");
}

const CHANNEL_REVIEW_SCHEMA_VERSION = 12;

export const SCHEMA_STEPS: MigrationStep[] = [
	{ version: 1, run: createV1Tables },
	{ version: 2, run: createV2Additions },
	{ version: 3, run: createV3AssetStateCheck },
	{ version: 4, run: createV4Indexes },
	{ version: 5, run: createV5AckIndex },
	{ version: 6, run: createV6AgentMessages },
	{ version: 7, run: createV7ScheduledJobs },
	{ version: 8, run: createV8CronJobs },
	{ version: 9, run: createV9OverwatchBoard },
	{ version: 10, run: createV10Inbox },
	{ version: 11, run: createV11ChatSessions },
	{ version: CHANNEL_REVIEW_SCHEMA_VERSION, run: createV12ChannelReview },
	{ version: 13, run: createV13DropAwaitingAgent },
	{ version: 14, run: createV14ScheduledMove },
	{ version: 15, run: createV15DropChannelReview },
	{ version: 16, run: createV16SessionFriendlyName },
];

export const CURRENT_SCHEMA_VERSION =
	SCHEMA_STEPS[SCHEMA_STEPS.length - 1].version;
