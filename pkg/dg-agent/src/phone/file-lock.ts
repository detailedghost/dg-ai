import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { ensurePrivateDir } from "@dg/common/node";

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 50;
const LOCK_HEARTBEAT_MS = LOCK_STALE_MS / 3;
const HOLDER_RECHECK_MS = 5_000;

let lockBreaks = 0;
let ownStart: { value: string | undefined } | undefined;
let liveHolder: { content: string; readStart: StartTimeReader; at: number } | undefined;

/** Reads when `pid` started, or undefined where this platform cannot tell. */
export type StartTimeReader = (pid: number) => string | undefined;

function readStartTime(pid: number): string | undefined {
	try {
		if (process.platform === "linux") {
			const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
			return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] || undefined;
		}
		if (process.platform === "win32") return readWindowsStartTime(pid);
		const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 });
		return (ps.status === 0 && ps.stdout.trim()) || undefined;
	} catch {
		return undefined;
	}
}

/** PowerShell command that prints the same UTC ticks native `FileLock.WindowsStartTicks` records. */
export function windowsStartCommand(pid: number): string | undefined {
	if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
	return `[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture)`;
}

/** Parses that PowerShell output. Anything other than invariant ticks is unreadable. */
export function windowsStartTicks(status: number | null, stdout: string | null | undefined): string | undefined {
	if (status !== 0 || typeof stdout !== "string") return undefined;
	const text = stdout.replace(/^\uFEFF/, "").trim();
	return /^\d+$/.test(text) ? text : undefined;
}

function readWindowsStartTime(pid: number): string | undefined {
	const command = windowsStartCommand(pid);
	if (command === undefined) return undefined;
	const ps = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 2_000 });
	return windowsStartTicks(ps.status, ps.stdout);
}

/** Default `StartTimeReader`. Caches this process's own start time; Windows records UTC ticks of `Process.StartTime`. */
export function processStartTime(pid: number): string | undefined {
	if (pid !== process.pid) return readStartTime(pid);
	ownStart ??= { value: readStartTime(pid) };
	return ownStart.value;
}

function holderAlive(content: string, readStart: StartTimeReader): boolean | undefined {
	try {
		const holder: unknown = JSON.parse(content);
		if (typeof holder !== "object" || holder === null) return undefined;
		const { pid, host, start } = holder as { pid?: unknown; host?: unknown; start?: unknown };
		if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || host !== hostname()) return undefined;
		try {
			process.kill(pid, 0);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
		}
		if (typeof start !== "string") return true;
		const known = liveHolder;
		if (known?.content === content && known.readStart === readStart && Date.now() - known.at < HOLDER_RECHECK_MS) return true;
		const current = readStart(pid);
		if (current !== undefined && current !== start) return false;
		liveHolder = { content, readStart, at: Date.now() };
		return true;
	} catch {
		return undefined;
	}
}

type LockSeen = { content: string; mtimeMs: number };

function seeLock(path: string): LockSeen {
	return { content: readFileSync(path, "utf8"), mtimeMs: statSync(path).mtimeMs };
}

/** The lock as read when its holder is gone, or undefined while the lock is live or unreadable. */
function staleLock(path: string, readStart: StartTimeReader): LockSeen | undefined {
	try {
		const seen = seeLock(path);
		const alive = holderAlive(seen.content, readStart) ?? Date.now() - seen.mtimeMs < LOCK_STALE_MS;
		return alive ? undefined : seen;
	} catch {
		return undefined;
	}
}

/** Removes the lock only while it is still `stale`; a lock that was replaced or refreshed goes straight back. */
function breakStaleLock(path: string, stale: LockSeen, seams: LockSeams): void {
	const unchanged = (seen: LockSeen) => seen.content === stale.content && seen.mtimeMs === stale.mtimeMs;
	const aside = `${path}.${process.pid}.${(lockBreaks += 1)}`;
	try {
		if (!unchanged(seeLock(path))) return;
		seams.beforeMove?.();
		renameSync(path, aside);
	} catch {
		return;
	}
	try {
		seams.afterMove?.();
		const seen = seeLock(aside);
		if (!unchanged(seen)) writeFileSync(path, seen.content, { flag: "wx", mode: 0o600 });
	} catch {}
	rmSync(aside, { force: true });
}

