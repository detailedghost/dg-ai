CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		workset TEXT,
		role TEXT,
		created_at TEXT NOT NULL
	, cwd TEXT, agent_identity TEXT, state TEXT NOT NULL DEFAULT 'active', cli_attached INTEGER NOT NULL DEFAULT 0, created_at_ms INTEGER, last_activity_at INTEGER, cli_quiet_since INTEGER, cli_detached_at INTEGER, closed_at INTEGER, token_ciphertext BLOB, token_iv BLOB, token_tag BLOB, friendly_name TEXT) STRICT;
CREATE TABLE messages (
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
	, subagent_name TEXT) STRICT;
CREATE TABLE status_events (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		session_id TEXT NOT NULL REFERENCES sessions(id),
		created_at TEXT NOT NULL,
		progress_ciphertext BLOB NOT NULL,
		progress_iv BLOB NOT NULL,
		progress_tag BLOB NOT NULL
	) STRICT;
CREATE TABLE command_invocations (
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
	, label TEXT) STRICT;
CREATE TABLE crypto_meta (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		format_version INTEGER NOT NULL,
		key_id TEXT NOT NULL,
		key_source TEXT NOT NULL,
		wrapped_data_key BLOB NOT NULL
	) STRICT;
CREATE TABLE command_manifests (
		session_id TEXT PRIMARY KEY REFERENCES sessions(id),
		updated_at TEXT NOT NULL,
		commands_ciphertext BLOB NOT NULL,
		commands_iv BLOB NOT NULL,
		commands_tag BLOB NOT NULL,
		subagents_ciphertext BLOB NOT NULL,
		subagents_iv BLOB NOT NULL,
		subagents_tag BLOB NOT NULL
	) STRICT;
CREATE TABLE "assets" (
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
	) STRICT;
CREATE INDEX idx_messages_pending ON messages(session_id, role, seq) WHERE delivered_at IS NULL;
CREATE INDEX idx_messages_session_seq ON messages(session_id, seq);
CREATE INDEX idx_assets_session_state ON assets(session_id, state);
CREATE INDEX idx_status_events_session ON status_events(session_id, seq);
CREATE INDEX idx_messages_claim_id ON messages(claim_id) WHERE claim_id IS NOT NULL;
CREATE TABLE agent_messages (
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
	) STRICT;
CREATE INDEX idx_agent_messages_pending ON agent_messages(recipient_identity, seq) WHERE delivered_at IS NULL;
CREATE INDEX idx_agent_messages_claim_id ON agent_messages(claim_id) WHERE claim_id IS NOT NULL;
CREATE TABLE "scheduled_jobs" (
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
		last_stderr_tag BLOB, moved_at TEXT, renamed_from TEXT,
		CHECK (interval_ms IS NOT NULL OR cron_expr IS NOT NULL)
	) STRICT;
CREATE TABLE "feed_items" (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		id TEXT NOT NULL UNIQUE,
		job_id TEXT NOT NULL REFERENCES "scheduled_jobs"(id) ON DELETE CASCADE,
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
	) STRICT;
CREATE UNIQUE INDEX idx_feed_items_dedupe ON feed_items(job_id, fingerprint);
CREATE INDEX idx_feed_items_unread ON feed_items(job_id, seq) WHERE read_at IS NULL;
CREATE INDEX idx_feed_items_job_seq ON feed_items(job_id, seq);
CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(next_run_at) WHERE enabled = 1;
CREATE TABLE overwatch_lanes (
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
	) STRICT;
CREATE TABLE overwatch_merges (
		id TEXT PRIMARY KEY,
		mr_ciphertext BLOB NOT NULL,
		mr_iv BLOB NOT NULL,
		mr_tag BLOB NOT NULL,
		title_ciphertext BLOB NOT NULL,
		title_iv BLOB NOT NULL,
		title_tag BLOB NOT NULL,
		at TEXT NOT NULL
	) STRICT;
CREATE TABLE overwatch_settings (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		go_live_ciphertext BLOB,
		go_live_iv BLOB,
		go_live_tag BLOB,
		go_no_go_ciphertext BLOB,
		go_no_go_iv BLOB,
		go_no_go_tag BLOB
	) STRICT;
CREATE INDEX idx_overwatch_merges_at ON overwatch_merges(at);
CREATE TABLE inbox_profiles (
		name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 128),
		provider TEXT NOT NULL CHECK(provider IN ('protonmail', 'gmail', 'outlook')),
		profile_ciphertext BLOB NOT NULL,
		profile_iv BLOB NOT NULL CHECK(length(profile_iv) = 12),
		profile_tag BLOB NOT NULL CHECK(length(profile_tag) = 16)
	) STRICT;
CREATE TABLE inbox_auth_caches (
		name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
		provider TEXT NOT NULL CHECK(provider IN ('protonmail', 'gmail', 'outlook')),
		cache_ciphertext BLOB NOT NULL,
		cache_iv BLOB NOT NULL CHECK(length(cache_iv) = 12),
		cache_tag BLOB NOT NULL CHECK(length(cache_tag) = 16),
		PRIMARY KEY(name, provider)
	) STRICT;
CREATE TABLE archived_sessions (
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
	) STRICT;
CREATE INDEX idx_sessions_state ON sessions(state);
CREATE INDEX idx_archived_sessions_at ON archived_sessions(archived_at);
PRAGMA user_version = 16;
