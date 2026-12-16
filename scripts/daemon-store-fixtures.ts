import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import { createHash } from "node:crypto";
import * as liveCrypto from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FixtureArea } from "./daemon-fixtures";

type Draw = { bytes: (size: number) => Buffer; uuid: () => string };

const NO_DRAW: Draw = {
	bytes: () => {
		throw new Error("unscripted randomBytes draw");
	},
	uuid: () => {
		throw new Error("unscripted randomUUID draw");
	},
};
const realCrypto = { ...liveCrypto };
const REAL: Draw = { bytes: (size) => realCrypto.randomBytes(size), uuid: () => realCrypto.randomUUID() };
let draw: Draw = REAL;

async function withScriptedCrypto<T>(work: () => Promise<T>): Promise<T> {
	mock.module("node:crypto", () => ({
		...realCrypto,
		default: { ...realCrypto },
		randomBytes: (size: number) => draw.bytes(size),
		randomUUID: () => draw.uuid(),
	}));
	try {
		return await work();
	} finally {
		draw = REAL;
		mock.module("node:crypto", () => realCrypto);
	}
}

const RealDate = Date;
let clockMs = 0;
class FakeDate extends RealDate {
	constructor(...args: unknown[]) {
		if (args.length === 0) super(clockMs);
		else super(...(args as [number]));
	}
	static now(): number {
		return clockMs;
	}
}

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;
const seed = (label: string): Buffer => createHash("sha256").update(`dg-store-fixture-${label}`, "utf8").digest();
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const T0 = Date.parse("2026-03-14T09:00:00.000Z");
const iso = (offsetMs: number): string => new RealDate(T0 + offsetMs).toISOString();

const DATA_KEY = Buffer.alloc(32, 0x11);
const MAIN_KEK = seed("kek");

type AadFields = { domain: string; sessionId: string; rowId: string; formatVersion: number };

async function loadCrypto() {
	const envelope = await import("../pkg/dg-daemon/src/crypto/envelope");
	const resolution = await import("../pkg/dg-daemon/src/crypto/key-resolution");
	const keyFile = await import("../pkg/dg-daemon/src/crypto/key-file");
	const backends = await import("../pkg/dg-daemon/src/crypto/keychain-backends");
	return { ...envelope, ...resolution, ...keyFile, ...backends };
}

function messageOf(action: () => unknown): string {
	try {
		action();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("the action was expected to throw");
}

async function messageOfAsync(action: () => Promise<unknown>): Promise<string> {
	try {
		await action();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("the action was expected to throw");
}

type VectorInput = {
	name: string;
	domain: string;
	sessionId: string;
	rowId: string;
	formatVersion: number;
	plaintext: Buffer;
	binary?: boolean;
};

const VECTORS: VectorInput[] = [
	{ name: "message-body-ascii", domain: "message-body", sessionId: "session-1", rowId: "msg-1", formatVersion: 1, plaintext: Buffer.from("hello agent", "utf8") },
	{ name: "message-body-unicode", domain: "message-body", sessionId: "session-1", rowId: "msg-2", formatVersion: 1, plaintext: Buffer.from("h\u00e9llo \u2014 \u4e16\u754c \u{1F600}", "utf8") },
	{ name: "message-body-empty", domain: "message-body", sessionId: "session-1", rowId: "msg-3", formatVersion: 1, plaintext: Buffer.alloc(0) },
	{ name: "message-body-long", domain: "message-body", sessionId: "session-long", rowId: "msg-long", formatVersion: 1, plaintext: Buffer.from("0123456789abcdef".repeat(512), "utf8") },
	{ name: "session-token", domain: "session-token", sessionId: "session-9", rowId: "session-9", formatVersion: 1, plaintext: Buffer.from("tok-abc123", "utf8") },
	{ name: "status-progress", domain: "status-progress", sessionId: "session-1", rowId: "7", formatVersion: 1, plaintext: Buffer.from("awaiting-input", "utf8") },
	{ name: "aad-needs-escapes", domain: "message-body", sessionId: 'a"b\\c/d', rowId: "row\u0007\u001f\n\t\u00e9\u2028\u2029\u{1F600}", formatVersion: 1, plaintext: Buffer.from("escaped ids", "utf8") },
	{ name: "aad-quoted-agent-pair", domain: "agent-message-body", sessionId: JSON.stringify(["from-agent", "to-agent"]), rowId: "agent-row-1", formatVersion: 1, plaintext: Buffer.from("agent to agent", "utf8") },
	{ name: "asset-bytes-binary", domain: "asset-bytes", sessionId: "session-1", rowId: "asset-1", formatVersion: 2, plaintext: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0xc0, 0xaf, 1, 2, 3]), binary: true },
];

