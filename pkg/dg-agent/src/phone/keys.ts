import { DgCliError, describeError } from "@dg/common";
import { type CredentialClient, createCredentialClient, type DgPaths, resolveCliSession } from "@dg/common/node";
import * as nip19 from "nostr-tools/nip19";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { KeyEntry } from "./chat";
import { KEY_CHECKPOINT_PENDING, keyStorePending, type PhoneDb, UNUSED_KEY_LIMIT_SECONDS, UNUSED_KEY_SECONDS } from "./db";
import { withFileLock } from "./file-lock";
import { numberKeyId } from "./store";

export type KeyClient = Pick<CredentialClient, "get" | "set" | "grant" | "close" | "delete">;
export type KeyStoreMode = "store" | "file";
export type KeyDeps = {
	paths: DgPaths;
	db: PhoneDb;
	/** A session-authenticated client, or undefined when no daemon or no session is reachable. */
	sessionClient: () => Promise<KeyClient | undefined>;
	grantClient: () => KeyClient;
};
export type LoadedKey = { sk: Uint8Array; mode: KeyStoreMode };

/** Credential-store name for a key row. Kept identical to phone-friend's line-keyed name: an
 * internal identifier, not user-facing, so the migration writes nothing to the store. */
export function keyName(id: string): string {
	return `phone-friend/${id}/nostr-key`;
}
export const GRANT_PREFIX = "phone-friend";
const KEY_LOCK_FILE = "number-key.lock";
const KEY_LOCK_BUSY = "another dg process is making or moving the phone key; try again";
const KEY_CONFLICT_WARNED = "key_conflict_warned";

export function defaultKeyClients(paths: DgPaths, session?: string): Omit<KeyDeps, "paths" | "db"> {
	return {
		sessionClient: async () => {
			try {
				await resolveCliSession(session, paths);
			} catch {
				return undefined;
			}
			return createCredentialClient({ paths, session });
		},
		grantClient: () => createCredentialClient({ paths, grant: { prefix: GRANT_PREFIX } }),
	};
}

function decodeStored(id: string, value: string): Uint8Array {
	try {
		const decoded = nip19.decode(value.trim());
		if (decoded.type === "nsec") return decoded.data;
	} catch {}
	throw new DgCliError(`the credential ${keyName(id)} does not hold a valid nsec`);
}

function decodeFileKey(id: string, value: string): Uint8Array {
	try {
		const decoded = nip19.decode(value);
		if (decoded.type === "nsec") return decoded.data;
	} catch {}
	throw new DgCliError(`the phone database does not hold a valid nsec for key "${id}"`);
}

async function readStore(deps: KeyDeps, id: string): Promise<Uint8Array> {
	const name = keyName(id);
	const client = deps.grantClient();
	try {
		const record = await client.get(name);
		if (!record) throw new DgCliError(`the dg credential store has no ${name}`);
		return decodeStored(id, record.value);
	} catch (err) {
		if (err instanceof DgCliError && err.message.includes(name)) throw err;
		throw new DgCliError(`your phone key is in the dg credential store, which is not reachable: ${describeError(err)}`);
	} finally {
		client.close();
	}
}

export function readFileKey(db: PhoneDb, id: string): Uint8Array | undefined {
	const row = db.getKey(id);
	if (!row || row.nsec === null) return undefined;
	return decodeFileKey(id, row.nsec);
}

export function isKeyInStore(db: PhoneDb, id: string): boolean {
	return db.getKey(id)?.in_store === 1;
}

/** Makes the file-mode key once, unless the key already lives in the store; a racing writer gets the first key. */
export function createFileKey(db: PhoneDb, id: string, sk = generateSecretKey()): Uint8Array | undefined {
	const row = db.ensureKeyRow(id, () => ({ nsec: nip19.nsecEncode(sk), in_store: 0 }));
	if (row.in_store) return undefined;
	return row.nsec === null ? undefined : decodeFileKey(id, row.nsec);
}

/** Marks the key as moved to the store and drops the file copy; refuses when a different file key exists. */
export function markKeyInStore(db: PhoneDb, id: string, sk: Uint8Array): boolean {
	let cleared = false;
	const moved = db.transaction(() => {
		const existing = db.getKey(id);
		if (existing && existing.nsec !== null && !holdsSameKey(existing.nsec, sk)) return false;
		cleared = existing?.nsec != null;
		db.putKey({ id, nsec: null, in_store: 1 });
		db.unset(keyStorePending(id));
		if (cleared) db.set(KEY_CHECKPOINT_PENDING, crypto.randomUUID());
		return true;
	});
	if (moved && cleared) retryPendingCheckpoint(db, true);
	return moved;
}

