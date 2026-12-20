import type { DgPaths } from "@dg/common/node";
import type { AgeOps } from "../../src/dgdb/age";
import { dgDbPath, openDgDb, putMeta } from "../../src/dgdb/db";
import type { IdentityStore } from "../../src/dgdb/identity";
import type { StoreSeams } from "../../src/store";
import type { CredentialSeams } from "../../src/store/credentials-store";

export const noIdentity: IdentityStore = { read: async () => undefined, write: async () => "file" };

const identity: IdentityStore = { read: async () => ({ identity: "unused", source: "file" }), write: async () => "file" };

/** Makes dg.db with a wrapped-key stand-in and cred_live = 1 in a home that the caller owns. */
export function makeLiveHome(paths: Pick<DgPaths, "stateDir">): void {
	const db = openDgDb(dgDbPath(paths), () => 0);
	try {
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		db.query("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1)").run();
	} finally {
		db.close();
	}
}

/** An AgeOps that only unwraps; every other operation throws. */
export function unwrapOnly(unwrap: AgeOps["unwrap"]): AgeOps {
	const unsupported = async (): Promise<never> => {
		throw new Error("this AgeOps only unwraps");
	};
	return { generateIdentity: unsupported, recipientOf: unsupported, wrap: unsupported, encryptFile: unsupported, decryptFile: unsupported, unwrap };
}

/** Seams whose age ops return `dek` for every unwrap and whose identity is a placeholder. */
export function liveSeams(dek: Uint8Array, extra: CredentialSeams = {}): StoreSeams {
	return { env: { DG_KEY_SOURCE: "file" }, credentials: { age: unwrapOnly(async () => dek), identity, ...extra } };
}