/** Holds an exclusive SQLite lock on `path`, which the system drops when this process ends; undefined while another holder has it. */
function tryGuard(path: string): (() => void) | undefined {
	const db = new Database(path, { create: true, readwrite: true });
	try {
		chmodSync(path, 0o600);
		db.run("PRAGMA busy_timeout = 0");
		db.run("BEGIN EXCLUSIVE");
	} catch (err) {
		db.close();
		if ((err as { code?: unknown }).code === "SQLITE_BUSY") return undefined;
		throw err;
	}
	return () => {
		try {
			db.run("ROLLBACK");
		} finally {
			db.close();
		}
	};
}

/** Test hooks around the move of a stale lock. */
export type LockSeams = { beforeMove?: () => void; afterMove?: () => void };

/** Takes the lock once; returns its release, or undefined while another process holds it. The guard decides the owner. The lock file also holds back a dg from before the guard. */
export function tryFileLock(
	root: string,
	name: string,
	readStart: StartTimeReader = processStartTime,
	seams: LockSeams = {},
): (() => void) | undefined {
	ensurePrivateDir(root);
	const path = join(root, name);
	const releaseGuard = tryGuard(`${path}.guard`);
	if (!releaseGuard) return undefined;
	let release: (() => void) | undefined;
	try {
		release = takeLockFile(path, readStart, seams);
	} finally {
		if (!release) releaseGuard();
	}
	return release && (() => {
		release();
		releaseGuard();
	});
}

function takeLockFile(path: string, readStart: StartTimeReader, seams: LockSeams): (() => void) | undefined {
	const token = JSON.stringify({ pid: process.pid, host: hostname(), start: readStart(process.pid), id: randomBytes(8).toString("hex") });
	try {
		writeFileSync(path, token, { flag: "wx", mode: 0o600 });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		const stale = staleLock(path, readStart);
		if (stale !== undefined) breakStaleLock(path, stale, seams);
		return undefined;
	}
	return () => {
		try {
			if (readFileSync(path, "utf8") === token) rmSync(path, { force: true });
		} catch {}
	};
}

/** Runs `work` while this process holds `name` in `root`, so only one process runs it at a time. */
export async function withFileLock<T>(root: string, name: string, busyMessage: string, work: () => Promise<T>): Promise<T> {
	const giveUpAt = Date.now() + 2 * LOCK_STALE_MS;
	for (;;) {
		const release = tryFileLock(root, name);
		if (release) {
			const beat = setInterval(() => {
				try {
					const now = new Date();
					utimesSync(join(root, name), now, now);
				} catch {}
			}, LOCK_HEARTBEAT_MS);
			beat.unref();
			try {
				return await work();
			} finally {
				clearInterval(beat);
				release();
			}
		}
		if (Date.now() >= giveUpAt) throw new DgCliError(busyMessage);
		await Bun.sleep(LOCK_WAIT_MS);
	}
}

/** Blocking form of `withFileLock` for work that must stay synchronous, such as a database transaction. */
export function withFileLockSync<T>(root: string, name: string, busyMessage: string, work: () => T): T {
	const giveUpAt = Date.now() + 2 * LOCK_STALE_MS;
	const pause = new Int32Array(new SharedArrayBuffer(4));
	for (;;) {
		const release = tryFileLock(root, name);
		if (release) {
			try {
				return work();
			} finally {
				release();
			}
		}
		if (Date.now() >= giveUpAt) throw new DgCliError(busyMessage);
		Atomics.wait(pause, 0, 0, LOCK_WAIT_MS);
	}
}