/** Retries the WAL truncate that a blocked key move left pending, so the old plaintext key leaves the WAL file. */
export function retryPendingCheckpoint(db: PhoneDb, wait = false): boolean {
	const release = () => {
		const generation = db.get<string>(KEY_CHECKPOINT_PENDING);
		if (generation === undefined) return true;
		if (!db.checkpointTruncate()) return false;
		db.unset(KEY_CHECKPOINT_PENDING, generation);
		return true;
	};
	try {
		return wait ? release() : db.withoutWaiting(release);
	} catch {
		return false;
	}
}

function takeKeyConflictWarning(db: PhoneDb, id: string): boolean {
	if (db.get(KEY_CONFLICT_WARNED) !== undefined) return false;
	db.set(KEY_CONFLICT_WARNED, id);
	return true;
}

/** Reads the key without making one; store mode never falls back to a new file key. */
export async function loadKey(deps: KeyDeps, id: string): Promise<LoadedKey | undefined> {
	const fileKey = readFileKey(deps.db, id);
	if (fileKey) return { sk: fileKey, mode: "file" };
	if (isKeyInStore(deps.db, id)) return { sk: await readStore(deps, id), mode: "store" };
	return undefined;
}

/** Best-effort: deletes `name` only if it still holds the value this call itself wrote. */
export async function cleanUpOrphan(client: KeyClient, name: string, ownValue: string): Promise<void> {
	try {
		const record = await client.get(name);
		if (record?.value === ownValue) await client.delete(name);
	} catch {}
}

/** The held secret when an earlier run made it and stopped before it saved a key row; its public key is in `settings`. */
async function resumeKey(deps: KeyDeps, id: string, client: KeyClient): Promise<Uint8Array | undefined> {
	const pending = deps.db.get<string>(keyStorePending(id));
	if (pending === undefined) return undefined;
	const held = await client.get(keyName(id));
	if (!held) return undefined;
	try {
		const decoded = nip19.decode(held.value.trim());
		return decoded.type === "nsec" && getPublicKey(decoded.data) === pending ? decoded.data : undefined;
	} catch {
		return undefined;
	}
}

function reportNotTaken(err: unknown): void {
	process.stderr.write(
		`phone: the dg credential store did not take the key, so it stays in the phone database: ${describeError(err)}\n`,
	);
}

function holdsSameKey(value: string, sk: Uint8Array): boolean {
	try {
		const decoded = nip19.decode(value.trim());
		return decoded.type === "nsec" && Buffer.from(decoded.data).equals(Buffer.from(sk));
	} catch {
		return false;
	}
}

/** Reads the store first and never overwrites a different key there. Only a value this call wrote
 * for a key it made itself is cleaned up: a moved file key stays in the store when the read-back
 * fails, because another run may already have cleared the file copy. */
async function putInStore(
	deps: KeyDeps,
	id: string,
	client: KeyClient,
	sk: Uint8Array,
	created: boolean,
): Promise<boolean> {
	const name = keyName(id);
	const nsec = nip19.nsecEncode(sk);
	let wrote = false;
	try {
		const held = await client.get(name);
		if (held && !holdsSameKey(held.value, sk)) {
			if (takeKeyConflictWarning(deps.db, id)) {
				process.stderr.write(
					"phone: the dg credential store already holds a different key for this number, so the key stays in the phone database\n",
				);
			}
			return false;
		}
		if (!held) {
			if (created) deps.db.set(keyStorePending(id), getPublicKey(sk));
			wrote = true;
			await client.set(name, nsec, { createdBy: "dg phone" });
		}
		await client.grant(GRANT_PREFIX);
		if (!Buffer.from(await readStore(deps, id)).equals(Buffer.from(sk))) return false;
		if (markKeyInStore(deps.db, id, sk)) return true;
		if (wrote && created) await cleanUpOrphan(client, name, nsec);
		return false;
	} catch (err) {
		if (wrote && created) await cleanUpOrphan(client, name, nsec);
		reportNotTaken(err);
		return false;
	}
}

async function makeOrMoveKey(deps: KeyDeps, id: string, client: KeyClient | undefined): Promise<LoadedKey> {
	const existing = await loadKey(deps, id);
	if (existing?.mode === "store") return existing;
	if (existing) {
		if (client && (await putInStore(deps, id, client, existing.sk, false))) return { sk: existing.sk, mode: "store" };
		return existing;
	}
	let unfinished: Uint8Array | undefined;
	try {
		if (client) unfinished = await resumeKey(deps, id, client);
	} catch (err) {
		reportNotTaken(err);
		client = undefined;
	}
	const sk = unfinished ?? generateSecretKey();
	if (client && (await putInStore(deps, id, client, sk, true))) return { sk, mode: "store" };
	const created = createFileKey(deps.db, id, sk);
	if (created) return { sk: created, mode: "file" };
	return { sk: await readStore(deps, id), mode: "store" };
}