async function envelopeFile() {
	const { createCipherBox, buildAad } = await loadCrypto();
	const vectors = VECTORS.map((input, index) => {
		const nonce = seed(`envelope-nonce-${index}`).subarray(0, 12);
		const box = createCipherBox(DATA_KEY, { randomIv: () => Buffer.from(nonce) });
		const fields: AadFields = { domain: input.domain, sessionId: input.sessionId, rowId: input.rowId, formatVersion: input.formatVersion };
		const aad = buildAad(fields);
		const sealed = input.binary ? box.encryptBytes(input.plaintext, aad) : box.encryptRecord(input.plaintext.toString("utf8"), aad);
		return {
			name: input.name,
			domain: input.domain,
			sessionId: input.sessionId,
			rowId: input.rowId,
			formatVersion: input.formatVersion,
			aad: aad.toString("utf8"),
			plaintext: b64(input.plaintext),
			nonce: b64(sealed.iv),
			ciphertext: b64(sealed.ciphertext),
			tag: b64(sealed.tag),
		};
	});
	const box = createCipherBox(DATA_KEY);
	const byName = (name: string) => VECTORS.find((vector) => vector.name === name)!;
	const open = (name: string, aadFields: AadFields, tagChange?: { byteIndex: number; mask: number }): string => {
		const vector = vectors.find((row) => row.name === name)!;
		const tag = Buffer.from(vector.tag, "base64");
		if (tagChange) tag[tagChange.byteIndex] ^= tagChange.mask;
		return messageOf(() => box.decryptRecord(Buffer.from(vector.ciphertext, "base64"), Buffer.from(vector.nonce, "base64"), tag, buildAad(aadFields)));
	};
	const fieldsOf = (name: string): AadFields => {
		const input = byName(name);
		return { domain: input.domain, sessionId: input.sessionId, rowId: input.rowId, formatVersion: input.formatVersion };
	};
	type FailureDef = { name: string; vector: string; kind: "wrongAad" | "tagBit"; aad?: AadFields; byteIndex?: number; mask?: number };
	const failureDefs: FailureDef[] = [
		{ name: "wrong-row-id", vector: "message-body-ascii", kind: "wrongAad", aad: { ...fieldsOf("message-body-ascii"), rowId: "msg-other" } },
		{ name: "wrong-session-id", vector: "message-body-ascii", kind: "wrongAad", aad: { ...fieldsOf("message-body-ascii"), sessionId: "session-other" } },
		{ name: "wrong-domain", vector: "message-body-unicode", kind: "wrongAad", aad: { ...fieldsOf("message-body-unicode"), domain: "command-argv" } },
		{ name: "wrong-format-version", vector: "session-token", kind: "wrongAad", aad: { ...fieldsOf("session-token"), formatVersion: 2 } },
		{ name: "tag-first-bit", vector: "message-body-ascii", kind: "tagBit", byteIndex: 0, mask: 1 },
		{ name: "tag-last-bit", vector: "message-body-long", kind: "tagBit", byteIndex: 15, mask: 128 },
	];
	const failures = failureDefs.map((failure) => {
		const aad = failure.aad ?? fieldsOf(failure.vector);
		const change = failure.kind === "tagBit" ? { byteIndex: failure.byteIndex!, mask: failure.mask! } : undefined;
		return { ...failure, error: open(failure.vector, aad, change) };
	});
	const sample = vectors[0];
	const nonceLengths = [8, 16].map((length) => ({
		length,
		error: messageOf(() =>
			box.decryptRecord(Buffer.from(sample.ciphertext, "base64"), Buffer.alloc(length), Buffer.from(sample.tag, "base64"), buildAad(fieldsOf(sample.name))),
		),
	}));
	return render({
		source: "createCipherBox and buildAad of pkg/dg-daemon/src/crypto/envelope.ts with a fixed data key and injected nonces",
		dataKey: b64(DATA_KEY),
		vectors,
		failures,
		nonceLengths,
	});
}

