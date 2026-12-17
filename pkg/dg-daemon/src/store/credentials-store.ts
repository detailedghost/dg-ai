import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import {
	type CredentialGrantSummary,
	type CredentialRecord,
	type CredentialSummary,
	validateCredentialGrantPrefix,
	validateCredentialMeta,
	validateCredentialName,
	validateCredentialValue,
} from "@dg/common";
import {
	applyConnectionPragmas,
	DEFAULT_BUSY_TIMEOUT_MS,
	type DgPaths,
	ensurePrivateDir,
	type MigrationStep,
	mintToken,
	runMigrations,
	tokensEqual,
} from "@dg/common/node";
import { DgCliError, describeError } from "@dg/common/errors";
import { buildAad, type CipherBox, createCipherBox } from "../crypto/envelope";
import {
	type CryptoMetaRow,
	resolveKeyMode,
	resolveSiblingDataKey,
} from "../crypto/key-resolution";
import { createKeychainBackendForPlatform } from "../crypto/keychain-backends";
import { type AgeRunner, spawnAge } from "../dgdb/age";
import { dgDbPath, migrateDomain, openDgDb } from "../dgdb/db";
import { readDek } from "../dgdb/dek";
import { CRED_CREDENTIALS_TABLE, CRED_DOMAIN, CRED_GRANTS_TABLE, CRED_STEPS, credLiveAt } from "../dgdb/domains/cred";
import { createIdentityStore, type IdentityStore } from "../dgdb/identity";
import type { StoreSeams } from ".";

export type CredentialSeams = {
	age?: AgeRunner;
	identity?: IdentityStore;
	randomIv?: () => Buffer;
	now?: () => Date;
	mintToken?: () => string;
};

export type CredentialLayout = { credentials: string; grants: string; aadScope: string };


const AAD_CREDENTIAL_VALUE = "credentials.value";
const CREDENTIALS_AAD_SCOPE = "credentials";
const UNKNOWN_GRANT_HASH = "0".repeat(64);
export const DG_DB_FORMAT_VERSION = 1;
export const LEGACY_LAYOUT: CredentialLayout = { credentials: "credentials", grants: "credential_grants", aadScope: CREDENTIALS_AAD_SCOPE };
export const DG_DB_LAYOUT: CredentialLayout = { credentials: CRED_CREDENTIALS_TABLE, grants: CRED_GRANTS_TABLE, aadScope: CRED_CREDENTIALS_TABLE };
const GRANT_LAST_USED_RESOLUTION_MS = 60 * 60 * 1000;

function createV1Credentials(db: Database): void {
	db.run(`CREATE TABLE crypto_meta (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		format_version INTEGER NOT NULL,
		key_id TEXT NOT NULL,
		key_source TEXT NOT NULL,
		wrapped_data_key BLOB NOT NULL
	) STRICT`);
	db.run(`CREATE TABLE credentials (
		name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 128),
		value_ciphertext BLOB NOT NULL,
		value_iv BLOB NOT NULL CHECK(length(value_iv) = 12),
		value_tag BLOB NOT NULL CHECK(length(value_tag) = 16),
		meta_json TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	) STRICT`);
	db.run(`CREATE TABLE credential_grants (
		prefix TEXT PRIMARY KEY CHECK(length(prefix) BETWEEN 1 AND 64),
		token_hash TEXT NOT NULL CHECK(length(token_hash) = 64),
		created_at TEXT NOT NULL,
		last_used_at TEXT
	) STRICT`);
}

export const CREDENTIALS_SCHEMA_STEPS: MigrationStep[] = [
	{ version: 1, run: createV1Credentials },
];

/** The AAD of a credential value: the table scope, the canonical name and the key format version. */
export function credentialAad(scope: string, name: string, formatVersion: number): Buffer {
	return buildAad({ domain: AAD_CREDENTIAL_VALUE, sessionId: scope, rowId: name, formatVersion });
}

function hashToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

type RawCryptoMeta = {
	format_version: number;
	key_id: string;
	key_source: string;
	wrapped_data_key: Uint8Array;
};

export type LegacyCredentials = { db: Database; cipherBox: CipherBox; formatVersion: number };

