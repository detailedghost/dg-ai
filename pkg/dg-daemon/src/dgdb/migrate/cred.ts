import { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { describeError, redactText } from "@dg/common";
import { type DgPaths, ensurePrivateDir, isAlive, readPidFile, withInstallLock } from "@dg/common/node";
import { readSchemaVersion } from "@dg/common/node/sqlite";
import { type CipherBox, createCipherBox } from "../../crypto/envelope";
import type { CryptoMetaRow } from "../../crypto/key-resolution";
import type { StoreSeams } from "../../store";
import {
	CREDENTIALS_SCHEMA_STEPS,
	credentialAad,
	DG_DB_FORMAT_VERSION,
	DG_DB_LAYOUT,
	LEGACY_LAYOUT,
	type LegacyCredentials,
	openLegacyCredentials,
} from "../../store/credentials-store";
import { assertAge, spawnAge } from "../age";
import { createBackups, listBackups, stampOf } from "../backup";
import { dgDbPath, migrateDomain, openDgDb } from "../db";
import { ensureAgeKey, ensureDek, readRecipients, recipientsPath } from "../dek";
import { CRED_DOMAIN, CRED_STEPS, clearCredLive, credLive, credLiveAt, markCredLive } from "../domains/cred";
import { createIdentityStore } from "../identity";

export type MigrateOutcome = "migrated" | "fenced" | "live" | "skipped" | "stopped";
export type MigrateCheckpoint = "dgdb-written" | "dgdb-committed" | "verified";

export type MigrateSeams = {
	kek: Pick<CryptoMetaRow, "keyId" | "keySource">;
	store?: StoreSeams;
	warn?: (line: string) => void;
	pidAlive?: (pid: number) => boolean;
	/** Runs inside the migration at fixed points; specs use it to fail or to kill the process there. */
	checkpoint?: (point: MigrateCheckpoint) => void | Promise<void>;
};

const FENCE_OFFSET = 1000;
const SUPPORTED_VERSION = CREDENTIALS_SCHEMA_STEPS[CREDENTIALS_SCHEMA_STEPS.length - 1]?.version ?? 1;
const LOCK_TRIES = 3000;
const PREFIX = "dg daemon: dg.db migration ";
const STAY = "; credentials stay in credentials.db";

type Say = (line: string) => void;
type OldCredential = {
	name: string;
	value_ciphertext: Uint8Array;
	value_iv: Uint8Array;
	value_tag: Uint8Array;
	meta_json: string;
	created_at: string;
	updated_at: string;
};
type Grant = { prefix: string; token_hash: string; created_at: string; last_used_at: string | null };

class Stop extends Error {
	constructor(
		readonly outcome: "skipped" | "stopped",
		readonly line: string,
	) {
		super(line);
	}
}

export const skippedLine = (reason: string): string => `${PREFIX}skipped: ${reason}${STAY}`;

const skip = (reason: string): Stop => new Stop("skipped", skippedLine(reason));
const stop = (reason: string): Stop => new Stop("stopped", `${PREFIX}stopped: ${reason}${STAY}`);

/** The user_version that fences a file at `current`: the old version plus 1000, so every build that knows only `current` refuses it. */
export const fenceVersion = (current: number): number => Math.max(current, SUPPORTED_VERSION) + FENCE_OFFSET;

const rollback = (db: Database): void => {
	try {
		db.run("ROLLBACK");
	} catch {}
};

function holderOf(paths: DgPaths, seams: MigrateSeams): number | undefined {
	const handle = readPidFile(paths);
	return handle !== undefined && (seams.pidAlive ?? isAlive)(handle.pid) ? handle.pid : undefined;
}

function needsFence(path: string): boolean {
	if (!existsSync(path)) return false;
	const db = new Database(path, { readonly: true });
	try {
		return readSchemaVersion(db) <= SUPPORTED_VERSION;
	} finally {
		db.close();
	}
}

function fenceFile(path: string): void {
	const db = new Database(path, { readwrite: true });
	try {
		db.run("PRAGMA busy_timeout = 5000");
		db.run("BEGIN IMMEDIATE");
		try {
			const current = readSchemaVersion(db);
			if (current <= SUPPORTED_VERSION) db.run(`PRAGMA user_version = ${fenceVersion(current)}`);
			db.run("COMMIT");
		} catch (error) {
			rollback(db);
			throw error;
		}
	} finally {
		db.close();
	}
}

function writeFencedStub(paths: DgPaths): void {
	ensurePrivateDir(paths.daemonDir);
	writeFileSync(paths.credentialsDbPath, "", { mode: 0o600 });
	chmodSync(paths.credentialsDbPath, 0o600);
	const db = new Database(paths.credentialsDbPath, { readwrite: true });
	try {
		db.run(`PRAGMA user_version = ${fenceVersion(SUPPORTED_VERSION)}`);
	} finally {
		db.close();
	}
}

function readOld(db: Database): { credentials: OldCredential[]; grants: Grant[] } {
	return {
		credentials: db
			.query(
				`SELECT name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at FROM ${LEGACY_LAYOUT.credentials} ORDER BY name`,
			)
			.all() as OldCredential[],
		grants: db.query(`SELECT prefix, token_hash, created_at, last_used_at FROM ${LEGACY_LAYOUT.grants} ORDER BY prefix`).all() as Grant[],
	};
}

function open(box: CipherBox, row: Pick<OldCredential, "value_ciphertext" | "value_iv" | "value_tag">, aad: Buffer): Buffer {
	return box.decryptRecord(Buffer.from(row.value_ciphertext), Buffer.from(row.value_iv), Buffer.from(row.value_tag), aad);
}

function seal(legacy: LegacyCredentials, dek: CipherBox, rows: readonly OldCredential[]): OldCredential[] {
	return rows.map((row) => {
		const plain = open(legacy.cipherBox, row, credentialAad(LEGACY_LAYOUT.aadScope, row.name, legacy.formatVersion));
		try {
			const sealed = dek.encryptBytes(plain, credentialAad(DG_DB_LAYOUT.aadScope, row.name, DG_DB_FORMAT_VERSION));
			return { ...row, value_ciphertext: sealed.ciphertext, value_iv: sealed.iv, value_tag: sealed.tag };
		} finally {
			plain.fill(0);
		}
	});
}

function writeCopy(db: Database, rows: readonly OldCredential[], grants: readonly Grant[], at: number): void {
	db.run(`DELETE FROM ${DG_DB_LAYOUT.credentials}`);
	db.run(`DELETE FROM ${DG_DB_LAYOUT.grants}`);
	const insertCredential = db.query(
		`INSERT INTO ${DG_DB_LAYOUT.credentials} (name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
	);
	for (const row of rows) {
		insertCredential.run(row.name, row.value_ciphertext, row.value_iv, row.value_tag, row.meta_json, row.created_at, row.updated_at);
	}
	const insertGrant = db.query(`INSERT INTO ${DG_DB_LAYOUT.grants} (prefix, token_hash, created_at, last_used_at) VALUES (?, ?, ?, ?)`);
	for (const grant of grants) insertGrant.run(grant.prefix, grant.token_hash, grant.created_at, grant.last_used_at);
	markCredLive(db, at);
}

const sameBytes = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

/** Reads the copy back: counts, every row and grant, a decrypt of each value against the old value, and integrity_check. */
function verifies(db: Database, legacy: LegacyCredentials | undefined, dek: CipherBox, old: { credentials: readonly OldCredential[]; grants: readonly Grant[] }): boolean {
	try {
		if (!credLive(db)) return false;
		const counts = db
			.query(`SELECT (SELECT count(*) FROM ${DG_DB_LAYOUT.credentials}) AS credentials, (SELECT count(*) FROM ${DG_DB_LAYOUT.grants}) AS grants`)
			.get() as { credentials: number; grants: number };
		if (counts.credentials !== old.credentials.length || counts.grants !== old.grants.length) return false;
		const find = db.query(`SELECT name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at FROM ${DG_DB_LAYOUT.credentials} WHERE name = ?`);
		for (const row of old.credentials) {
			const copy = find.get(row.name) as OldCredential | null;
			if (copy === null || copy.meta_json !== row.meta_json || copy.created_at !== row.created_at || copy.updated_at !== row.updated_at) return false;
			if (legacy === undefined) return false;
			const was = open(legacy.cipherBox, row, credentialAad(LEGACY_LAYOUT.aadScope, row.name, legacy.formatVersion));
			const now = open(dek, copy, credentialAad(DG_DB_LAYOUT.aadScope, row.name, DG_DB_FORMAT_VERSION));
			const same = sameBytes(was, now);
			was.fill(0);
			now.fill(0);
			if (!same) return false;
		}
		const grants = db.query(`SELECT prefix, token_hash, created_at, last_used_at FROM ${DG_DB_LAYOUT.grants} ORDER BY prefix`).all();
		if (JSON.stringify(grants) !== JSON.stringify(old.grants)) return false;
		return (db.query("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok";
	} catch {
		return false;
	}
}

async function copyCredentials(paths: DgPaths, seams: MigrateSeams, say: Say): Promise<MigrateOutcome> {
	const extra = seams.store?.credentials ?? {};
	const run = extra.age ?? spawnAge;
	const now = extra.now ?? (() => new Date());
	const identity = extra.identity ?? createIdentityStore(paths, { env: seams.store?.env });
	const secrets: string[] = [];
	const why = (error: unknown): string => redactText(describeError(error), secrets);
	const hasOld = existsSync(paths.credentialsDbPath);
	let legacy: LegacyCredentials | undefined;
	let db: Database | undefined;
	let key: Buffer | undefined;
	try {
		if (hasOld) {
			legacy = await openLegacyCredentials(paths, seams.kek, seams.store).catch((error: unknown) => {
				throw skip(why(error));
			});
		}
		try {
			await assertAge(run);
		} catch {
			throw skip("age 1.4.0 or later was not found");
		}
		try {
			await ensureAgeKey(run, paths, identity);
			const held = await identity.read();
			if (held !== undefined) secrets.push(held.identity);
			db = openDgDb(dgDbPath(paths));
			migrateDomain(db, CRED_DOMAIN, CRED_STEPS);
			key = await ensureDek(db, run, paths, identity);
		} catch (error) {
			throw skip(why(error));
		}
		if (hasOld) {
			const at = now();
			const taken = listBackups(paths).some((backup) => backup.name === "credentials" && backup.stamp === stampOf(at));
			if (!taken) {
				await createBackups(run, paths, at, ["credentials"]).catch((error: unknown) => {
					throw stop(why(error));
				});
			}
		}
		const dek = createCipherBox(key, { randomIv: extra.randomIv });
		let old: { credentials: OldCredential[]; grants: Grant[] } = { credentials: [], grants: [] };
		let sealed: OldCredential[] = [];
		if (legacy !== undefined) {
			try {
				legacy.db.run("BEGIN IMMEDIATE");
				old = readOld(legacy.db);
				sealed = seal(legacy, dek, old.credentials);
			} catch (error) {
				throw stop(why(error));
			}
		}
		db.run("BEGIN IMMEDIATE");
		try {
			writeCopy(db, sealed, old.grants, now().getTime());
			await seams.checkpoint?.("dgdb-written");
			db.run("COMMIT");
		} catch (error) {
			rollback(db);
			throw stop(why(error));
		}
		try {
			await seams.checkpoint?.("dgdb-committed");
		} catch (error) {
			throw stop(why(error));
		}
		if (!verifies(db, legacy, dek, old)) {
			try {
				db.run("BEGIN IMMEDIATE");
				db.run(`DELETE FROM ${DG_DB_LAYOUT.credentials}`);
				db.run(`DELETE FROM ${DG_DB_LAYOUT.grants}`);
				clearCredLive(db);
				db.run("COMMIT");
			} catch (error) {
				rollback(db);
				throw new Stop(
					"stopped",
					`${PREFIX}stopped: the credentials copy did not verify and could not be removed: ${why(error)}; follow the rollback steps of docs/runbooks/dg-db.md`,
				);
			}
			throw new Stop("stopped", `${PREFIX}stopped: the credentials copy did not verify; nothing was changed`);
		}
		try {
			await seams.checkpoint?.("verified");
			if (legacy !== undefined) {
				legacy.db.run(`PRAGMA user_version = ${fenceVersion(readSchemaVersion(legacy.db))}`);
				legacy.db.run("COMMIT");
			} else {
				writeFencedStub(paths);
			}
		} catch (error) {
			if (legacy !== undefined) rollback(legacy.db);
			say(`${PREFIX}finished, but credentials.db was not fenced: ${why(error)}; the next one-shot fences it`);
		}
		return "migrated";
	} finally {
		key?.fill(0);
		if (legacy !== undefined) {
			rollback(legacy.db);
			legacy.db.close();
		}
		db?.close();
	}
}

function recoveryLine(paths: DgPaths): string | undefined {
	return readRecipients(recipientsPath(paths)).length === 1
		? `dg daemon: dg.db has one age recipient; add a recovery recipient to ${recipientsPath(paths)} and run dg backup init`
		: undefined;
}

async function migrate(paths: DgPaths, seams: MigrateSeams, say: Say): Promise<MigrateOutcome> {
	const live = credLiveAt(dgDbPath(paths));
	if (live && !needsFence(paths.credentialsDbPath)) return "live";
	const holder = holderOf(paths, seams);
	if (holder !== undefined) throw new Stop("skipped", `${PREFIX}skipped: a daemon is running for this state folder (pid ${holder})`);
	let outcome: MigrateOutcome = "fenced";
	if (live) {
		try {
			fenceFile(paths.credentialsDbPath);
		} catch (error) {
			throw new Stop("stopped", `${PREFIX}stopped: credentials.db was not fenced: ${redactText(describeError(error))}; the next one-shot fences it`);
		}
	} else {
		outcome = await copyCredentials(paths, seams, say);
	}
	const line = recoveryLine(paths);
	if (line !== undefined) say(line);
	return outcome;
}

/**
 * Moves the credentials of credentials.db into the cred_ tables of dg.db, then fences the old file.
 * It never throws: each skip or stop prints one line, and the home stays on the store it had unless the copy was verified.
 */
export async function migrateCredentials(paths: DgPaths, seams: MigrateSeams): Promise<MigrateOutcome> {
	const say = seams.warn ?? ((line: string): void => void process.stderr.write(`${line}\n`));
	try {
		ensurePrivateDir(paths.stateDir);
		return await withInstallLock(paths.stateDir, () => migrate(paths, seams, say), { tries: LOCK_TRIES });
	} catch (error) {
		if (error instanceof Stop) {
			say(error.line);
			return error.outcome;
		}
		say(`${PREFIX}stopped: ${redactText(describeError(error))}${STAY}`);
		return "stopped";
	}
}