async function keyWrapFile() {
	const { wrapDataKey, unwrapDataKey, fingerprintKey } = await loadCrypto();
	const wrap = (kek: Buffer, dataKey: Buffer, nonce: Buffer): Buffer => {
		draw = { ...NO_DRAW, bytes: (size) => (size === 12 ? Buffer.from(nonce) : NO_DRAW.bytes(size)) };
		try {
			return wrapDataKey(kek, dataKey);
		} finally {
			draw = REAL;
		}
	};
	const wrapped = [
		{ name: "main", kek: MAIN_KEK, dataKey: DATA_KEY, nonce: seed("wrap-nonce-0").subarray(0, 12) },
		{ name: "other-kek", kek: seed("kek-2"), dataKey: Buffer.alloc(32, 0x22), nonce: seed("wrap-nonce-1").subarray(0, 12) },
		{ name: "zero-bytes", kek: Buffer.alloc(32), dataKey: Buffer.alloc(32), nonce: Buffer.alloc(12) },
	].map((row) => {
		const blob = wrap(row.kek, row.dataKey, row.nonce);
		return { name: row.name, kek: b64(row.kek), dataKey: b64(row.dataKey), nonce: b64(row.nonce), blob: b64(blob), keyId: fingerprintKey(row.kek) };
	});
	const real = Buffer.from(wrapped[0].blob, "base64");
	const wrongKek = seed("wrong-kek");
	return render({
		source: "wrapDataKey, unwrapDataKey and fingerprintKey of pkg/dg-daemon/src/crypto/key-resolution.ts",
		wrapped,
		wrongKek: { kek: b64(wrongKek), blob: wrapped[0].blob, error: messageOf(() => unwrapDataKey(wrongKek, real)) },
		shortBlobs: [0, 5, 11, 12, 13, 27, 28].map((length) => {
			const blob = real.subarray(0, length);
			return { length, kek: b64(MAIN_KEK), blob: b64(blob), error: messageOf(() => unwrapDataKey(MAIN_KEK, Buffer.from(blob))) };
		}),
	});
}

async function keyResolutionFile() {
	const { KeychainEntryExistsError, KeyResolutionRefusedError, RealKeychainInTestError, resolveDataKey, wrapDataKey, fingerprintKey, mintFallbackKeyFile, readFallbackKeyFile } = await loadCrypto();
	const dir = mkdtempSync(join(tmpdir(), "dg-key-texts-"));
	try {
		const keyPath = join(dir, "key");
		const kek = MAIN_KEK;
		draw = { ...NO_DRAW, bytes: (size) => Buffer.alloc(size, 3) };
		const existing = {
			formatVersion: 1,
			keyId: fingerprintKey(kek),
			keySource: "keychain",
			wrappedDataKey: wrapDataKey(kek, DATA_KEY),
		};
		draw = REAL;
		const requiresBackend = await messageOfAsync(() => resolveDataKey({ existing, keyPath, mode: "keychain" }));
		draw = { ...NO_DRAW, bytes: (size) => Buffer.alloc(size, 5) };
		const mintUnreachable = await messageOfAsync(() =>
			resolveDataKey({
				keyPath,
				mode: "keychain",
				keychain: { lookup: async () => ({ status: "absent" }), store: async () => "unreachable" },
			}),
		);
		draw = REAL;
		mintFallbackKeyFile(keyPath, kek, "mode-sample");
		chmodSync(keyPath, 0o644);
		const keyFileMode = messageOf(() => readFallbackKeyFile(keyPath)).replace(keyPath, "<PATH>");
		return render({
			source: "error texts of pkg/dg-daemon/src/crypto/key-resolution.ts, key-file.ts and keychain-backends.ts",
			refused: { recordedSource: "file", recordedKeyId: "k-1", message: new KeyResolutionRefusedError("file", "k-1", []).message },
			entryExists: { source: "keychain", message: new KeychainEntryExistsError("keychain").message },
			keychainRequiresBackend: requiresBackend,
			keychainMintUnreachable: mintUnreachable,
			keyFileMode: { mode: "644", message: keyFileMode },
			realKeychainInTest: new RealKeychainInTestError("<BACKEND>").message,
		});
	} finally {
		draw = REAL;
		rmSync(dir, { recursive: true, force: true });
	}
}

async function keychainAccountsFile() {
	const { keychainAccountFor, keychainAccountsForPaths } = await loadCrypto();
	const { resolveDgPaths } = await import("../pkg/common/src/node/dg-paths");
	const accounts = [
		{ stateDir: "/home/someone/.dg", homeDir: "/home/someone" },
		{ stateDir: "/home/someone/.dg/", homeDir: "/home/someone" },
		{ stateDir: "/tmp/dg-a", homeDir: "/home/someone" },
		{ stateDir: "/tmp/dg-b/", homeDir: "/home/someone" },
		{ stateDir: "/var/lib/dg-state", homeDir: "/home/other" },
	].map((row) => ({ ...row, account: keychainAccountFor(row.stateDir, row.homeDir) }));
	const pairs = [
		{ homeDir: "/home/someone", env: {} as Record<string, string> },
		{ homeDir: "/home/someone", env: { DG_HOME: "/tmp/dg-home" } },
		{ homeDir: "/home/someone", env: { DG_HOME: "/home/someone/.dg" } },
		{ homeDir: "/home/someone", env: { XDG_STATE_HOME: "/tmp/xdg-state" } },
	].map((row) => {
		const paths = resolveDgPaths({ platform: "linux", homeDir: row.homeDir, env: row.env });
		const pair = keychainAccountsForPaths(paths, row.homeDir);
		return { homeDir: row.homeDir, env: row.env, current: pair.current, legacy: pair.legacy };
	});
	return render({ source: "keychainAccountFor and keychainAccountsForPaths of pkg/dg-daemon/src/crypto/keychain-backends.ts", accounts, pairs });
}