/** Opens `credentials.db` and resolves its data key; a file that a newer build wrote or fenced throws ForwardOnlyVersionError. */
export async function openLegacyCredentials(
	paths: DgPaths,
	kek: Pick<CryptoMetaRow, "keyId" | "keySource">,
	seams: StoreSeams = {},
): Promise<LegacyCredentials> {
	const env = seams.env ?? process.env;
	ensurePrivateDir(paths.daemonDir);
	if (!existsSync(paths.credentialsDbPath))
		writeFileSync(paths.credentialsDbPath, "", { mode: 0o600 });
	chmodSync(paths.credentialsDbPath, 0o600);
	const db = new Database(paths.credentialsDbPath, {
		strict: true,
		readwrite: true,
	});
	try {
		applyConnectionPragmas(db, DEFAULT_BUSY_TIMEOUT_MS);
		runMigrations(db, CREDENTIALS_SCHEMA_STEPS);
		const row = db
			.query(
				"SELECT format_version, key_id, key_source, wrapped_data_key FROM crypto_meta WHERE id = 1",
			)
			.get() as RawCryptoMeta | null;
		const mode = resolveKeyMode(env.DG_KEY_SOURCE);
		const resolved = await resolveSiblingDataKey({
			existing: row
				? {
						formatVersion: row.format_version,
						keyId: row.key_id,
						keySource: row.key_source,
						wrappedDataKey: Buffer.from(row.wrapped_data_key),
					}
				: undefined,
			kek,
			keyPath: paths.keyPath,
			mode,
			keychain:
				mode === "file"
					? undefined
					: (seams.keychain ?? createKeychainBackendForPlatform(paths)),
		});
		if (!row)
			db.run(
				"INSERT INTO crypto_meta (id, format_version, key_id, key_source, wrapped_data_key) VALUES (1, ?, ?, ?, ?)",
				[
					resolved.cryptoMeta.formatVersion,
					resolved.cryptoMeta.keyId,
					resolved.cryptoMeta.keySource,
					resolved.cryptoMeta.wrappedDataKey,
				],
			);
		return {
			db,
			cipherBox: createCipherBox(resolved.dataKey, { randomIv: seams.credentials?.randomIv }),
			formatVersion: resolved.cryptoMeta.formatVersion,
		};
	} catch (err) {
		db.close();
		throw err;
	}
}

/** Secrets in `cred_` tables of dg.db on a live home, and in their own `credentials.db` under a separate data key otherwise. */
export class CredentialStore {
	private constructor(
		private readonly db: Database,
		private readonly cipherBox: CipherBox,
		private readonly formatVersion: number,
		private readonly layout: CredentialLayout,
		private readonly clock: () => Date,
		private readonly mint: () => string,
	) {}

	/** Uses dg.db when `core_meta.cred_live` is the integer 1, and `credentials.db` in every other case. */
	static async open(
		paths: DgPaths,
		kek: Pick<CryptoMetaRow, "keyId" | "keySource">,
		seams: StoreSeams = {},
	): Promise<CredentialStore> {
		if (credLiveAt(dgDbPath(paths))) return CredentialStore.#openDgDb(paths, seams);
		return CredentialStore.#openLegacy(paths, kek, seams);
	}

