import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "../pkg/common/src/node/dg-paths";
import { liveSeams, makeLiveHome } from "../pkg/dg-daemon/__tests__/dgdb/cred-home";
import { CredentialStore } from "../pkg/dg-daemon/src/store/credentials-store";
import { createEmitter } from "../native/tests/fixture-support";
import { keychainAccountFor } from "../pkg/dg-daemon/src/crypto/keychain-backends";
import type { KeychainBackend } from "../pkg/dg-daemon/src/crypto/key-resolution";
import { Encrypter, Stanza, type Recipient } from "age-encryption";
import { base64nopad } from "@scure/base";
import { AGE_TEXT, AGE_TIMEOUT_MS, ageOps, decryptBytes, spawnAge, type AgeResult, type AgeRunner } from "../pkg/dg-daemon/src/dgdb/age";
import { bytesToHex, hexToBytes, pqIdentityLine, withBadChecksum } from "../pkg/dg-daemon/__tests__/dgdb/pq-line";
import { findRealAge, type RealAge } from "../pkg/dg-daemon/__tests__/dgdb/real-age-bin";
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

type AgeVector = {
	name: string;
	writer: string;
	seed: string;
	fileHex: string;
	plainHex?: string;
	error?: keyof typeof AGE_TEXT;
	dekError?: string;
};

type AgeFixture = {
	texts: Record<string, string>;
	testOnlySeeds: Record<string, string>;
	testOnlyKeyHex: string;
	vectorsSha256: string;
	vectors: AgeVector[];
};

const vectorsDigest = (vectors: readonly AgeVector[]): string => createHash("sha256").update(JSON.stringify(vectors)).digest("hex");

const AGE_SEEDS = { a: "11".repeat(32), b: "22".repeat(32), c: "33".repeat(32) };
const AGE_KEY_HEX = bytesToHex(Uint8Array.from({ length: 32 }, (_, index) => index));
const TYPAGE = "typage-0.3.1";
const patterned = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, index) => (index * 13 + 5) & 0xff);
const swapChar = (byte: number): number => (byte === 0x41 ? 0x42 : 0x41);

function ageVectorFailure(vector: AgeVector, fixture: AgeFixture): Promise<string | undefined> {
	const line = pqIdentityLine(hexToBytes(vector.seed));
	const identity = vector.name.startsWith("bad-checksum") ? withBadChecksum(line) : line;
	return ageOps.unwrap(hexToBytes(vector.fileHex), identity).then(
		(plain) => {
			if (vector.plainHex === undefined) return `${vector.name} opened but expects ${vector.error}`;
			return bytesToHex(plain) === vector.plainHex ? undefined : `${vector.name} opened to other bytes`;
		},
		(error: Error) => {
			if (vector.error === undefined) return `${vector.name} failed with "${error.message}" but expects a plaintext`;
			return error.message === fixture.texts[vector.error] ? undefined : `${vector.name} failed with "${error.message}"`;
		},
	);
}

async function verifyAge(fixture: AgeFixture): Promise<void> {
	const problems: string[] = [];
	if (JSON.stringify(fixture.texts) !== JSON.stringify(AGE_TEXT)) problems.push("texts differ from AGE_TEXT");
	if (JSON.stringify(fixture.testOnlySeeds) !== JSON.stringify(AGE_SEEDS)) problems.push("testOnlySeeds differ from AGE_SEEDS");
	if (fixture.testOnlyKeyHex !== AGE_KEY_HEX) problems.push("testOnlyKeyHex differs from AGE_KEY_HEX");
	if (fixture.vectorsSha256 !== vectorsDigest(fixture.vectors)) problems.push("vectors differ from vectorsSha256");
	for (const vector of fixture.vectors) {
		const failure = await ageVectorFailure(vector, fixture);
		if (failure) problems.push(failure);
	}
	if (problems.length) throw new Error(problems.join("; "));
}

const typageFile = async (plain: Uint8Array, recipients: (string | Recipient)[]): Promise<Uint8Array> => {
	const encrypter = new Encrypter();
	for (const recipient of recipients) encrypter.addRecipient(recipient);
	return encrypter.encrypt(plain);
};

const stanzaRecipient = (args: string[], bodySize: number): Recipient => ({ wrapFileKey: () => [new Stanza(args, patterned(bodySize))] });

function changeAt(file: Uint8Array, index: number, change: (byte: number) => number): Uint8Array {
	const copy = Uint8Array.from(file);
	copy[index] = change(copy[index]);
	return copy;
}

function lineStart(file: Uint8Array, line: number): number {
	let index = 0;
	for (let seen = 0; seen < line; seen++) index = file.indexOf(0x0a, index) + 1;
	return index;
}

