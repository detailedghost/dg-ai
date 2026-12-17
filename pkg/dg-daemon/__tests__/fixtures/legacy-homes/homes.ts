import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type DgPaths, resolveDgPaths, writeSessionToken } from "@dg/common/node";
import { keychainAccountsForPaths } from "../../../src/crypto/keychain-backends";
import type { KeychainBackend } from "../../../src/crypto/key-resolution";
import { ChatStore } from "../../../src/store";
import { CredentialStore } from "../../../src/store/credentials-store";

const FILE_ONLY = { env: { DG_KEY_SOURCE: "file" } };
const SESSION_TOKEN = "legacy-fixture-session-token";

export const sessionTokenOf = (id: string): string => `${SESSION_TOKEN}-${id}`;
const CREDENTIAL_VALUE = "legacy-fixture-credential-value";

export type LegacyHome = {
	name: string;
	description: string;
	sessionIds: readonly string[];
	credentialName?: string;
	jobLabels: readonly string[];
	build(dgHome: string): Promise<void>;
};

export const pathsOf = (dgHome: string): DgPaths => resolveDgPaths({ env: { DG_HOME: dgHome } });

const session = (id: string) => ({
	sessionId: id,
	token: sessionTokenOf(id),
	cwd: "/work/app",
	agentIdentity: "claude",
	role: "agent" as const,
	state: "active" as const,
	cliAttached: false,
	createdAt: 1_000,
	lastActivityAt: 1_000,
});

async function openStore(paths: DgPaths): Promise<ChatStore> {
	return ChatStore.open(paths, FILE_ONLY);
}

async function buildSchemaV12(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	const store = await openStore(paths);
	store.saveSession(session("row-12a"));
	store.saveSession(session("row-12b"));
	store.close();
	const raw = new Database(paths.dbPath);
	raw.run("ALTER TABLE sessions ADD COLUMN awaiting_agent INTEGER NOT NULL DEFAULT 0");
	raw.run("PRAGMA user_version = 12");
	raw.close(true);
}

async function buildSessionFiles(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	for (const id of ["file-1", "file-2"]) {
		writeSessionToken(paths, id, {
			sessionId: id,
			token: sessionTokenOf(id),
			cwd: "/work/app",
			agentIdentity: "claude",
		});
	}
}

async function buildUnmovedJobs(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	const store = await openStore(paths);
	store.insertJob({ label: "nightly-report", argv: ["echo", "report"], cwd: "/tmp", intervalMs: 900_000 });
	store.close();
	mkdirSync(dirname(paths.daemonConfigPath), { recursive: true });
	writeFileSync(
		paths.daemonConfigPath,
		JSON.stringify({ services: { "legacy-svc": { argv: ["sleep", "1"] } } }, null, 2),
		{ mode: 0o600 },
	);
}

async function buildCredentials(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	const store = await openStore(paths);
	const credentials = await CredentialStore.open(paths, store.cryptoMeta(), FILE_ONLY);
	credentials.setCredential("legacy-api", CREDENTIAL_VALUE);
	credentials.close();
	store.close();
}

export const MIGRATE_CREDENTIALS = [
	{ name: "legacy-api", value: CREDENTIAL_VALUE, meta: { note: "first" } },
	{ name: "svc/provider/token", value: "legacy-fixture-second-value", meta: { note: "second", tags: ["a", "b"] } },
] as const;
export const MIGRATE_GRANT_PREFIX = "svc";
export const MIGRATE_GRANT_TOKEN = "legacy-fixture-grant-token";

async function buildCredentialsAndGrant(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	const store = await openStore(paths);
	const credentials = await CredentialStore.open(paths, store.cryptoMeta(), {
		...FILE_ONLY,
		credentials: { mintToken: () => MIGRATE_GRANT_TOKEN, now: () => new Date("2026-12-01T10:00:00.000Z") },
	});
	for (const item of MIGRATE_CREDENTIALS) credentials.setCredential(item.name, item.value, item.meta);
	credentials.createCredentialGrant(MIGRATE_GRANT_PREFIX);
	credentials.close();
	store.close();
}

