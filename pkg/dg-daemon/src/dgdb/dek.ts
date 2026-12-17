import { Database } from "bun:sqlite";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic, type DgPaths } from "@dg/common/node";
import { assertAge, decryptBytes, encryptBytes, generateIdentity, parseRecipients, recipientOf, type AgeRunner, AgeError } from "./age";
import { dgDbPath, getMeta, putMeta, putMetaIfAbsent } from "./db";
import type { IdentityStore } from "./identity";

export const RECIPIENTS_FILE = "age-recipients.txt";
const DEK_BYTES = 32;

export const recipientsPath = (paths: Pick<DgPaths, "configDir">): string => join(paths.configDir, RECIPIENTS_FILE);

export function readRecipients(path: string): string[] {
	return existsSync(path) ? parseRecipients(readFileSync(path, "utf8")) : [];
}

export type EnsureKeyResult = { created: boolean; recipients: string[]; source: string };

/**
 * Install step: makes sure there is an age post-quantum key. The recipient is public and lives in the config root;
 * the identity goes to the keychain or a 0600 file. It never invents a new identity when a recipient exists,
 * because the data key in dg.db is wrapped to that recipient.
 */
export async function ensureAgeKey(run: AgeRunner, paths: Pick<DgPaths, "configDir" | "stateDir">, store: IdentityStore): Promise<EnsureKeyResult> {
	await assertAge(run);
	const file = recipientsPath(paths);
	const recipients = readRecipients(file);
	const have = await store.read();
	if (recipients.length > 0) {
		if (!have) throw new AgeError("an age recipient exists but its identity is missing; restore it from your backup or set DG_AGE_IDENTITY");
		if (!recipients.includes(await recipientOf(run, have.identity))) {
			throw new AgeError("the stored age identity does not match any recipient in " + file + "; restore the recipients file that belongs to it");
		}
		await rewrapExistingDek(run, paths, store);
		return { created: false, recipients, source: have.source };
	}
	if (!have && wrappedDekExists(paths)) {
		throw new AgeError("dg.db already holds a wrapped data key but no age identity was found; restore the identity instead of making a new one");
	}
	if (have && wrappedDekExists(paths)) await assertOpensStoredDek(run, paths, have.identity);
	const made = have ? { identity: have.identity, recipient: await recipientOf(run, have.identity) } : await generateIdentity(run);
	const source = have ? have.source : await store.write(made.identity);
	mkdirSync(paths.configDir, { recursive: true });
	writeFileAtomic(file, "# dg age recipients (public). One age1pq1 line per recipient.\n" + made.recipient + "\n", 0o644);
	await rewrapExistingDek(run, paths, store);
	return { created: !have, recipients: [made.recipient], source };
}

/** A keyed fingerprint of the data key, so the id does not reveal a plain hash of the key. */
const dekId = (dek: Uint8Array): string => createHmac("sha256", "dg-dek-id-v1").update(dek).digest("hex").slice(0, 16);

/** True when dg.db exists and already holds a wrapped data key. */
export function wrappedDekExists(paths: Pick<DgPaths, "stateDir">): boolean {
	const path = dgDbPath(paths);
	if (!existsSync(path)) return false;
	const db = new Database(path, { readonly: true });
	try {
		return getMeta(db, "dek_wrapped") instanceof Uint8Array;
	} catch (error) {
		// A dg.db from before the core tables has no core_meta yet, so it holds no data key. Any other read error fails closed.
		if ((error as Error).message.startsWith("no such table")) return false;
		throw new AgeError("cannot read the wrapped data key in " + path + ": " + (error as Error).message);
	} finally {
		db.close();
	}
}

/**
 * Wraps the stored data key to every current recipient again, so a recipient added later (a recovery key) can open it.
 * Does nothing when dg.db has no data key yet. It always rewraps otherwise, which is cheap and keeps the wrap in step with the recipients file.
 */
