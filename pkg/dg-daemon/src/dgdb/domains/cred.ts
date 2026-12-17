import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import type { DomainStep } from "../db";

export const CRED_DOMAIN = "cred";
export const CRED_LIVE_KEY = "cred_live";
export const CRED_MIGRATED_AT_KEY = "cred_migrated_at";
export const CRED_CREDENTIALS_TABLE = "cred_credentials";
export const CRED_GRANTS_TABLE = "cred_grants";

/** Must equal pkg/common/data/dg-db-cred-v1.sql without its comment line; a spec checks it. */
export const CRED_SCHEMA_SQL = `CREATE TABLE cred_credentials (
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
) STRICT;`;

export const CRED_STEPS: readonly DomainStep[] = [{ version: 1, run: (db) => db.exec(CRED_SCHEMA_SQL) }];

export function credLive(db: Database): boolean {
	const row = db.query("SELECT value, typeof(value) AS type FROM core_meta WHERE key = ?").get(CRED_LIVE_KEY) as { value: unknown; type: string } | null;
	return row?.type === "integer" && row.value === 1;
}

/** Sets `cred_live` to the integer 1 and `cred_migrated_at` to `at` (milliseconds). CAST keeps a large number an integer, not a real. */
export function markCredLive(db: Database, at: number): void {
	const put = db.query("INSERT INTO core_meta (key, value) VALUES (?, CAST(? AS INTEGER)) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
	put.run(CRED_LIVE_KEY, 1);
	put.run(CRED_MIGRATED_AT_KEY, at);
}

export function clearCredLive(db: Database): void {
	db.query("DELETE FROM core_meta WHERE key IN (?, ?)").run(CRED_LIVE_KEY, CRED_MIGRATED_AT_KEY);
}

/** Reads the flag without creating or changing dg.db: no file, an empty file or a file with no core_meta is not live. */
export function credLiveAt(path: string): boolean {
	if (!existsSync(path)) return false;
	const db = new Database(path, { readonly: true });
	try {
		return credLive(db);
	} catch (error) {
		if ((error as Error).message.startsWith("no such table")) return false;
		throw error;
	} finally {
		db.close();
	}
}
