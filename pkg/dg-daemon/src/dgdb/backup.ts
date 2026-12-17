import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
	chmodSync,
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readSync,
	closeSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { ensurePrivateDir, stateRoot, type DgPaths } from "@dg/common/node";
import { AgeError, decryptFile, encryptFile, type AgeRunner } from "./age";
import { dgDbPath } from "./db";
import { readRecipients, recipientsPath } from "./dek";

export const DEFAULT_KEEP = 14;
const AGE_MAGIC = "age-encryption.org/v1\n";
const NAME = /^([a-z][a-z0-9_]{0,31})-(\d{8}T\d{6}Z)\.db\.age$/;

type BackupPaths = Pick<DgPaths, "stateDir" | "configDir" | "dbPath" | "credentialsDbPath" | "memoryDbPath" | "phoneRoot">;
export type BackupSource = { name: string; path: string };
export type BackupFile = { name: string; stamp: string; file: string; bytes: number };

const statDbPath = (): string => join(stateRoot(), "stat", "stat.db");

export const backupDir = (paths: Pick<DgPaths, "stateDir">): string => join(paths.stateDir, "backup");

/** dg.db plus any legacy store file that still exists (daemon, credentials, memory, phone, stat); each becomes its own .db.age. `only` limits the sets by name. */
export function backupSources(paths: BackupPaths, only?: readonly string[]): BackupSource[] {
	const all: BackupSource[] = [
		{ name: "dg", path: dgDbPath(paths) },
		{ name: "daemon", path: paths.dbPath },
		{ name: "credentials", path: paths.credentialsDbPath },
		{ name: "memory", path: paths.memoryDbPath },
		{ name: "phone", path: join(paths.phoneRoot, "phone.db") },
		{ name: "stat", path: statDbPath() },
	];
	return all.filter((source) => (only === undefined || only.includes(source.name)) && existsSync(source.path));
}

