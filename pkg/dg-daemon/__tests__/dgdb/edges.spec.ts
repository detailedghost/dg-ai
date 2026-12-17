import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RealKeychainInTestError } from "../../src/crypto/keychain-backends";
import {
	AgeError,
	decryptBytes,
	encryptBytes,
	generateIdentity,
	isPqIdentity,
	isPqRecipient,
	parseAgeVersion,
	parseRecipients,
	recipientOf,
	spawnAge,
	type AgeRunner,
} from "../../src/dgdb/age";
import { backupSources, createBackups, listBackups, restoreBackup, verifyBackup } from "../../src/dgdb/backup";
import { DgDbForwardOnlyError, openDgDb } from "../../src/dgdb/db";
import { ensureAgeKey } from "../../src/dgdb/dek";
import { createIdentityStore, readIdentityFile } from "../../src/dgdb/identity";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { fakeAge } from "./fake-age";

const ORIGINAL_AGE_DIR = process.env.DG_AGE_DIR;

afterEach(() => {
	removeTempDirs();
	if (ORIGINAL_AGE_DIR === undefined) delete process.env.DG_AGE_DIR;
	else process.env.DG_AGE_DIR = ORIGINAL_AGE_DIR;
});

const PQ = "age1pq1" + "q".repeat(60);
const garbage = (stdout: string): AgeRunner => async () => ({ code: 0, stdout: new TextEncoder().encode(stdout), stderr: "" });

describe("spawnAge", () => {
	const posix = process.platform === "win32" ? it.skip : it;

	posix("passes stdin and arguments, and returns stdout, stderr and the exit code", async () => {
		const dir = makeTempDir("dg-spawn-");
		const script = join(dir, "age");
		writeFileSync(script, "#!/bin/sh\necho \"args:$*\"\ncat\necho oops >&2\nexit 3\n", { mode: 0o755 });
		process.env.DG_AGE_DIR = dir;
		const result = await spawnAge("age", ["-x", "y"], "from-stdin");
		expect(result.code).toBe(3);
		expect(new TextDecoder().decode(result.stdout)).toBe("args:-x y\nfrom-stdin");
		expect(result.stderr).toBe("oops\n");
		const bytes = await spawnAge("age", [], new Uint8Array([104, 105]));
		expect(new TextDecoder().decode(bytes.stdout)).toContain("hi");
	});

	posix("runs with no stdin when none is given", async () => {
		const dir = makeTempDir("dg-spawn-");
		writeFileSync(join(dir, "age"), "#!/bin/sh\necho done\n", { mode: 0o755 });
		process.env.DG_AGE_DIR = dir;
		expect(new TextDecoder().decode((await spawnAge("age", [])).stdout)).toBe("done\n");
	});

	it("says how to install age when the program is missing", async () => {
		process.env.DG_AGE_DIR = join(makeTempDir("dg-spawn-"), "nowhere");
		await expect(spawnAge("age", ["--version"])).rejects.toThrow("is not a file; install age 1.4.0 or later");
	});
});

describe("age edges", () => {
	it("parses whole version numbers", () => {
		expect(parseAgeVersion("v10.20.30")).toEqual([10, 20, 30]);
		expect(parseAgeVersion("v1.2.34")).toEqual([1, 2, 34]);
	});

	it("matches keys whole, not as a part of a longer string", () => {
		expect(isPqRecipient("x" + PQ)).toBe(false);
		expect(isPqRecipient(PQ + "!")).toBe(false);
		expect(isPqRecipient("age1pq1" + "q".repeat(39))).toBe(false);
		expect(isPqIdentity("x" + "AGE-SECRET-KEY-PQ-1" + "Q".repeat(30))).toBe(false);
		expect(isPqIdentity("AGE-SECRET-KEY-PQ-1" + "Q".repeat(30) + "!")).toBe(false);
		expect(isPqIdentity("AGE-SECRET-KEY-PQ-1" + "Q".repeat(19))).toBe(false);
	});

	it("trims recipient lines", () => {
		expect(parseRecipients("  " + PQ + "  \n")).toEqual([PQ]);
	});

	it("names the failing step and the first line of age's complaint", async () => {
		const run = fakeAge();
		const made = await generateIdentity(run);
		const other = await generateIdentity(run);
		const dir = makeTempDir("dg-edge-");
		writeFileSync(join(dir, "r"), made.recipient + "\n");
		const sealed = await encryptBytes(run, new Uint8Array([1]), join(dir, "r"));
		await expect(decryptBytes(run, sealed, other.identity)).rejects.toThrow("age decrypt failed: no identity matched any of the recipients");
		const failing = async () => ({ code: 2, stdout: new Uint8Array(), stderr: "bad flag\nmore" });
		await expect(generateIdentity(failing)).rejects.toThrow("age-keygen -pq failed: bad flag");
	});

	it("refuses output that is not a post-quantum pair", async () => {
		await expect(generateIdentity(garbage("# public key: x\nAGE-SECRET-KEY-1ABC\n"))).rejects.toThrow("did not return a post-quantum identity");
		await expect(recipientOf(garbage("age1" + "q".repeat(58)), "AGE-SECRET-KEY-PQ-1" + "Q".repeat(30))).rejects.toThrow("not a post-quantum key");
		const first = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(30);
		const made = await generateIdentity(async (_bin, args) => ({
			code: 0,
			stdout: new TextEncoder().encode(args[0] === "-y" ? PQ + "\n" : "# c\n" + first + "\n"),
			stderr: "",
		}));
		expect(made).toEqual({ identity: first, recipient: PQ });
	});

	it("decrypts from a private temp file that is gone afterwards, and sends the identity on stdin", async () => {
		const inner = fakeAge();
		const seen: { mode?: number; dirMode?: number; stdin?: string } = {};
		const run: AgeRunner = async (bin, args, stdin) => {
			if (args[0] === "-d") {
				const file = args[args.length - 1];
				seen.mode = statSync(file).mode & 0o777;
				seen.dirMode = statSync(join(file, "..")).mode & 0o777;
				seen.stdin = String(stdin);
			}
			return inner(bin, args, stdin);
		};
		const made = await generateIdentity(run);
		const dir = makeTempDir("dg-edge-");
		writeFileSync(join(dir, "r"), made.recipient + "\n");
		const sealed = await encryptBytes(run, new Uint8Array([7]), join(dir, "r"));
		await decryptBytes(run, sealed, made.identity);
		expect(seen).toEqual({ mode: 0o600, dirMode: 0o700, stdin: made.identity + "\n" });
		const used = (inner.calls.find((call) => call[1] === "-d") as string[]).at(-1) as string;
		expect(existsSync(used)).toBe(false);
		expect(existsSync(join(used, ".."))).toBe(false);
	});
});

