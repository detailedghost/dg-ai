import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic, type DgPaths } from "@dg/common/node";
import { assertAge, decryptBytes, encryptBytes, generateIdentity, parseRecipients, recipientOf, type AgeRunner, AgeError } from "./age";
import { getMeta, putMetaIfAbsent } from "./db";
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
		return { created: false, recipients, source: have.source };
	}
	const made = have ? { identity: have.identity, recipient: await recipientOf(run, have.identity) } : await generateIdentity(run);
	const source = have ? have.source : await store.write(made.identity);
	mkdirSync(paths.configDir, { recursive: true });
	writeFileAtomic(file, "# dg age recipients (public). One age1pq1 line per recipient.\n" + made.recipient + "\n", 0o644);
	return { created: !have, recipients: [made.recipient], source };
}

const dekId = (dek: Uint8Array): string => createHash("sha256").update("dg-dek-id-v1").update(dek).digest("hex").slice(0, 16);

/** The data key for field encryption: random 32 bytes, wrapped to every recipient, kept in core_meta, unwrapped in memory. */
export async function ensureDek(db: Database, run: AgeRunner, paths: Pick<DgPaths, "configDir">, store: IdentityStore): Promise<Buffer> {
	const have = await store.read();
	if (!have) throw new AgeError("no age identity; run the install step first");
	const open = async (wrapped: Uint8Array): Promise<Buffer> => {
		const dek = Buffer.from(await decryptBytes(run, wrapped, have.identity));
		if (dek.length !== DEK_BYTES) throw new AgeError("the wrapped data key has the wrong length");
		return dek;
	};
	const stored = getMeta(db, "dek_wrapped");
	if (stored instanceof Uint8Array) return open(stored);
	const dek = randomBytes(DEK_BYTES);
	const wrapped = await encryptBytes(run, dek, recipientsPath(paths));
	if (putMetaIfAbsent(db, "dek_wrapped", wrapped)) {
		putMetaIfAbsent(db, "dek_id", dekId(dek));
		return dek;
	}
	return open(getMeta(db, "dek_wrapped") as Uint8Array);
}