/** Loads the key, makes it on first use, and moves a file key into the store when a session allows. */
export async function ensureKey(deps: KeyDeps, id: string): Promise<LoadedKey> {
	retryPendingCheckpoint(deps.db);
	const existing = await loadKey(deps, id);
	if (existing?.mode === "store") return existing;
	const client = await deps.sessionClient();
	try {
		if (existing && !client) return existing;
		return await withFileLock(
			deps.paths.phoneRoot,
			KEY_LOCK_FILE,
			KEY_LOCK_BUSY,
			() => makeOrMoveKey(deps, id, client),
		);
	} finally {
		client?.close();
	}
}

/** True when the key is gone. */
async function removeUnusedKey(deps: KeyDeps, id: string): Promise<boolean> {
	const loaded = await loadKey(deps, id);
	if (!loaded) return false;
	const numberKey = numberKeyId(deps.db);
	if (loaded.mode === "file") {
		if (!deps.db.removeUnusedKey(id, numberKey)) return false;
		retryPendingCheckpoint(deps.db);
		return true;
	}
	const client = await deps.sessionClient();
	if (!client) return false;
	try {
		if (!deps.db.removeUnusedKey(id, numberKey, getPublicKey(loaded.sk))) return false;
		await client.delete(keyName(id));
		deps.db.unset(keyStorePending(id));
		deps.db.forgetRetiringKey(id);
		return true;
	} catch (err) {
		markKeyInStore(deps.db, id, loaded.sk);
		throw err;
	} finally {
		client.close();
	}
}

function holdsPublicKey(value: string, pub: string): boolean {
	try {
		const decoded = nip19.decode(value.trim());
		return decoded.type === "nsec" && getPublicKey(decoded.data) === pub;
	} catch {
		return false;
	}
}

/** Deletes the stored secret of a key whose row is gone, unless a key row uses that secret again. */
async function finishRemoval(deps: KeyDeps, { id, pub }: { id: string; pub: string }): Promise<void> {
	const row = deps.db.getKey(id);
	if (row && (row.nsec === null || holdsPublicKey(row.nsec, pub))) return deps.db.forgetRetiringKey(id);
	const client = await deps.sessionClient();
	if (!client) return;
	try {
		const held = await client.get(keyName(id));
		if (held && holdsPublicKey(held.value, pub)) await client.delete(keyName(id));
		if (deps.db.get(keyStorePending(id)) === pub) deps.db.unset(keyStorePending(id));
		deps.db.forgetRetiringKey(id);
	} finally {
		client.close();
	}
}

/**
 * Deletes the keys of old agents that nothing has used for `UNUSED_KEY_SECONDS`, or `UNUSED_KEY_LIMIT_SECONDS` when a machine does not answer.
 * @param askPeers Returns the time of the oldest roster that a paired machine applied. It asks the machines that have one older than the given time.
 */
export async function retireUnusedKeys(deps: KeyDeps, now: () => number, askPeers: (since: number) => Promise<number>): Promise<void> {
	const locked = async (work: () => Promise<unknown>): Promise<void> => {
		try {
			await withFileLock(deps.paths.phoneRoot, KEY_LOCK_FILE, KEY_LOCK_BUSY, work);
		} catch {}
	};
	for (const pending of deps.db.retiringKeys()) await locked(() => finishRemoval(deps, pending));
	const unused = deps.db.noteUnusedKeys(numberKeyId(deps.db));
	if (unused.length === 0) return;
	const applied = await askPeers(Math.max(...unused.map((key) => key.since)));
	const limit = Math.max(Math.min(applied, now() - UNUSED_KEY_SECONDS), now() - UNUSED_KEY_LIMIT_SECONDS);
	for (const { id, since } of unused) {
		if (since <= limit) await locked(() => removeUnusedKey(deps, id));
	}
}

/** Loads or creates the one key your own number uses, keyed by `settings.number_key`. */
export function ensureNumberKey(deps: KeyDeps): Promise<LoadedKey> {
	return ensureKey(deps, numberKeyId(deps.db));
}

export type LoadedKeys = { keys: KeyEntry[]; unreadable: string[] };

/** Every key row the database knows. `unreadable` lists rows whose store read failed; those are not a key change. */
export async function loadAllKeys(deps: KeyDeps): Promise<LoadedKeys> {
	const keys: KeyEntry[] = [];
	const unreadable: string[] = [];
	for (const id of deps.db.listKeyIds()) {
		try {
			const loaded = await loadKey(deps, id);
			if (loaded) keys.push({ id, pub: getPublicKey(loaded.sk), sk: loaded.sk });
		} catch {
			unreadable.push(id);
		}
	}
	return { keys, unreadable };
}