async function schemaMasterFile() {
	const { SCHEMA_STEPS } = await import("../pkg/common/src/node/daemon-schema");
	const db = new Database(":memory:", { strict: true });
	for (const step of SCHEMA_STEPS) {
		step.run(db);
		db.run(`PRAGMA user_version = ${step.version}`);
	}
	const rows = db
		.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name <> 'sqlite_sequence' ORDER BY type, name")
		.all();
	const userVersion = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
	db.close();
	return render({ source: "sqlite_master of a database made by SCHEMA_STEPS", userVersion, rows });
}

async function openOutcomesFile() {
	const { CURRENT_SCHEMA_VERSION } = await import("../pkg/common/src/node/daemon-schema");
	const { ForwardOnlyVersionError } = await import("../pkg/common/src/node/sqlite");
	return render({
		source: "ForwardOnlyVersionError of pkg/common/src/node/sqlite.ts",
		schemaUserVersion: CURRENT_SCHEMA_VERSION,
		forwardOnly: { recorded: 17, supported: CURRENT_SCHEMA_VERSION, message: new ForwardOnlyVersionError(17, CURRENT_SCHEMA_VERSION).message },
	});
}

type OpenedStore = Awaited<ReturnType<typeof openStore>>;

async function openStore(dgHome: string, leaseMs: number) {
	const { resolveDgPaths } = await import("../pkg/common/src/node/dg-paths");
	const { ChatStore } = await import("../pkg/dg-daemon/src/store");
	const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	return { paths, store: await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "file", DG_CLAIM_LEASE_MS: String(leaseMs) } }) };
}

type HistoryCase = { name: string; overheadBytes: number; maxRows: number; lengths: number[]; roles: string[]; countsDecrypts: boolean };

const alternate = (count: number): string[] => Array.from({ length: count }, (_, index) => (index % 2 === 0 ? "user" : "agent"));

const HISTORY_CASES: HistoryCase[] = [
	{ name: "uniform-oversize", overheadBytes: 0, maxRows: 100, lengths: Array.from({ length: 50 }, () => 25000), roles: alternate(50), countsDecrypts: true },
	{ name: "mixed-sizes", overheadBytes: 37, maxRows: 100, lengths: Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? 45000 : 15000)), roles: alternate(40), countsDecrypts: false },
	{ name: "row-cap-first", overheadBytes: 0, maxRows: 10, lengths: Array.from({ length: 30 }, () => 100), roles: alternate(30), countsDecrypts: false },
	{ name: "overhead-eats-budget", overheadBytes: 400000, maxRows: 100, lengths: Array.from({ length: 5 }, () => 300000), roles: alternate(5), countsDecrypts: false },
	{ name: "past-first-batch", overheadBytes: 0, maxRows: 450, lengths: Array.from({ length: 450 }, () => 5000), roles: alternate(450), countsDecrypts: false },
];

async function historyTailFile() {
	const { fitHistoryPage } = await import("../pkg/common/src/chat-format");
	const dgHome = mkdtempSync(join(tmpdir(), "dg-history-fixture-"));
	try {
		let counter = 0;
		draw = { bytes: (size) => seed(`history-nonce-${counter++}`).subarray(0, size), uuid: () => NO_DRAW.uuid() };
		clockMs = T0;
		globalThis.Date = FakeDate as unknown as DateConstructor;
		const { store } = await openStoreWithMint(dgHome, 30000);
		try {
			const cases = HISTORY_CASES.map((row) => {
				row.lengths.forEach((length, index) => {
					store.insertMessage({ sessionId: row.name, id: `${row.name}-${index}`, role: row.roles[index] as "user" | "agent", body: "x".repeat(length) });
				});
				const expected = fitHistoryPage(store.peekTail(row.name, row.maxRows), row.overheadBytes).map((message) => message.id);
				const viaRows = store.peekTailForHistory(row.name, row.overheadBytes, row.maxRows).map((message) => message.id);
				if (JSON.stringify(expected) !== JSON.stringify(viaRows)) throw new Error(`history case ${row.name} disagrees between the two reads`);
				return { ...row, expectedIds: expected };
			});
			return render({ source: "fitHistoryPage(peekTail(...)) of the Bun ChatStore; message ids are <name>-<index> and bodies are x repeated length times", cases });
		} finally {
			store.close();
		}
	} finally {
		globalThis.Date = RealDate;
		draw = REAL;
		rmSync(dgHome, { recursive: true, force: true });
	}
}

