import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { makeParityHome } from "../../../../scripts/dgdb-parity-home";
import type { KeychainBackend } from "../../src/crypto/key-resolution";
import { createIdentityStore } from "../../src/dgdb/identity";
import { CredentialStore } from "../../src/store/credentials-store";
import { ChatStore } from "../../src/store";

const SEED_FILE = join(import.meta.dir, "..", "..", "..", "common", "fixtures", "daemon", "credentials", "interop-seed.json");
const seed = JSON.parse(readFileSync(SEED_FILE, "utf8")) as {
	credentials: { name: string; value: string; meta: Record<string, unknown> }[];
	grantPrefix: string;
};

export const SEED = seed.credentials;
export const GRANT_PREFIX = seed.grantPrefix;

export type Mode = "file" | "keychain" | "dgdb";

export function keychainFile(home: string): string {
	return join(home, "keychain-kek");
}

export function fileKeychain(home: string): KeychainBackend {
	const path = keychainFile(home);
	return {
		sourceLabel: "interop",
		async lookup() {
			return existsSync(path) ? { status: "found" as const, keyBase64: readFileSync(path, "utf8") } : { status: "absent" as const };
		},
		async store(keyBase64) {
			writeFileSync(path, keyBase64);
			return "stored" as const;
		},
	};
}

/** The identity file of a dgdb home. */
export function identityFileOf(home: string): string {
	return join(resolveDgPaths({ env: { DG_HOME: home } }).stateDir, "identity.agekey");
}

/** A dgdb home reads its identity from DG_AGE_IDENTITY through a store with no keychain. */
export function seamsFor(home: string, mode: Mode) {
	if (mode === "dgdb") {
		const env = { DG_KEY_SOURCE: "file", DG_AGE_IDENTITY: identityFileOf(home) };
		return { env, credentials: { identity: createIdentityStore(resolveDgPaths({ env: { DG_HOME: home } }), { env, keychain: null }) } };
	}
	return mode === "file" ? { env: { DG_KEY_SOURCE: "file" } } : { env: { DG_KEY_SOURCE: "keychain" }, keychain: fileKeychain(home) };
}

export async function openStores(home: string, mode: Mode) {
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	mkdirSync(dirname(paths.dbPath), { recursive: true, mode: 0o700 });
	mkdirSync(dirname(paths.keyPath), { recursive: true });
	if (mode === "dgdb" && !existsSync(identityFileOf(home))) await makeParityHome(home, { live: true });
	const seams = seamsFor(home, mode);
	const chat = await ChatStore.open(paths, seams);
	const credentials = await CredentialStore.open(paths, chat.cryptoMeta(), seams);
	return { paths, chat, credentials };
}

export async function writeHome(home: string, mode: Mode): Promise<string> {
	const { paths, chat, credentials } = await openStores(home, mode);
	try {
		for (const row of SEED) credentials.setCredential(row.name, row.value, row.meta);
		const token = credentials.createCredentialGrant(GRANT_PREFIX);
		writeFileSync(join(home, "grant-token"), token);
		if (existsSync(paths.keyPath)) chmodSync(paths.keyPath, 0o600);
		return token;
	} finally {
		credentials.close();
		chat.close();
	}
}

if (import.meta.main) {
	const [command, home, mode] = process.argv.slice(2) as [string, string, Mode];
	if (command !== "write") throw new Error(`unknown command ${command}`);
	await writeHome(home, mode);
}
