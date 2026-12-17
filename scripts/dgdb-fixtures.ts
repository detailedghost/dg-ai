import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { liveSeams, makeLiveHome } from "../pkg/dg-daemon/__tests__/dgdb/cred-home";
import { CredentialStore } from "../pkg/dg-daemon/src/store/credentials-store";
import { createEmitter } from "../native/tests/fixture-support";
import { keychainAccountFor } from "../pkg/dg-daemon/src/crypto/keychain-backends";
import type { KeychainBackend } from "../pkg/dg-daemon/src/crypto/key-resolution";
import { AGE_TIMEOUT_MS, decryptBytes, spawnAge, type AgeResult, type AgeRunner } from "../pkg/dg-daemon/src/dgdb/age";
import { DgDbForwardOnlyError, getMeta, openDgDb, putMeta } from "../pkg/dg-daemon/src/dgdb/db";
import { ensureDek, readDek, rewrapDek } from "../pkg/dg-daemon/src/dgdb/dek";
import { createIdentityStore, IDENTITY_ENV, IDENTITY_FILE, KEYCHAIN_MARK, readIdentityFile, type IdentityStore } from "../pkg/dg-daemon/src/dgdb/identity";

export const DGDB_FIXTURE_DIR = join(import.meta.dir, "..", "pkg", "common", "fixtures", "dgdb");

type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };

