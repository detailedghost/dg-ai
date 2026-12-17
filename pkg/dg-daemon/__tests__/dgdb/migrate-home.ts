import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { DgPaths } from "@dg/common/node";
import { makeTempDir } from "../../../common/__tests__/utils/temp-dirs";
import { buildLegacyHome, MIGRATE_CREDENTIALS, MIGRATE_GRANT_PREFIX, MIGRATE_GRANT_TOKEN, pathsOf } from "../fixtures/legacy-homes/homes";
import { createIdentityStore, type IdentityStore } from "../../src/dgdb/identity";
import { type MigrateSeams } from "../../src/dgdb/migrate/cred";
import { ChatStore } from "../../src/store";
import { CredentialStore } from "../../src/store/credentials-store";
import { fakeAge } from "./fake-age";

export const FILE_ONLY = { env: { DG_KEY_SOURCE: "file" } };

export type MigrateHome = {
	paths: DgPaths;
	kek: { keyId: string; keySource: string };
	run: ReturnType<typeof fakeAge>;
	identity: IdentityStore;
	lines: string[];
	seams(extra?: Partial<MigrateSeams>): MigrateSeams;
};

export async function kekOf(paths: DgPaths): Promise<{ keyId: string; keySource: string }> {
	const store = await ChatStore.open(paths, FILE_ONLY);
	try {
		const { keyId, keySource } = store.cryptoMeta();
		return { keyId, keySource };
	} finally {
		store.close();
	}
}

/** A temp home of a legacy fixture that runs the fake age; the caller sets AI_STATE_DIR before the first backup. */
export async function legacyHome(name = "credentials-grants"): Promise<MigrateHome> {
	const root = makeTempDir("dg-migrate-");
	await buildLegacyHome(name, root);
	const paths = pathsOf(root);
	const kek = await kekOf(paths);
	const run = fakeAge();
	const identity = createIdentityStore(paths, { env: {}, keychain: null });
	const lines: string[] = [];
	let tick = 0;
	return {
		paths,
		kek,
		run,
		identity,
		lines,
		seams: (extra = {}) => ({
			kek,
			store: { ...FILE_ONLY, credentials: { age: run, identity, now: () => new Date(Date.UTC(2026, 11, 16, 10, 0, tick++)) } },
			warn: (line) => void lines.push(line),
			...extra,
		}),
	};
}

export type StoreView = {
	credentials: Array<{ name: string; value: string | undefined; meta: unknown; updatedAt: string }>;
	grants: Array<{ prefix: string; createdAt: string; lastUsedAt: string | null }>;
	grantAccepted: boolean;
	grantRejected: boolean;
};

/** Reads every credential and grant through the store API, on whichever backend the home picks. */
export async function readThroughStore(home: MigrateHome): Promise<StoreView> {
	const store = await CredentialStore.open(home.paths, home.kek, home.seams().store);
	try {
		return {
			credentials: store.listCredentials().map((item) => ({
				name: item.name,
				value: store.getCredential(item.name)?.value,
				meta: item.meta,
				updatedAt: item.updatedAt,
			})),
			grants: store.listCredentialGrants(),
			grantAccepted: store.inspectCredentialGrant(MIGRATE_GRANT_PREFIX, MIGRATE_GRANT_TOKEN).valid,
			grantRejected: store.inspectCredentialGrant(MIGRATE_GRANT_PREFIX, "wrong-token").valid,
		};
	} finally {
		store.close();
	}
}

export const PLAINTEXTS: readonly string[] = [...MIGRATE_CREDENTIALS.map((item) => item.value), MIGRATE_GRANT_TOKEN];

/** A relative path to a digest for every file under `root`, so a test can prove that nothing changed. SQLite -wal and -shm sidecars are left out; a read-only open makes them. */
export function treeDigest(root: string): Record<string, string> {
	const found: Record<string, string> = {};
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir)) {
			const full = join(dir, entry);
			if (statSync(full).isDirectory()) walk(full);
			else if (!/-(wal|shm)$/.test(entry)) found[relative(root, full)] = createHash("sha256").update(readFileSync(full)).digest("hex");
		}
	};
	if (existsSync(root)) walk(root);
	return found;
}

export function filesHolding(root: string, needle: string): string[] {
	const hits: string[] = [];
	const bytes = Buffer.from(needle, "utf8");
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir)) {
			const full = join(dir, entry);
			if (statSync(full).isDirectory()) walk(full);
			else if (readFileSync(full).includes(bytes)) hits.push(relative(root, full));
		}
	};
	walk(root);
	return hits;
}

export function userVersionOf(path: string): number {
	const db = new Database(path, { readonly: true });
	try {
		return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
	} finally {
		db.close();
	}
}

export function rawRows(path: string, table: string): unknown[] {
	const db = new Database(path, { readonly: true });
	try {
		return db.query(`SELECT * FROM ${table} ORDER BY 1`).all();
	} finally {
		db.close();
	}
}