async function openStoreWithMint(dgHome: string, leaseMs: number) {
	const mint = [DATA_KEY, MAIN_KEK, seed("mint-iv").subarray(0, 12)];
	const previous = draw;
	draw = {
		bytes: (size) => {
			const next = mint.shift();
			if (!next || next.length !== size) {
				draw = previous;
				return previous.bytes(size);
			}
			if (mint.length === 0) draw = previous;
			return Buffer.from(next);
		},
		uuid: previous.uuid,
	};
	const opened = await openStore(dgHome, leaseMs);
	draw = previous;
	return opened;
}

type SessionDef = {
	sessionId: string;
	token: string;
	cwd: string;
	agentIdentity: string;
	friendlyName?: string;
	workset?: string;
	role: string;
	state: string;
	cliAttached: boolean;
	createdAt: number;
	lastActivityAt: number;
	cliQuietSince?: number;
	cliDetachedAt?: number;
	closedAt?: number;
};

type OpDef =
	| { op: "saveSession"; session: SessionDef }
	| { op: "archiveSession"; session: SessionDef; reason: string; at: string }
	| { op: "insertMessage"; sessionId: string; id: string; role: "user" | "agent"; body: string; at: string; attachmentId?: string; subagentName?: string }
	| { op: "insertStatusEvent"; sessionId: string; state: string; at: string }
	| { op: "claimNext"; sessionId: string; at: string }
	| { op: "ack"; sessionId: string; claimFrom?: number; claimId?: string; at: string }
	| { op: "pruneMessages"; limit: number }
	| { op: "pruneArchive"; at: string; maxRows: number; ttlMs: number }
	| { op: "recoverStaleClaims" }
	| { op: "insertAgentMessage"; sessionId: string; senderIdentity: string; recipientIdentity: string; id: string; body: string; at: string }
	| { op: "claimNextAgentMessage"; identity: string; sessionId: string; at: string }
	| { op: "ackAgentMessage"; identity: string; claimFrom?: number; claimId?: string; at: string }
	| { op: "pruneAgentMessages"; at: string }
	| { op: "saveCommandManifest"; sessionId: string; commands: unknown[]; subagents: string[]; at: string };

type AgentRead = { identity: string; sessionId: string };
type ScenarioDef = { name: string; claimLeaseMs: number; ops: OpDef[]; agentReads?: AgentRead[]; manifestReads?: string[] };

const session = (sessionId: string, extra: Partial<SessionDef> = {}): SessionDef => ({
	sessionId,
	token: `token-${sessionId}-secret-value`,
	cwd: `/work/${sessionId}`,
	agentIdentity: "claude",
	role: "agent",
	state: "active",
	cliAttached: false,
	createdAt: T0 + 500,
	lastActivityAt: T0 + 900,
	...extra,
});

const message = (sessionId: string, id: string, role: "user" | "agent", body: string, offset: number, extra: { attachmentId?: string; subagentName?: string } = {}): OpDef => ({
	op: "insertMessage",
	sessionId,
	id,
	role,
	body,
	at: iso(offset),
	...extra,
});