export const LEGACY_HOMES: readonly LegacyHome[] = [
	{
		name: "fresh",
		description: "an empty home",
		sessionIds: [],
		jobLabels: [],
		build: async (dgHome) => void mkdirSync(dgHome, { recursive: true }),
	},
	{
		name: "schema-v12",
		description: "daemon.db at user_version 12 with two session rows",
		sessionIds: ["row-12a", "row-12b"],
		jobLabels: [],
		build: buildSchemaV12,
	},
	{
		name: "session-files",
		description: "session JSON files in the sessions directory and no database",
		sessionIds: ["file-1", "file-2"],
		jobLabels: [],
		build: buildSessionFiles,
	},
	{
		name: "unmoved-jobs",
		description: "an unmoved scheduled row and a services key, with no jobsVersion",
		sessionIds: [],
		jobLabels: ["nightly-report", "legacy-svc"],
		build: buildUnmovedJobs,
	},
	{
		name: "credentials",
		description: "a credentials.db that holds one credential",
		sessionIds: [],
		credentialName: "legacy-api",
		jobLabels: [],
		build: buildCredentials,
	},
	{
		name: "credentials-grants",
		description: "a credentials.db that holds two credentials and one grant",
		sessionIds: [],
		credentialName: "legacy-api",
		jobLabels: [],
		build: buildCredentialsAndGrant,
	},
];

export const CREDENTIAL_PLAINTEXT = CREDENTIAL_VALUE;

const fileBackend = (file: string): KeychainBackend => ({
	async lookup() {
		return existsSync(file) ? { status: "found", keyBase64: readFileSync(file, "utf8").trim() } : { status: "absent" };
	},
	async store(keyBase64) {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, keyBase64);
		return "stored";
	},
	async remove() {
		rmSync(file, { force: true });
		return "removed";
	},
});

export async function buildLegacyKeychainHome(dgHome: string, keychainDir: string): Promise<{ current: string; legacy: string }> {
	const paths = pathsOf(dgHome);
	const accounts = keychainAccountsForPaths(paths);
	const store = await ChatStore.open(paths, {
		env: { DG_KEY_SOURCE: "keychain" },
		keychain: fileBackend(join(keychainDir, accounts.legacy)),
	});
	store.saveSession(session("kc-1"));
	store.close();
	writeFileSync(join(keychainDir, "accounts.json"), JSON.stringify(accounts));
	return accounts;
}

export type HomeDescription = {
	userVersion: number;
	sessionIds: string[];
	sessionTokens: Record<string, string>;
	jobsVersion: unknown;
	jobNames: string[];
	credential: string | null;
};

export async function describeHome(dgHome: string, keychainDir?: string): Promise<HomeDescription> {
	const paths = pathsOf(dgHome);
	const accounts = keychainAccountsForPaths(paths);
	const seams = keychainDir
		? { env: { DG_KEY_SOURCE: "keychain" }, keychain: fileBackend(join(keychainDir, accounts.current)) }
		: FILE_ONLY;
	const store = await ChatStore.open(paths, seams);
	try {
		const sessions = store.loadSessions();
		const config = existsSync(paths.daemonConfigPath)
			? (JSON.parse(readFileSync(paths.daemonConfigPath, "utf8")) as Record<string, unknown>)
			: {};
		let credential: string | null = null;
		if (existsSync(paths.credentialsDbPath)) {
			const credentials = await CredentialStore.open(paths, store.cryptoMeta(), seams);
			credential = credentials.getCredential("legacy-api")?.value ?? null;
			credentials.close();
		}
		return {
			userVersion: store.userVersion(),
			sessionIds: sessions.map((entry) => entry.sessionId).sort(),
			sessionTokens: Object.fromEntries(sessions.map((entry) => [entry.sessionId, entry.token])),
			jobsVersion: config.jobsVersion ?? null,
			jobNames: Object.keys((config.jobs as Record<string, unknown> | undefined) ?? {}).sort(),
			credential,
		};
	} finally {
		store.close();
	}
}

export async function buildFutureSchemaHome(dgHome: string): Promise<void> {
	const paths = pathsOf(dgHome);
	mkdirSync(paths.daemonDir, { recursive: true });
	const raw = new Database(paths.dbPath);
	raw.run("CREATE TABLE placeholder (id INTEGER PRIMARY KEY)");
	raw.run("PRAGMA user_version = 17");
	raw.close(true);
}

export async function buildLegacyHome(name: string, dgHome: string): Promise<LegacyHome> {
	const home = LEGACY_HOMES.find((candidate) => candidate.name === name);
	if (!home) throw new Error(`no legacy home fixture named ${name}`);
	await home.build(dgHome);
	return home;
}

if (import.meta.main) {
	const [name, dgHome, keychainDir] = process.argv.slice(2);
	if (!name || !dgHome) throw new Error("usage: homes.ts <name|describe|keychain> <dgHome> [keychainDir]");
	if (name === "describe") process.stdout.write(JSON.stringify(await describeHome(dgHome, keychainDir)));
	else if (name === "future") await buildFutureSchemaHome(dgHome);
	else if (name === "keychain") process.stdout.write(JSON.stringify(await buildLegacyKeychainHome(dgHome, keychainDir as string)));
	else await buildLegacyHome(name, dgHome);
}