describe("db messages", () => {
	it("names the domain and both versions", () => {
		const error = new DgDbForwardOnlyError("stat", 3, 2);
		expect(error.message).toBe('dg.db domain "stat" is at version 3, newer than this build supports (2); upgrade dg');
		expect(error.name).toBe("DgDbForwardOnlyError");
	});
});

describe("identity edges", () => {
	it("trims the identity line and names the path and mode when it refuses", () => {
		const file = join(makeTempDir("dg-id-"), "k");
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		writeFileSync(file, "   " + id + "   \n", { mode: 0o600 });
		expect(readIdentityFile(file)).toBe(id);
		chmodSync(file, 0o640);
		expect(() => readIdentityFile(file)).toThrow("age identity " + file + " has mode 640, expected 600; refusing to read it");
		chmodSync(file, 0o600);
		writeFileSync(file, "x\n");
		expect(() => readIdentityFile(file)).toThrow("age identity " + file + " is not a post-quantum identity");
	});

	it("writes the identity with one trailing newline and reads a directory in its way as an error", async () => {
		const stateDir = join(makeTempDir("dg-id-"), "state");
		const store = createIdentityStore({ stateDir }, { env: {}, keychain: null });
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		await store.write(id);
		expect(readIdentityFile(join(stateDir, "identity.agekey"))).toBe(id);
		const blocked = join(makeTempDir("dg-id-"), "state");
		mkdirSync(join(blocked, "identity.agekey"), { recursive: true });
		await expect(createIdentityStore({ stateDir: blocked }, { env: {}, keychain: null }).read()).rejects.toThrow();
	});

	it("uses the OS keychain on linux, macOS and Windows by default, and none elsewhere", async () => {
		for (const platform of ["linux", "darwin", "win32"] as const) {
			await expect(createIdentityStore({ stateDir: "/s" }, { env: {}, platform }).read()).rejects.toThrow(RealKeychainInTestError);
		}
		const store = createIdentityStore({ stateDir: makeTempDir("dg-id-") }, { env: {}, platform: "freebsd" });
		expect(await store.read()).toBeUndefined();
	});

	it("reads DG_AGE_IDENTITY from the real environment when no env is given", async () => {
		const file = join(makeTempDir("dg-id-"), "k");
		const id = "AGE-SECRET-KEY-PQ-1" + "Q".repeat(40);
		writeFileSync(file, id + "\n", { mode: 0o600 });
		process.env.DG_AGE_IDENTITY = file;
		try {
			const store = createIdentityStore({ stateDir: "/unused" }, { keychain: null });
			expect(await store.read()).toEqual({ identity: id, source: "env" });
		} finally {
			delete process.env.DG_AGE_IDENTITY;
		}
	});
});

async function host() {
	const root = makeTempDir("dg-bk-edge-");
	const paths = {
		configDir: join(root, "config"),
		stateDir: join(root, "state"),
		dbPath: join(root, "state", "daemon", "daemon.db"),
		credentialsDbPath: join(root, "state", "daemon", "credentials.db"),
		memoryDbPath: join(root, "state", "agents", "memory.db"),
		phoneRoot: join(root, "state", "phone"),
	};
	const run = fakeAge();
	const store = createIdentityStore(paths, { env: {}, keychain: null });
	await ensureAgeKey(run, paths, store);
	openDgDb(join(paths.stateDir, "dg.db")).close();
	return { root, paths, run, store };
}

