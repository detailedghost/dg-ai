import { Database } from "bun:sqlite";
import { chmodSync, closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyConnectionPragmas, ensurePrivateDir } from "@dg/common/node";

export const DG_DB_FILE = "dg.db";
export const CORE_DOMAIN = "core";
export const CORE_VERSION = 1;
const DOMAIN = /^[a-z][a-z0-9_]{0,31}$/;

/** Must match pkg/common/data/dg-db-schema-v1.sql byte for byte after trimming; a spec checks it. */
export const CORE_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  domain TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 0),
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS core_meta (
  key TEXT PRIMARY KEY,
  value ANY NOT NULL
) STRICT, WITHOUT ROWID;`;

export class DgDbForwardOnlyError extends Error {
	constructor(readonly domain: string, readonly recorded: number, readonly supported: number) {
		super(`dg.db domain "${domain}" is at version ${recorded}, newer than this build supports (${supported}); upgrade dg`);
		this.name = "DgDbForwardOnlyError";
	}
}

export type DomainStep = { version: number; run: (db: Database) => void };

export const dgDbPath = (paths: { stateDir: string }): string => join(paths.stateDir, DG_DB_FILE);

/** Creates the file (0600, in a 0700 folder) if needed, then applies WAL and busy_timeout 5000 and the core tables. */
export function openDgDb(path: string, now: () => number = Date.now): Database {
	ensurePrivateDir(dirname(path));
	if (!existsSync(path)) {
		try {
			closeSync(openSync(path, "wx", 0o600));
		} catch (error) {
			// Another process created it between the check and the open.
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
	if (!lstatSync(path).isFile()) throw new Error("dg.db path " + path + " is not a regular file");
	chmodSync(path, 0o600);
	const db = new Database(path, { strict: true, create: false, readwrite: true });
	try {
		applyConnectionPragmas(db);
		db.exec(CORE_SCHEMA_SQL);
		const recorded = domainVersion(db, CORE_DOMAIN);
		if (recorded > CORE_VERSION) throw new DgDbForwardOnlyError(CORE_DOMAIN, recorded, CORE_VERSION);
		if (recorded < CORE_VERSION) setVersion(db, CORE_DOMAIN, CORE_VERSION, now());
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

export function domainVersion(db: Database, domain: string): number {
	const row = db.query("SELECT version FROM schema_migrations WHERE domain = ?").get(domain) as { version: number } | null;
	return row?.version ?? 0;
}

function setVersion(db: Database, domain: string, version: number, at: number): void {
	db.query(
		"INSERT INTO schema_migrations (domain, version, updated_at) VALUES (?, ?, ?) " +
			"ON CONFLICT(domain) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at",
	).run(domain, version, at);
}

/**
 * Forward-only per-domain steps; each runs in its own BEGIN IMMEDIATE and rolls back as a whole.
 * schema_migrations.updated_at is milliseconds since the epoch (daemon.db stores ISO-8601 text instead).
 * dg.db never sets PRAGMA user_version; the C# DaemonDb guard on user_version does not apply to this file.
 */
export function migrateDomain(db: Database, domain: string, steps: readonly DomainStep[], now: () => number = Date.now): void {
	if (!DOMAIN.test(domain) || domain === CORE_DOMAIN) throw new Error(`dg.db: invalid domain name "${domain}"`);
	let last = 0;
	for (const step of steps) {
		if (!Number.isInteger(step.version) || step.version <= last) throw new Error(`dg.db: steps for "${domain}" must have rising integer versions`);
		last = step.version;
	}
	const recorded = domainVersion(db, domain);
	if (recorded > last) throw new DgDbForwardOnlyError(domain, recorded, last);
	for (const step of steps) {
		if (step.version <= recorded) continue;
		db.run("BEGIN IMMEDIATE");
		try {
			if (step.version > domainVersion(db, domain)) {
				step.run(db);
				setVersion(db, domain, step.version, now());
			}
			db.run("COMMIT");
		} catch (error) {
			try {
				db.run("ROLLBACK");
			} catch {}
			throw error;
		}
	}
}

export function putMeta(db: Database, key: string, value: string | Uint8Array): void {
	db.query("INSERT INTO core_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function getMeta(db: Database, key: string): string | Uint8Array | null {
	const row = db.query("SELECT value FROM core_meta WHERE key = ?").get(key) as { value: string | Uint8Array } | null;
	return row?.value ?? null;
}

/** Inserts only when the key is new; returns whether it did. Two racing first runs agree on the winner. */
export function putMetaIfAbsent(db: Database, key: string, value: string | Uint8Array): boolean {
	return db.query("INSERT INTO core_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(key, value).changes === 1;
}