export function coreFixture(): string {
	const home = mkdtempSync(join(tmpdir(), "dgdb-fixtures-"));
	try {
		const db = openDgDb(join(home, "state", "dg.db"), () => 0);
		try {
			const master = db.query("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").all() as MasterRow[];
			const pragma = (name: string): unknown => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];
			const forwardOnly = new DgDbForwardOnlyError("cred", 2, 1);
			return `${JSON.stringify(
				{
					coreVersion: 1,
					master,
					pragmas: {
						journal_mode: pragma("journal_mode"),
						busy_timeout: pragma("busy_timeout"),
						synchronous: pragma("synchronous"),
						foreign_keys: pragma("foreign_keys"),
					},
					forwardOnly: [
						{
							domain: forwardOnly.domain,
							recorded: forwardOnly.recorded,
							supported: forwardOnly.supported,
							message: forwardOnly.message,
						},
					],
				},
				null,
				"\t",
			)}\n`;
		} finally {
			db.close();
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

const PLACEHOLDER = "{file}";
const place = (text: string, file: string): string => text.split(file).join(PLACEHOLDER);

async function messageOf(run: () => unknown): Promise<string> {
	try {
		await run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected the call to throw");
}

async function withEnv<T>(vars: Record<string, string>, run: () => Promise<T>): Promise<T> {
	const saved = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
	Object.assign(process.env, vars);
	try {
		return await run();
	} finally {
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

const ok = (stdout: Uint8Array): AgeResult => ({ code: 0, stdout, stderr: "" });

function script(root: string, name: string, body: string, mode: number): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "age"), body);
	chmodSync(join(dir, "age"), mode);
	return dir;
}

async function ageTexts(root: string): Promise<Record<string, unknown>> {
	const argv = ["--version"];
	const relativeDir = await withEnv({ DG_AGE_DIR: "relative/dir" }, () => messageOf(() => spawnAge("age", argv)));
	const emptyDir = join(root, "empty");
	mkdirSync(emptyDir);
	const missingFile = place(await withEnv({ DG_AGE_DIR: emptyDir }, () => messageOf(() => spawnAge("age", argv))), join(emptyDir, "age"));
	const cannotStart = await withEnv({ DG_AGE_DIR: script(root, "plain", "not a program\n", 0o644) }, () => messageOf(() => spawnAge("age", argv)));
	const sleeper = script(root, "sleeper", "#!/bin/sh\nexec sleep 600\n", 0o755);
	const timeouts: { ms: number; text: string }[] = [];
	for (const ms of [200, 250]) {
		const text = await withEnv({ DG_AGE_DIR: sleeper, DG_AGE_TIMEOUT_MS: String(ms) }, () => messageOf(() => spawnAge("age", argv)));
		timeouts.push({ ms, text });
	}
	const failing: AgeRunner = async () => ({ code: 1, stdout: new Uint8Array(), stderr: "first line\nsecond line\n" });
	const exitFailure = { stderr: "first line\nsecond line\n", text: await messageOf(() => decryptBytes(failing, new Uint8Array([1]), "unused")) };
	return { relativeDir, missingFile, cannotStart, timeouts, defaultTimeoutSeconds: AGE_TIMEOUT_MS / 1000, exitFailure };
}

const fixedStore = (identity: string | undefined): IdentityStore => ({
	read: async () => (identity === undefined ? undefined : { identity, source: "file" }),
	write: async () => "file",
});

async function dekTexts(root: string): Promise<Record<string, unknown>> {
	const db = openDgDb(join(root, "dek", "dg.db"), () => 0);
	try {
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		const paths = { configDir: join(root, "config") };
		const returning = (size: number): AgeRunner => async () => ok(new Uint8Array(size));
		const short = await messageOf(() => ensureDek(db, returning(31), paths, fixedStore("unused")));
		const long = await messageOf(() => ensureDek(db, returning(33), paths, fixedStore("unused")));
		if (short !== long) throw new Error("the wrong-length text differs by direction");
		const none = await messageOf(() => ensureDek(db, returning(32), paths, fixedStore(undefined)));
		const empty = openDgDb(join(root, "dek-empty", "dg.db"), () => 0);
		try {
			const noWrappedKey = await messageOf(() => readDek(empty, returning(32), fixedStore("unused")));
			return { wrongLength: short, noIdentity: none, noWrappedKey };
		} finally {
			empty.close();
		}
	} finally {
		db.close();
	}
}

async function identityTexts(root: string): Promise<Record<string, unknown>> {
	const stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	const file = join(stateDir, IDENTITY_FILE);
	const write = (text: string, mode: number): string => {
		writeFileSync(file, text);
		chmodSync(file, mode);
		return file;
	};
	const refusal = async (text: string, mode: number): Promise<string> => place(await messageOf(() => readIdentityFile(write(text, mode), "linux")), file);
	const keychain = (lookup: KeychainBackend["lookup"]): KeychainBackend => ({ lookup, store: async () => "stored" });
	const read = (backend: KeychainBackend) => createIdentityStore({ stateDir }, { env: {}, platform: "linux", keychain: backend }).read();
	const garbage = Buffer.from("not an identity").toString("base64");
	const mode = await refusal("filler\n", 0o644);
	const plugin = await refusal("AGE-PLUGIN-" + "FILLER-1\n", 0o600);
	const notPostQuantum = await refusal("AGE-SECRET-KEY-" + "1" + "Q".repeat(40) + "\n", 0o600);
	const keychainNotPostQuantum = await messageOf(() => read(keychain(async () => ({ status: "found", keyBase64: garbage }))));
	writeFileSync(join(stateDir, KEYCHAIN_MARK), "marked\n");
	const keychainUnreachable = await messageOf(() => read(keychain(async () => ({ status: "unreachable" }))));
	const missing = join(stateDir, "gone.agekey");
	const envMissing = place(await messageOf(() => createIdentityStore({ stateDir }, { env: { [IDENTITY_ENV]: missing }, keychain: null }).read()), missing);
	const folder = join(root, "folder");
	mkdirSync(folder);
	const notRegular = place(await messageOf(() => readIdentityFile(folder, "linux")), folder);
	if (process.getuid?.() === 0) throw new Error("the cannot-read text needs a non-root user to make an unreadable file");
	const cannotRead = await refusal("filler\n", 0o000);
	return {
		envMissing,
		notRegular,
		cannotRead,
		mode: { digits: "644", text: mode },
		plugin,
		notPostQuantum,
		keychainNotPostQuantum,
		keychainUnreachable,
	};
}

const CRED_DEK = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);
const CRED_NOW = "2026-01-02T03:04:05.000Z";
const CRED_GRANT_TOKEN = "fixture-grant-token-0001";
const CRED_SETS = [
	{ name: "Consumer/Example", value: "fixture-credential-value", meta: { provider: "example", scopes: ["read"] } },
	{ name: "second-name", value: "fixture-valüe-with-non-ascii", meta: {} },
];

type CredRow = Record<string, unknown>;

function hexRow(row: CredRow): CredRow {
	return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value]));
}