function realAgeFile(real: RealAge, plain: Uint8Array, recipients: string[]): Uint8Array {
	const root = mkdtempSync(join(tmpdir(), "dgdb-age-renew-"));
	try {
		writeFileSync(join(root, "plain"), plain);
		writeFileSync(join(root, "recipients"), recipients.join("\n") + "\n");
		real.run("age", ["-e", "-R", join(root, "recipients"), "-o", join(root, "sealed"), join(root, "plain")]);
		return new Uint8Array(readFileSync(join(root, "sealed")));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

async function renewAge(): Promise<AgeFixture> {
	const real = findRealAge();
	if (!real) throw new Error("--renew-age needs age 1.4.0 or later (set DG_AGE_DIR or PATH)");
	const realWriter = `age-${real.version}`;
	const [a, b, c] = await Promise.all(Object.values(AGE_SEEDS).map((seed) => ageOps.recipientOf(pqIdentityLine(hexToBytes(seed)))));
	const key = hexToBytes(AGE_KEY_HEX);
	const made: AgeVector[] = [];
	const add = (name: string, writer: string, file: Uint8Array, outcome: { plain: Uint8Array } | { error: keyof typeof AGE_TEXT }, dekError?: string): Uint8Array => {
		const vector: AgeVector = { name, writer, seed: AGE_SEEDS.a, fileHex: bytesToHex(file) };
		if ("plain" in outcome) vector.plainHex = bytesToHex(outcome.plain);
		else vector.error = outcome.error;
		if (dekError) vector.dekError = dekError;
		made.push(vector);
		return file;
	};
	const opens = { plain: key };
	add("age-one", realWriter, realAgeFile(real, key, [a]), opens);
	add("age-second", realWriter, realAgeFile(real, key, [b, a]), opens);
	const one = add("typage-one", TYPAGE, await typageFile(key, [a]), opens);
	const second = add("typage-second", TYPAGE, await typageFile(key, [b, a]), opens);
	add("unknown-first", TYPAGE, await typageFile(key, [stanzaRecipient(["dg-test-unknown"], 10), a]), opens);
	add("unknown-long-body", TYPAGE, await typageFile(key, [stanzaRecipient(["dg-test-unknown"], 100), a]), opens);
	add("unknown-48-body", TYPAGE, await typageFile(key, [stanzaRecipient(["dg-test-unknown"], 48), a]), opens);
	add("no-match", TYPAGE, await typageFile(key, [b]), { error: "noMatch" });
	add("no-match-two", TYPAGE, await typageFile(key, [b, c]), { error: "noMatch" });
	const shortShare = ["mlkem768x25519", base64nopad.encode(patterned(10))];
	add("bad-pq-stanza", TYPAGE, await typageFile(key, [stanzaRecipient(shortShare, 32), a]), { error: "invalid" });
	add("bad-pq-after-match", TYPAGE, await typageFile(key, [a, stanzaRecipient(shortShare, 32)]), opens);
	add("first-stanza-changed", TYPAGE, changeAt(second, lineStart(second, 2) + 5, swapChar), { error: "invalid" });
	const macAt = Buffer.from(one).indexOf("\n--- ") + 1;
	add("mac-changed", TYPAGE, changeAt(one, macAt + 4 + 5, swapChar), { error: "invalid" });
	add("payload-changed", TYPAGE, changeAt(one, one.length - 1, (byte) => byte ^ 1), { error: "invalid" });
	add("payload-cut", TYPAGE, one.subarray(0, one.length - 1), { error: "invalid" });
	add("bad-version", TYPAGE, changeAt(one, 20, () => 0x32), { error: "invalid" });
	const notAge = add("not-age", "none", new Uint8Array(64), { error: "invalid" });
	add("empty", "none", new Uint8Array(), { error: "invalid" });
	for (const size of [31, 33, 4097]) {
		const plain = patterned(size);
		add(`plain-${size}`, TYPAGE, await typageFile(plain, [a]), { plain }, "wrongLength");
	}
	add("bad-checksum", TYPAGE, one, { error: "badIdentity" });
	add("bad-checksum-not-age", "none", notAge, { error: "badIdentity" });
	const fixture: AgeFixture = { texts: { ...AGE_TEXT }, testOnlySeeds: AGE_SEEDS, testOnlyKeyHex: AGE_KEY_HEX, vectorsSha256: vectorsDigest(made), vectors: made };
	await verifyAge(fixture);
	return fixture;
}

export async function ageFixture(dir: string, renew: boolean): Promise<string> {
	const fixture = renew ? await renewAge() : (JSON.parse(readFileSync(join(dir, "age.json"), "utf8")) as AgeFixture);
	if (!renew) await verifyAge(fixture);
	if (JSON.stringify(fixture).includes("AGE-SECRET-KEY-")) throw new Error("age.json holds an identity line");
	return `${JSON.stringify(fixture, null, "\t")}\n`;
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
	const ageDir = check || existsSync(join(dir, "age.json")) ? dir : DGDB_FIXTURE_DIR;
	let ageFailed = false;
	try {
		emitter.emit("age.json", await ageFixture(ageDir, process.argv.includes("--renew-age")));
	} catch (error) {
		console.error(`age.json: ${(error as Error).message}; run bun scripts/dgdb-fixtures.ts --renew-age`);
		if (!check) process.exit(1);
		ageFailed = true;
		emitter.emit("age.json", "");
	}
	emitter.finish("run bun scripts/dgdb-fixtures.ts");
	if (ageFailed) process.exit(1);
	if (check) console.log("dgdb fixtures up to date");
}