export const stampOf = (now: Date): string => now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** A consistent copy through SQLite's own VACUUM INTO, so a live WAL database is never copied byte by byte. */
function snapshot(source: string, target: string): void {
	const db = new Database(source, { readonly: true });
	try {
		db.run("PRAGMA busy_timeout = 5000");
		db.run("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
	} finally {
		db.close();
	}
}

/** A private scratch folder on the same file system as the backups, mode 0700. */
function scratchDir(paths: Pick<DgPaths, "stateDir">, prefix: string): string {
	const root = join(backupDir(paths), ".tmp");
	ensurePrivateDir(root);
	return mkdtempSync(join(root, prefix));
}

const LOCK_STALE_MS = 10 * 60_000;

/** One create at a time per backup folder. A lock older than 10 minutes is treated as left by a crashed run. */
function lockCreate(dir: string): () => void {
	const lock = join(dir, ".create.lock");
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			mkdirSync(lock, { mode: 0o700 });
			return () => rmSync(lock, { recursive: true, force: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			let stale = false;
			try {
				stale = Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS;
			} catch {}
			if (!stale) throw new AgeError("another dg backup create is running; retry when it finishes");
			rmSync(lock, { recursive: true, force: true });
		}
	}
	throw new AgeError("could not lock the backup folder");
}

function present(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

function realOrSelf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function integrityOk(path: string): boolean {
	let db: Database | undefined;
	try {
		db = new Database(path, { readonly: true });
		return (db.query("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok";
	} catch {
		// A badly damaged file makes SQLite throw instead of reporting; that is a failed check too.
		return false;
	} finally {
		db?.close();
	}
}

export async function createBackups(run: AgeRunner, paths: BackupPaths, now: Date = new Date(), only?: readonly string[]): Promise<BackupFile[]> {
	const recipients = readRecipients(recipientsPath(paths));
	if (recipients.length === 0) throw new AgeError("no age recipient; run the install step first");
	const dir = backupDir(paths);
	ensurePrivateDir(dir);
	const unlock = lockCreate(dir);
	const made: BackupFile[] = [];
	try {
		for (const source of backupSources(paths, only)) {
			const scratch = scratchDir(paths, "create-");
			const stamp = stampOf(now);
			const out = join(dir, source.name + "-" + stamp + ".db.age");
			const part = out + "." + randomBytes(4).toString("hex") + ".part";
			try {
				const plain = join(scratch, source.name + ".db");
				snapshot(source.path, plain);
				await encryptFile(run, plain, part, recipientsPath(paths));
				chmodSync(part, 0o600);
				try {
					// link fails with EEXIST instead of replacing, so a second backup in the same second never removes the first.
					linkSync(part, out);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST") {
						throw new AgeError(out + " already exists; a backup of this store was written in the same second");
					}
					throw error;
				}
				made.push({ name: source.name, stamp, file: out, bytes: statSync(out).size });
			} finally {
				rmSync(scratch, { recursive: true, force: true });
				rmSync(part, { force: true });
			}
		}
	} finally {
		unlock();
	}
	return made;
}

export function listBackups(paths: Pick<DgPaths, "stateDir">): BackupFile[] {
	const dir = backupDir(paths);
	if (!existsSync(dir)) return [];
	const found: BackupFile[] = [];
	for (const entry of readdirSync(dir)) {
		const match = NAME.exec(entry);
		if (match) found.push({ name: match[1], stamp: match[2], file: join(dir, entry), bytes: statSync(join(dir, entry)).size });
	}
	return found.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : a.name.localeCompare(b.name)));
}

/** Keeps the newest `keep` copies of each set and removes the rest; never removes a set's only copy. */
export function pruneBackups(paths: Pick<DgPaths, "stateDir">, keep: number = DEFAULT_KEEP): string[] {
	if (!Number.isInteger(keep) || keep < 1) throw new AgeError("keep must be a whole number of at least 1");
	const seen = new Map<string, number>();
	const removed: string[] = [];
	for (const backup of listBackups(paths)) {
		const count = (seen.get(backup.name) ?? 0) + 1;
		seen.set(backup.name, count);
		if (count > keep) {
			rmSync(backup.file);
			removed.push(backup.file);
		}
	}
	return removed;
}

function hasAgeHeader(file: string): boolean {
	const fd = openSync(file, "r");
	try {
		const head = Buffer.alloc(AGE_MAGIC.length);
		return readSync(fd, head, 0, head.length, 0) === head.length && head.toString("latin1") === AGE_MAGIC;
	} finally {
		closeSync(fd);
	}
}

/** Without an identity: age header and size only. With one: a full decrypt and PRAGMA integrity_check. */
export async function verifyBackup(run: AgeRunner, file: string, identity?: string): Promise<void> {
	if (!hasAgeHeader(file) || statSync(file).size < 200) throw new AgeError(file + " is not an age file");
	if (identity === undefined) return;
	const scratch = mkdtempSync(join(tmpdir(), "dg-verify-"));
	try {
		const plain = join(scratch, "check.db");
		await decryptFile(run, file, plain, identity);
		if (!integrityOk(plain)) throw new AgeError(file + " decrypts but fails integrity_check");
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/**
 * Restores to a new path only. It refuses an existing path (a dangling symlink too) and any live store file or its -wal/-shm.
 * The backup is decrypted into a private scratch folder, checked with integrity_check, and only then linked into place,
 * so a failed or corrupt restore leaves nothing at the target.
 */
export async function restoreBackup(run: AgeRunner, paths: BackupPaths, file: string, out: string, identity: string): Promise<void> {
	const target = resolve(out);
	const stores = [
		dgDbPath(paths),
		paths.dbPath,
		paths.credentialsDbPath,
		paths.memoryDbPath,
		join(paths.phoneRoot, "phone.db"),
		statDbPath(),
	];
	const live = stores.flatMap((path) => [path, path + "-wal", path + "-shm"]).map((path) => resolve(path));
	const realTarget = join(realOrSelf(dirname(target)), basename(target));
	const realLive = stores.flatMap((path) => [path, path + "-wal", path + "-shm"]).map((path) => join(realOrSelf(dirname(path)), basename(path)));
	if (live.includes(target) || realLive.includes(realTarget)) throw new AgeError(target + " is a live store file; restore to a new path");
	if (present(target)) throw new AgeError(target + " already exists; restore never overwrites");
	await verifyBackup(run, file);
	ensurePrivateDir(backupDir(paths));
	const scratch = scratchDir(paths, "restore-");
	try {
		const plain = join(scratch, "restored.db");
		await decryptFile(run, file, plain, identity);
		chmodSync(plain, 0o600);
		if (!integrityOk(plain)) throw new AgeError(file + " decrypts but fails integrity_check");
		try {
			linkSync(plain, target);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST") throw new AgeError(target + " already exists; restore never overwrites");
			if (code !== "EXDEV") throw error;
			copyFileSync(plain, target, constants.COPYFILE_EXCL);
		}
		chmodSync(target, 0o600);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