const SCENARIOS: ScenarioDef[] = [
	{
		name: "message-lifecycle",
		claimLeaseMs: 30000,
		ops: [
			message("life-1", "m1", "user", "first question", 1000),
			message("life-1", "m2", "user", "second question with an attachment", 2000, { attachmentId: "att-1" }),
			message("life-1", "m3", "agent", "an answer from a subagent", 3000, { subagentName: "reviewer" }),
			{ op: "claimNext", sessionId: "life-1", at: iso(4000) },
			{ op: "claimNext", sessionId: "life-1", at: iso(5000) },
			{ op: "ack", sessionId: "life-1", claimFrom: 3, at: iso(6000) },
			{ op: "ack", sessionId: "life-1", claimId: "not-a-real-claim", at: iso(6500) },
			{ op: "claimNext", sessionId: "life-1", at: iso(7000) },
			{ op: "ack", sessionId: "life-1", claimFrom: 4, at: iso(8000) },
			{ op: "claimNext", sessionId: "life-1", at: iso(9000) },
			message("life-2", "n1", "user", "another session", 10000),
			{ op: "claimNext", sessionId: "life-2", at: iso(11000) },
		],
	},
	{
		name: "lease-reclaim",
		claimLeaseMs: 200,
		ops: [
			message("lease-1", "l1", "user", "claimed and never acked", 1000),
			{ op: "claimNext", sessionId: "lease-1", at: iso(2000) },
			{ op: "claimNext", sessionId: "lease-1", at: iso(2100) },
			{ op: "claimNext", sessionId: "lease-1", at: iso(2500) },
			{ op: "ack", sessionId: "lease-1", claimFrom: 1, at: iso(2600) },
			{ op: "ack", sessionId: "lease-1", claimFrom: 3, at: iso(2700) },
			{ op: "claimNext", sessionId: "lease-1", at: iso(9000) },
		],
	},
	{
		name: "status-events",
		claimLeaseMs: 30000,
		ops: [
			{ op: "insertStatusEvent", sessionId: "status-1", state: "running", at: iso(1000) },
			{ op: "insertStatusEvent", sessionId: "status-1", state: "awaiting-input", at: iso(2000) },
			{ op: "insertStatusEvent", sessionId: "status-2", state: "running", at: iso(2500) },
			{ op: "insertStatusEvent", sessionId: "status-1", state: "agent-gone", at: iso(3000) },
		],
	},
	{
		name: "sessions-archive",
		claimLeaseMs: 30000,
		ops: [
			{ op: "saveSession", session: session("keep-1", { friendlyName: "amber-otter", workset: "w1", cliAttached: true, cliQuietSince: T0 + 700, cliDetachedAt: T0 + 800 }) },
			{ op: "saveSession", session: session("keep-2", { role: "orchestrator" }) },
			{ op: "saveSession", session: session("gone-1", { friendlyName: "quiet-heron" }) },
			{ op: "saveSession", session: session("gone-2") },
			{ op: "saveSession", session: session("keep-1", { lastActivityAt: T0 + 1500, cliAttached: false }) },
			message("gone-1", "g1", "user", "message of a session that gets archived", 1000),
			message("gone-2", "g2", "agent", "another archived session message", 1100),
			{ op: "archiveSession", session: session("gone-1", { state: "closed", closedAt: T0 + 2000 }), reason: "expired", at: iso(2100) },
			{ op: "archiveSession", session: session("gone-2", { state: "closed" }), reason: "closed", at: iso(3000) },
			{ op: "pruneArchive", at: iso(3500), maxRows: 100, ttlMs: 1_000_000 },
			{ op: "pruneArchive", at: iso(4000), maxRows: 1, ttlMs: 1_000_000 },
			{ op: "pruneArchive", at: iso(5000), maxRows: 100, ttlMs: 1000 },
		],
	},
	{
		name: "prune-and-recover",
		claimLeaseMs: 30000,
		ops: [
			...Array.from({ length: 8 }, (_, index) => message("prune-1", `p${index}`, index % 2 === 0 ? "agent" : "user", `row ${index}`, 1000 + index * 100)),
			{ op: "claimNext", sessionId: "prune-1", at: iso(3000) },
			{ op: "ack", sessionId: "prune-1", claimFrom: 8, at: iso(3100) },
			{ op: "claimNext", sessionId: "prune-1", at: iso(3200) },
			{ op: "pruneMessages", limit: 3 },
			{ op: "pruneMessages", limit: 3 },
			{ op: "recoverStaleClaims" },
			{ op: "recoverStaleClaims" },
			{ op: "claimNext", sessionId: "prune-1", at: iso(4000) },
		],
	},
	{
		name: "odd-ids",
		claimLeaseMs: 30000,
		ops: [
			message('quote"s', 'id"quote', "user", "body with \"quotes\" and \\ backslash", 1000),
			message("uni\u00e9", "row-\u00e9-\u2028-\u{1F600}", "user", "unicode id row \u4e16\u754c", 2000, { attachmentId: "att-\u00e9" }),
			message("ctl\u0007", "row\u001f\ttab", "agent", "control characters in ids", 3000),
			{ op: "claimNext", sessionId: 'quote"s', at: iso(4000) },
			{ op: "claimNext", sessionId: "uni\u00e9", at: iso(5000) },
			{ op: "insertStatusEvent", sessionId: "uni\u00e9", state: "running", at: iso(6000) },
			{ op: "saveSession", session: session("sess-\u00e9\u{1F600}", { friendlyName: "caf\u00e9", token: "tok-\u00e9\"\\" }) },
		],
	},
];

const DAY_MS = 24 * 60 * 60 * 1000;
const agentMessage = (sessionId: string, from: string, to: string, id: string, body: string, offset: number): OpDef => ({
	op: "insertAgentMessage",
	sessionId,
	senderIdentity: from,
	recipientIdentity: to,
	id,
	body,
	at: iso(offset),
});
const claimAgent = (identity: string, sessionId: string, offset: number): OpDef => ({ op: "claimNextAgentMessage", identity, sessionId, at: iso(offset) });
const manifest = (sessionId: string, commands: unknown[], subagents: string[], offset: number): OpDef => ({ op: "saveCommandManifest", sessionId, commands, subagents, at: iso(offset) });

