-- dg.db core schema, version 1. TS and C# readers must agree on these two tables.
-- Domain tables (cred_*, daemon_*, phone_*, stat_*, memory_*, pw_*) arrive with their own migrations.
CREATE TABLE IF NOT EXISTS schema_migrations (
  domain TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 0),
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS core_meta (
  key TEXT PRIMARY KEY,
  value ANY NOT NULL
) STRICT, WITHOUT ROWID;