export async function credFixture(): Promise<string> {
	const root = mkdtempSync(join(tmpdir(), "dgdb-cred-fixtures-"));
	try {
		const paths = resolveDgPaths({ env: { DG_HOME: root } });
		makeLiveHome(paths);
		let counter = 0;
		const ivs: string[] = [];
		const randomIv = (): Buffer => {
			counter += 1;
			const iv = Buffer.alloc(12, counter);
			ivs.push(iv.toString("hex"));
			return iv;
		};
		const seams = liveSeams(CRED_DEK, { randomIv, now: () => new Date(CRED_NOW), mintToken: () => CRED_GRANT_TOKEN });
		const raw = new Database(join(paths.stateDir, "dg.db"));
		try {
			const rows = (table: string): CredRow[] => (raw.query(`SELECT * FROM ${table} ORDER BY 1`).all() as CredRow[]).map(hexRow);
			const sets = [];
			for (const [index, input] of CRED_SETS.entries()) {
				const writer = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams);
				writer.setCredential(input.name, input.value, input.meta);
				writer.close();
				const row = rows("cred_credentials").find((candidate) => candidate.name === input.name.toLowerCase());
				sets.push({ ...input, ivHex: ivs[index], aad: JSON.stringify({ d: "credentials.value", s: "cred_credentials", r: input.name.toLowerCase(), v: 1 }), row });
			}
			const grantStore = await CredentialStore.open(paths, { keyId: "unused", keySource: "file" }, seams);
			grantStore.createCredentialGrant("fixture-service");
			grantStore.deleteCredential(CRED_SETS[1].name);
			grantStore.close();
			return `${JSON.stringify(
				{
					testOnlyDekHex: Buffer.from(CRED_DEK).toString("hex"),
					now: CRED_NOW,
					sets,
					grant: { prefix: "fixture-service", token: CRED_GRANT_TOKEN, row: rows("cred_grants")[0] },
					afterDelete: { deleted: CRED_SETS[1].name, remaining: rows("cred_credentials").map((row) => row.name) },
				},
				null,
				"\t",
			)}\n`;
		} finally {
			raw.close();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const ACCOUNT_SAMPLES = [
	{ home: "/fixture/home", stateDir: "/fixture/home/.dg" },
	{ home: "/fixture/home", stateDir: "/srv/dg/state" },
	{ home: "/fixture/home", stateDir: "/var/lib/dg/state/" },
	{ home: "/fixture/home", stateDir: "/srv/dg/../other/state" },
];

async function keyIdFor(root: string, dek: Uint8Array, name: string): Promise<string> {
	const db = openDgDb(join(root, "ids", name + ".db"), () => 0);
	try {
		putMeta(db, "dek_wrapped", new Uint8Array([1]));
		const run: AgeRunner = async (_bin, args) => ok(args[0] === "-d" ? dek : new Uint8Array([2]));
		await rewrapDek(db, run, { configDir: join(root, "config") }, fixedStore("unused"));
		return getMeta(db, "dek_id") as string;
	} finally {
		db.close();
	}
}

export async function identityFixture(): Promise<string> {
	const root = mkdtempSync(join(tmpdir(), "dgdb-identity-fixtures-"));
	try {
		const ascending = Uint8Array.from({ length: 32 }, (_, index) => index);
		const repeated = new Uint8Array(32).fill(0x11);
		const keyIds = [];
		for (const [name, dek] of [["ascending", ascending], ["repeated", repeated]] as const) {
			keyIds.push({ testOnlyDekHex: Buffer.from(dek).toString("hex"), id: await keyIdFor(root, dek, name) });
		}
		return `${JSON.stringify(
			{
				age: { ...(await ageTexts(root)), ...(await dekTexts(root)) },
				identity: await identityTexts(root),
				accounts: ACCOUNT_SAMPLES.map((sample) => ({ ...sample, account: keychainAccountFor(sample.stateDir, sample.home) + ":age-identity" })),
				keyIds,
			},
			null,
			"\t",
		)}\n`;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const check = process.argv.includes("--check");
	const at = process.argv.indexOf("--dir");
	const dir = at >= 0 ? (process.argv[at + 1] ?? DGDB_FIXTURE_DIR) : DGDB_FIXTURE_DIR;
	if (!existsSync(dir)) {
		if (check) {
			console.error("stale fixtures: dgdb (missing); run bun scripts/dgdb-fixtures.ts");
			process.exit(1);
		}
		mkdirSync(dir, { recursive: true });
	}
	const emitter = createEmitter(dir, check, (name) => name.endsWith(".json"));
	emitter.emit("core.json", coreFixture());
	emitter.emit("identity.json", await identityFixture());
	emitter.emit("cred.json", await credFixture());
	emitter.finish("run bun scripts/dgdb-fixtures.ts");
	if (check) console.log("dgdb fixtures up to date");
}