	static async #openDgDb(paths: DgPaths, seams: StoreSeams): Promise<CredentialStore> {
		const extra = seams.credentials ?? {};
		const db = openDgDb(dgDbPath(paths));
		try {
			migrateDomain(db, CRED_DOMAIN, CRED_STEPS);
			const identity = extra.identity ?? createIdentityStore(paths, { env: seams.env });
			const dek = await readDek(db, extra.age ?? spawnAge, identity).catch((error: unknown) => {
				throw new DgCliError(`cannot open the dg.db data key: ${describeError(error)}`);
			});
			return new CredentialStore(
				db,
				createCipherBox(dek, { randomIv: extra.randomIv }),
				DG_DB_FORMAT_VERSION,
				DG_DB_LAYOUT,
				extra.now ?? (() => new Date()),
				extra.mintToken ?? mintToken,
			);
		} catch (error) {
			db.close();
			throw error;
		}
	}

	static async #openLegacy(
		paths: DgPaths,
		kek: Pick<CryptoMetaRow, "keyId" | "keySource">,
		seams: StoreSeams,
	): Promise<CredentialStore> {
		const legacy = await openLegacyCredentials(paths, kek, seams);
		return new CredentialStore(
			legacy.db,
			legacy.cipherBox,
			legacy.formatVersion,
			LEGACY_LAYOUT,
			seams.credentials?.now ?? (() => new Date()),
			seams.credentials?.mintToken ?? mintToken,
		);
	}

	close(): void {
		this.db.close(true);
	}

	#write<T>(run: () => T): T {
		this.db.run("BEGIN IMMEDIATE");
		try {
			const result = run();
			this.db.run("COMMIT");
			return result;
		} catch (error) {
			try {
				this.db.run("ROLLBACK");
			} catch {}
			throw error;
		}
	}

	#aad(name: string): Buffer {
		return credentialAad(this.layout.aadScope, name, this.formatVersion);
	}

	/** Encrypts the secret under AAD bound to the table, column and name; meta stays plaintext. */
	setCredential(name: string, value: string, meta: unknown = {}): void {
		const canonical = validateCredentialName(name);
		const secret = validateCredentialValue(value);
		const validatedMeta = validateCredentialMeta(meta);
		const enc = this.cipherBox.encryptRecord(secret, this.#aad(canonical));
		const now = this.clock().toISOString();
		this.#write(() =>
			this.db.run(
				`INSERT INTO ${this.layout.credentials} (name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET value_ciphertext = excluded.value_ciphertext, value_iv = excluded.value_iv, value_tag = excluded.value_tag, meta_json = excluded.meta_json, updated_at = excluded.updated_at`,
				[
					canonical,
					enc.ciphertext,
					enc.iv,
					enc.tag,
					JSON.stringify(validatedMeta),
					now,
					now,
				],
			),
		);
	}

	/** Decrypts a named credential, returning undefined when it is absent. */
	getCredential(name: string): CredentialRecord | undefined {
		const canonical = validateCredentialName(name);
		const row = this.db
			.query(
				`SELECT value_ciphertext, value_iv, value_tag, meta_json, updated_at FROM ${this.layout.credentials} WHERE name = ?`,
			)
			.get(canonical) as {
			value_ciphertext: Uint8Array;
			value_iv: Uint8Array;
			value_tag: Uint8Array;
			meta_json: string;
			updated_at: string;
		} | null;
		if (!row) return undefined;
		const value = this.cipherBox
			.decryptRecord(
				Buffer.from(row.value_ciphertext),
				Buffer.from(row.value_iv),
				Buffer.from(row.value_tag),
				this.#aad(canonical),
			)
			.toString("utf8");
		return {
			value,
			meta: JSON.parse(row.meta_json),
			updatedAt: row.updated_at,
		};
	}

	/** Lists sorted names and metadata without reading the encrypted columns. */
	listCredentials(): CredentialSummary[] {
		return (
			this.db
				.query(
					`SELECT name, meta_json, updated_at FROM ${this.layout.credentials} ORDER BY name`,
				)
				.all() as { name: string; meta_json: string; updated_at: string }[]
		).map((row) => ({
			name: row.name,
			meta: JSON.parse(row.meta_json),
			updatedAt: row.updated_at,
		}));
	}

	/** Removes a named credential and reports whether one existed. */
	deleteCredential(name: string): boolean {
		const canonical = validateCredentialName(name);
		return this.#write(() => this.db.run(`DELETE FROM ${this.layout.credentials} WHERE name = ?`, [canonical]).changes > 0);
	}

	/** Mints a service token for the prefix, keeping only its SHA-256; a repeat rotates it. */
	createCredentialGrant(prefix: string): string {
		const canonical = validateCredentialGrantPrefix(prefix);
		const token = this.mint();
		this.#write(() =>
			this.db.run(
				`INSERT INTO ${this.layout.grants} (prefix, token_hash, created_at, last_used_at) VALUES (?, ?, ?, NULL) ON CONFLICT(prefix) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL`,
				[canonical, hashToken(token), this.clock().toISOString()],
			),
		);
		return token;
	}

	/** Compares token hashes in constant time and records the use on success, at most once an hour. */
	verifyCredentialGrant(prefix: string, token: string): boolean {
		let canonical: string;
		try {
			canonical = validateCredentialGrantPrefix(prefix);
		} catch {
			return false;
		}
		const row = this.db
			.query(`SELECT token_hash FROM ${this.layout.grants} WHERE prefix = ?`)
			.get(canonical) as { token_hash: string } | null;
		const matches = tokensEqual(
			row?.token_hash ?? UNKNOWN_GRANT_HASH,
			hashToken(token),
		);
		if (!row || !matches) return false;
		const now = this.clock().getTime();
		this.#write(() =>
			this.db.run(
				`UPDATE ${this.layout.grants} SET last_used_at = ? WHERE prefix = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
				[
					new Date(now).toISOString(),
					canonical,
					new Date(now - GRANT_LAST_USED_RESOLUTION_MS).toISOString(),
				],
			),
		);
		return true;
	}

	/** Reports whether a grant row exists and whether the token matches it, with no write of last_used_at. */
	inspectCredentialGrant(
		prefix: string,
		token: string | undefined,
	): { row: boolean; valid: boolean } {
		let canonical: string;
		try {
			canonical = validateCredentialGrantPrefix(prefix);
		} catch {
			return { row: false, valid: false };
		}
		const row = this.db
			.query(`SELECT token_hash FROM ${this.layout.grants} WHERE prefix = ?`)
			.get(canonical) as { token_hash: string } | null;
		const matches = tokensEqual(
			row?.token_hash ?? UNKNOWN_GRANT_HASH,
			hashToken(token ?? ""),
		);
		return { row: row !== null, valid: row !== null && token !== undefined && matches };
	}

	/** Lists grants without their token hashes. */
	listCredentialGrants(): CredentialGrantSummary[] {
		return (
			this.db
				.query(
					`SELECT prefix, created_at, last_used_at FROM ${this.layout.grants} ORDER BY prefix`,
				)
				.all() as {
				prefix: string;
				created_at: string;
				last_used_at: string | null;
			}[]
		).map((row) => ({
			prefix: row.prefix,
			createdAt: row.created_at,
			lastUsedAt: row.last_used_at,
		}));
	}

	/** Removes a grant and reports whether one existed. */
	deleteCredentialGrant(prefix: string): boolean {
		const canonical = validateCredentialGrantPrefix(prefix);
		return this.#write(() => this.db.run(`DELETE FROM ${this.layout.grants} WHERE prefix = ?`, [canonical]).changes > 0);
	}
}