SCENARIOS.push(
	{
		name: "agent-messages",
		claimLeaseMs: 200,
		ops: [
			agentMessage("s-a", "alpha", "beta", "am-1", "hello beta", 1000),
			agentMessage("s-a", "alpha", "beta", "am-2", "second \u00e9 \u{1F600}", 1100),
			agentMessage("s-b", "beta", "alpha", "am-3", "reply", 1200),
			agentMessage("s-a", "alpha", "alpha", "am-4", "note to self", 1300),
			claimAgent("beta", "s-b", 2000),
			claimAgent("beta", "s-b", 2050),
			claimAgent("beta", "s-b", 2100),
			{ op: "ackAgentMessage", identity: "beta", claimFrom: 4, at: iso(2200) },
			{ op: "ackAgentMessage", identity: "gamma", claimFrom: 5, at: iso(2250) },
			claimAgent("alpha", "s-a", 2300),
			claimAgent("alpha", "s-a", 2350),
			claimAgent("beta", "s-b", 2500),
			{ op: "recoverStaleClaims" },
			{ op: "pruneAgentMessages", at: iso(7 * DAY_MS + 1150) },
		],
		agentReads: [
			{ identity: "alpha", sessionId: "s-other" },
			{ identity: "alpha", sessionId: "s-other" },
		],
	},
	{
		name: "command-manifests",
		claimLeaseMs: 30000,
		ops: [
			manifest("s-1", [{ label: "Status", params: [], argv: ["git", "status"], extra: { kept: true } }], ["reviewer", "scribe"], 1000),
			manifest("s-2", [{ label: "Build", params: [{ name: "target", type: "string" }], argv: ["make", "{{target}}"] }], [], 1100),
			manifest("s-1", [{ label: "Status again \u00e9", params: [], argv: ["git", "status", "--short"] }], ["reviewer"], 1200),
		],
		manifestReads: ["s-1", "s-2"],
	},
);

const claimUuid = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const cellOf = (value: unknown): unknown => (value instanceof Uint8Array ? { blob: b64(value) } : value);

const TABLE_ORDER: Record<string, string> = {
	archived_sessions: "id",
	crypto_meta: "id",
	messages: "seq",
	sessions: "id",
	status_events: "seq",
	agent_messages: "seq",
	command_manifests: "session_id",
};

function dumpTables(dbPath: string) {
	const db = new Database(dbPath, { readonly: true });
	try {
		const tables: Record<string, { orderBy: string; rows: unknown[] }> = {};
		for (const [table, orderBy] of Object.entries(TABLE_ORDER)) {
			const rows = (db.query(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all() as Record<string, unknown>[]).map((row) =>
				Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cellOf(value)])),
			);
			tables[table] = { orderBy, rows };
		}
		return tables;
	} finally {
		db.close();
	}
}

const sessionJson = (record: SessionDef): Record<string, unknown> => ({ ...record });