export async function rewrapDek(db: Database, run: AgeRunner, paths: Pick<DgPaths, "configDir">, store: IdentityStore): Promise<boolean> {
	const stored = getMeta(db, "dek_wrapped");
	if (!(stored instanceof Uint8Array)) return false;
	const have = await store.read();
	if (!have) throw new AgeError("no age identity; run the install step first");
	const dek = Buffer.from(await decryptBytes(run, stored, have.identity));
	if (dek.length !== DEK_BYTES) throw new AgeError("the wrapped data key has the wrong length");
	const wrapped = await encryptBytes(run, dek, recipientsPath(paths));
	// Prove the new wrap opens with the identity we hold before it replaces the stored one.
	if (!Buffer.from(await decryptBytes(run, wrapped, have.identity)).equals(dek)) {
		throw new AgeError("the rewrapped data key did not survive a wrap and unwrap; check that the identity's recipient is in " + recipientsPath(paths));
	}
	db.run("BEGIN IMMEDIATE");
	try {
		putMeta(db, "dek_wrapped", wrapped);
		putMeta(db, "dek_id", dekId(dek));
		db.run("COMMIT");
	} catch (error) {
		try {
			db.run("ROLLBACK");
		} catch {}
		throw error;
	}
	return true;
}

/**
 * The recipients file is missing and is about to be rebuilt from the held identity. Refuse when that identity cannot open
 * the stored data key, so the rebuilt file never lists a recipient that the data key was not wrapped to.
 */
async function assertOpensStoredDek(run: AgeRunner, paths: Pick<DgPaths, "stateDir">, identity: string): Promise<void> {
	const db = new Database(dgDbPath(paths), { readonly: true });
	let stored: string | Uint8Array | null;
	try {
		stored = getMeta(db, "dek_wrapped");
	} finally {
		db.close();
	}
	if (!(stored instanceof Uint8Array)) return;
	try {
		await decryptBytes(run, stored, identity);
	} catch {
		throw new AgeError("the stored age identity does not open the data key in dg.db; restore the identity that belongs to it");
	}
}

async function rewrapExistingDek(run: AgeRunner, paths: Pick<DgPaths, "configDir" | "stateDir">, store: IdentityStore): Promise<void> {
	if (!wrappedDekExists(paths)) return;
	const db = new Database(dgDbPath(paths), { readwrite: true });
	try {
		db.run("PRAGMA busy_timeout = 5000");
		await rewrapDek(db, run, paths, store);
	} finally {
		db.close();
	}
}

async function unwrapDek(run: AgeRunner, wrapped: Uint8Array, identity: string): Promise<Buffer> {
	const dek = Buffer.from(await decryptBytes(run, wrapped, identity));
	if (dek.length !== DEK_BYTES) throw new AgeError("the wrapped data key has the wrong length");
	return dek;
}

/** Unwraps the stored data key and never makes one; the read side that the credential store uses. */
export async function readDek(db: Database, run: AgeRunner, store: IdentityStore): Promise<Buffer> {
	const have = await store.read();
	if (!have) throw new AgeError("no age identity; run the install step first");
	const stored = getMeta(db, "dek_wrapped");
	if (!(stored instanceof Uint8Array)) throw new AgeError("dg.db holds no wrapped data key; run the install step first");
	return unwrapDek(run, stored, have.identity);
}

/** The data key for field encryption: random 32 bytes, wrapped to every recipient, kept in core_meta, unwrapped in memory. */
export async function ensureDek(db: Database, run: AgeRunner, paths: Pick<DgPaths, "configDir">, store: IdentityStore): Promise<Buffer> {
	const have = await store.read();
	if (!have) throw new AgeError("no age identity; run the install step first");
	const open = (wrapped: Uint8Array): Promise<Buffer> => unwrapDek(run, wrapped, have.identity);
	const stored = getMeta(db, "dek_wrapped");
	if (stored instanceof Uint8Array) return open(stored);
	const dek = randomBytes(DEK_BYTES);
	const wrapped = await encryptBytes(run, dek, recipientsPath(paths));
	// Prove the wrap opens with the identity we hold before it is stored.
	if (!Buffer.from(await decryptBytes(run, wrapped, have.identity)).equals(dek)) throw new AgeError("the new data key did not survive a wrap and unwrap");
	db.run("BEGIN IMMEDIATE");
	let won = false;
	try {
		won = putMetaIfAbsent(db, "dek_wrapped", wrapped);
		if (won) putMeta(db, "dek_id", dekId(dek));
		db.run("COMMIT");
	} catch (error) {
		try {
			db.run("ROLLBACK");
		} catch {}
		throw error;
	}
	if (won) return dek;
	return open(getMeta(db, "dek_wrapped") as Uint8Array);
}
