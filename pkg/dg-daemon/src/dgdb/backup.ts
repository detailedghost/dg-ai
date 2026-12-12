import { Database } from "bun:sqlite";
import { chmodSync, existsSync, linkSync, mkdtempSync, openSync, readSync, closeSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensurePrivateDir, type DgPaths } from "@dg/common/node";
import { AgeError, decryptFile, encryptFile, type AgeRunner } from "./age";
import { dgDbPath } from "./db";
import { readRecipients, recipientsPath } from "./dek";

export const DEFAULT_KEEP = 14;
const AGE_MAGIC = "age-encryption.org/v1\n";
const NAME = /^([a-z][a-z0-9_]{0,31})-(\d{8}T\d{6}Z)\.db\.age$/;

type BackupPaths = Pick<DgPaths, "stateDir" | "configDir" | "dbPath" | "credentialsDbPath" | "memoryDbPath" | "phoneRoot">;
export type BackupSource = { name: string; path: string };
export type BackupFile = { name: string; stamp: string; file: string; bytes: number };

export const backupDir = (paths: Pick<DgPaths, "stateDir">): string => join(paths.stateDir, "backup");

/** dg.db plus any legacy store file that still exists (daemon, credentials, memory, phone, stat); each becomes its own .db.age. */
export function backupSources(paths: BackupPaths): BackupSource[] {
	const all: BackupSource[] = [
		{ name: "dg", path: dgDbPath(paths) },
		{ name: "daemon", path: paths.dbPath },
		{ name: "credentials", path: paths.credentialsDbPath },
		{ name: "memory", path: paths.memoryDbPath },
		{ name: "phone", path: join(paths.phoneRoot, "phone.db") },
		{ name: "stat", path: join(paths.stateDir, "stat", "stat.db") },
	];
	return all.filter((source) => existsSync(source.path));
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

const partPath = (dir: string, name: string, stamp: string): string => join(dir, name + "-" + stamp + ".db.age.part");

export async function createBackups(run: AgeRunner, paths: BackupPaths, now: Date = new Date()): Promise<BackupFile[]> {
	const recipients = readRecipients(recipientsPath(paths));
	if (recipients.length === 0) throw new AgeError("no age recipient; run the install step first");
	const dir = backupDir(paths);
	ensurePrivateDir(dir);
	const made: BackupFile[] = [];
	for (const source of backupSources(paths)) {
		const scratch = mkdtempSync(join(tmpdir(), "dg-backup-"));
		try {
			const plain = join(scratch, source.name + ".db");
			snapshot(source.path, plain);
			const stamp = stampOf(now);
			const out = join(dir, source.name + "-" + stamp + ".db.age");
			await encryptFile(run, plain, out + ".part", recipientsPath(paths));
			chmodSync(out + ".part", 0o600);
			try {
				// link fails with EEXIST instead of replacing, so a second backup in the same second never removes the first.
				linkSync(out + ".part", out);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") {
					throw new AgeError(out + " already exists; a backup of this store was written in the same second");
				}
				throw error;
			}
			made.push({ name: source.name, stamp, file: out, bytes: statSync(out).size });
		} finally {
			rmSync(scratch, { recursive: true, force: true });
			rmSync(partPath(dir, source.name, stampOf(now)), { force: true });
		}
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
		const db = new Database(plain, { readonly: true });
		try {
			const row = db.query("PRAGMA integrity_check").get() as { integrity_check: string };
			if (row.integrity_check !== "ok") throw new AgeError(file + " decrypts but fails integrity_check");
		} finally {
			db.close();
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/** Restores to a new path only. It refuses an existing file and any live store file. */
export async function restoreBackup(run: AgeRunner, paths: BackupPaths, file: string, out: string, identity: string): Promise<void> {
	const target = resolve(out);
	if (existsSync(target)) throw new AgeError(target + " already exists; restore never overwrites");
	const live = [dgDbPath(paths), paths.dbPath, paths.credentialsDbPath, paths.memoryDbPath, join(paths.phoneRoot, "phone.db")].map((path) => resolve(path));
	if (live.includes(target)) throw new AgeError(target + " is a live store file; restore to a new path");
	await verifyBackup(run, file);
	await decryptFile(run, file, target, identity);
	chmodSync(target, 0o600);
}