async function runScenario(def: ScenarioDef): Promise<string> {
	const dgHome = mkdtempSync(join(tmpdir(), "dg-scenario-fixture-"));
	const nonces: Buffer[] = [];
	const uuids: string[] = [];
	try {
		clockMs = T0;
		globalThis.Date = FakeDate as unknown as DateConstructor;
		const { paths, store } = await openStoreWithMint(dgHome, def.claimLeaseMs);
		const meta = store.cryptoMeta();
		const keyFile = JSON.parse(readFileSync(paths.keyPath, "utf8")) as { keyBase64: string; keyId: string };
		draw = {
			bytes: (size) => {
				if (size !== 12) throw new Error(`scenario ${def.name} drew ${size} random bytes`);
				const nonce = seed(`${def.name}-nonce-${nonces.length}`).subarray(0, 12);
				nonces.push(Buffer.from(nonce));
				return Buffer.from(nonce);
			},
			uuid: () => {
				const next = claimUuid(uuids.length + 1);
				uuids.push(next);
				return next;
			},
		};
		const results: unknown[] = [];
		const claimResults: Record<number, string> = {};
		const messageSessions = new Set<string>();
		const eventSessions = new Set<string>();
		def.ops.forEach((op, index) => {
			if ("at" in op) clockMs = Date.parse(op.at);
			let result: unknown = null;
			switch (op.op) {
				case "saveSession":
					store.saveSession(op.session as never);
					break;
				case "archiveSession":
					store.archiveSession(op.session as never, op.reason);
					break;
				case "insertMessage":
					messageSessions.add(op.sessionId);
					result = store.insertMessage({ sessionId: op.sessionId, id: op.id, role: op.role, body: op.body, attachmentId: op.attachmentId, subagentName: op.subagentName });
					break;
				case "insertStatusEvent":
					eventSessions.add(op.sessionId);
					result = store.insertStatusEvent({ sessionId: op.sessionId, state: op.state as never });
					break;
				case "claimNext": {
					const claimed = store.claimNext(op.sessionId);
					if (claimed) claimResults[index] = claimed.claimId;
					result = claimed ?? null;
					break;
				}
				case "ack": {
					const claimId = op.claimId ?? claimResults[op.claimFrom!];
					if (claimId === undefined) throw new Error(`scenario ${def.name} op ${index} acks a claim that was never made`);
					result = store.ack(op.sessionId, claimId);
					break;
				}
				case "pruneMessages":
					result = store.pruneMessages(op.limit);
					break;
				case "pruneArchive":
					result = store.pruneArchive(Date.parse(op.at), { maxRows: op.maxRows, ttlMs: op.ttlMs });
					break;
				case "recoverStaleClaims":
					result = store.recoverStaleClaims();
					break;
				case "insertAgentMessage":
					result = store.insertAgentMessage({
						senderSessionId: op.sessionId,
						senderIdentity: op.senderIdentity,
						recipientIdentity: op.recipientIdentity,
						id: op.id,
						body: op.body,
					});
					break;
				case "claimNextAgentMessage": {
					const claimed = store.claimNextAgentMessage(op.identity, op.sessionId);
					if (claimed) claimResults[index] = claimed.claimId;
					result = claimed ?? null;
					break;
				}
				case "ackAgentMessage": {
					const claimId = op.claimId ?? claimResults[op.claimFrom!];
					if (claimId === undefined) throw new Error(`scenario ${def.name} op ${index} acks a claim that was never made`);
					result = store.ackAgentMessage(op.identity, claimId);
					break;
				}
				case "pruneAgentMessages":
					result = store.pruneAgentMessages(new Date());
					break;
				case "saveCommandManifest":
					store.saveCommandManifest({ sessionId: op.sessionId, commands: op.commands as never, subagentNames: op.subagents });
					break;
			}
			results.push(result === undefined ? null : result);
		});
		const outOps = def.ops.map((op, index) => {
			if (op.op === "saveSession" || op.op === "archiveSession") return { ...op, session: sessionJson(op.session) };
			if (op.op === "ack") return { op: op.op, sessionId: op.sessionId, claimId: op.claimId ?? claimResults[op.claimFrom!], at: op.at };
			if (op.op === "ackAgentMessage") return { op: op.op, identity: op.identity, claimId: op.claimId ?? claimResults[op.claimFrom!], at: op.at };
			return op;
		});
		const tables = dumpTables(paths.dbPath);
		const reads = {
			sessions: store.loadSessions(),
			messages: Object.fromEntries([...messageSessions].map((id) => [id, store.peekAll(id)])),
			statusEvents: Object.fromEntries([...eventSessions].map((id) => [id, store.peekStatusEvents(id)])),
			...(def.agentReads === undefined
				? {}
				: {
						agentMessages: def.agentReads.map((read) => {
							const claimed = store.claimNextAgentMessage(read.identity, read.sessionId);
							if (!claimed) throw new Error(`scenario ${def.name} reads no agent message for ${read.identity}`);
							return { ...read, id: claimed.id, from: claimed.from, to: claimed.to, body: claimed.body };
						}),
					}),
			...(def.manifestReads === undefined
				? {}
				: {
						manifests: Object.fromEntries(
							def.manifestReads.map((sessionId) => [sessionId, { commands: store.getCommandManifest(sessionId), subagents: store.getSubagentNames(sessionId) }]),
						),
					}),
		};
		store.close();
		return render({
			source: "the Bun ChatStore with a fixed key, a fixed clock, fixed claim ids and injected nonces",
			name: def.name,
			kek: keyFile.keyBase64,
			keyId: keyFile.keyId,
			dataKey: b64(DATA_KEY),
			wrapped: b64(meta.wrappedDataKey),
			keySource: meta.keySource,
			formatVersion: meta.formatVersion,
			openAt: iso(0),
			claimLeaseMs: def.claimLeaseMs,
			nonces: nonces.map(b64),
			uuids,
			ops: outOps,
			results,
			tables,
			reads,
		});
	} finally {
		globalThis.Date = RealDate;
		draw = REAL;
		rmSync(dgHome, { recursive: true, force: true });
	}
}

export const storeArea: FixtureArea = {
	name: "store",
	dirs: ["crypto", "db", "db/scenarios"],
	files: () =>
		withScriptedCrypto(async () => {
			const files: Record<string, string> = {
				"crypto/envelope.json": await envelopeFile(),
				"crypto/key-wrap.json": await keyWrapFile(),
				"crypto/key-resolution.json": await keyResolutionFile(),
				"crypto/keychain-accounts.json": await keychainAccountsFile(),
				"db/schema-master.json": await schemaMasterFile(),
				"db/open-outcomes.json": await openOutcomesFile(),
				"db/history-tail.json": await historyTailFile(),
			};
			for (const def of SCENARIOS) files[`db/scenarios/${def.name}.json`] = await runScenario(def);
			return files;
		}),
};
