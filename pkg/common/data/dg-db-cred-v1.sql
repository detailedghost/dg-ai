-- dg.db cred domain, version 1. Same columns and CHECK constraints as credentials and credential_grants in credentials.db v1.
CREATE TABLE cred_credentials (
  name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 128),
  value_ciphertext BLOB NOT NULL,
  value_iv BLOB NOT NULL CHECK(length(value_iv) = 12),
  value_tag BLOB NOT NULL CHECK(length(value_tag) = 16),
  meta_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE cred_grants (
  prefix TEXT PRIMARY KEY CHECK(length(prefix) BETWEEN 1 AND 64),
  token_hash TEXT NOT NULL CHECK(length(token_hash) = 64),
  created_at TEXT NOT NULL,
  last_used_at TEXT
) STRICT;