describe("backup edges", () => {
	it("names every store, in order, when they all exist", async () => {
		const { paths } = await host();
		for (const file of [paths.dbPath, paths.credentialsDbPath, paths.memoryDbPath, join(paths.phoneRoot, "phone.db")]) {
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, "");
		}
		expect(backupSources(paths)).toEqual([
			{ name: "dg", path: join(paths.stateDir, "dg.db") },
			{ name: "daemon", path: paths.dbPath },
			{ name: "credentials", path: paths.credentialsDbPath },
			{ name: "memory", path: paths.memoryDbPath },
			{ name: "phone", path: join(paths.phoneRoot, "phone.db") },
		]);
	});

	it("orders by time, newest first, then by name; and rejects odd file names", async () => {
		const { paths } = await host();
		const dir = join(paths.stateDir, "backup");
		mkdirSync(dir, { recursive: true });
		const names = [
			"dg-20261201T000000Z",
			"dg-20261203T000000Z",
			"phone-20261203T000000Z",
			"dg-20261202T000000Z",
			"Dg-20261204T000000Z",
			"dg-20261204T000000Zx",
			"x" + "a".repeat(32) + "-20261204T000000Z",
		];
		for (const name of names) {
			writeFileSync(join(dir, name + (name.endsWith("Zx") ? "" : ".db.age")), "x");
		}
		writeFileSync(join(dir, "dg-20261205T000000Z.db.age.part"), "x");
		expect(listBackups(paths).map((b) => b.name + ":" + b.stamp)).toEqual([
			"dg:20261203T000000Z",
			"phone:20261203T000000Z",
			"dg:20261202T000000Z",
			"dg:20261201T000000Z",
		]);
	});

	it("snapshots a database whose path has a quote, and leaves no scratch folder behind", async () => {
		const { paths, run } = await host();
		const before = readdirSync(tmpdir()).filter((name) => name.startsWith("dg-backup-")).length;
		mkdirSync(join(paths.stateDir, "daemon"), { recursive: true });
		const quoted = join(paths.stateDir, "daemon", "o'brien.db");
		const { Database } = await import("bun:sqlite");
		const q = new Database(quoted);
		q.run("CREATE TABLE t (a)");
		q.close();
		const made = await createBackups(run, { ...paths, dbPath: quoted });
		expect(made.map((m) => m.name)).toEqual(["dg", "daemon"]);
		expect(readdirSync(tmpdir()).filter((name) => name.startsWith("dg-backup-")).length).toBe(before);
		expect(statSync(made[0].file).mode & 0o777).toBe(0o600);
		expect(existsSync(made[0].file + ".part")).toBe(false);
	});

	it("verifies only files that are at least 200 bytes and start with the age header", async () => {
		const { paths, run } = await host();
		const dir = join(paths.stateDir, "backup");
		mkdirSync(dir, { recursive: true });
		const head = "age-encryption.org/v1\n";
		const edge = join(dir, "dg-20261201T000000Z.db.age");
		writeFileSync(edge, head + "x".repeat(200 - head.length));
		await verifyBackup(run, edge);
		writeFileSync(edge, head + "x".repeat(199 - head.length));
		await expect(verifyBackup(run, edge)).rejects.toThrow(edge + " is not an age file");
		writeFileSync(edge, "age-encryption.org/v2\n" + "x".repeat(300));
		await expect(verifyBackup(run, edge)).rejects.toThrow("not an age file");
	});

	it("reports a decrypted file that is not a database", async () => {
		const { paths, run, store } = await host();
		const recipients = join(paths.configDir, "age-recipients.txt");
		const plain = join(paths.stateDir, "plain.db");
		writeFileSync(plain, "not a database at all, just text");
		const sealed = join(paths.stateDir, "backup", "dg-20261201T000000Z.db.age");
		mkdirSync(join(paths.stateDir, "backup"), { recursive: true });
		const { encryptFile } = await import("../../src/dgdb/age");
		await encryptFile(run, plain, sealed, recipients);
		await expect(verifyBackup(run, sealed, (await store.read())!.identity)).rejects.toThrow();
	});

	it("never restores over any live store and leaves the restored file private", async () => {
		const { paths, run, store, root } = await host();
		const [made] = await createBackups(run, paths);
		const identity = (await store.read())!.identity;
		for (const live of [paths.credentialsDbPath, paths.memoryDbPath, join(paths.phoneRoot, "phone.db")]) {
			await expect(restoreBackup(run, paths, made.file, live, identity)).rejects.toThrow(live + " is a live store file; restore to a new path");
		}
		const out = join(root, "r.db");
		await restoreBackup(run, paths, made.file, out, identity);
		expect(statSync(out).mode & 0o777).toBe(0o600);
		await expect(restoreBackup(run, paths, made.file, out, identity)).rejects.toThrow(out + " already exists");
	});

	it("keeps AgeError as the error type for backup failures", async () => {
		const { paths, run } = await host();
		await expect(verifyBackup(run, join(paths.stateDir, "dg.db"))).rejects.toBeInstanceOf(AgeError);
	});
});
