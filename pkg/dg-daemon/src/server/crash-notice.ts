import { existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { isRecord } from "@dg/common";
import {
	type DesktopNotice,
	type DgPaths,
	ensurePrivateDir,
	isAlive,
	type NoticeResult,
	withFileLock,
	writeFileAtomic,
} from "@dg/common/node";

export const RUN_MARK_FILE = "running.json";
export const CRASH_MARK_FILE = "crashed.json";
export const CRASH_NOTICE_FILE = "crash-notice-at";
export const CRASH_NOTICE_COMMAND = "__crash-notice";
export const GAVE_UP = "gave-up";

const NOTICE_INTERVAL_MS = 3_600_000;
const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";

const CRASHED: DesktopNotice = {
	title: "dg daemon",
	body: "The dg daemon stopped unexpectedly and started again. To check it, run dg doctor.",
};
const NOT_RUNNING: DesktopNotice = {
	title: "dg daemon",
	body: "The dg daemon could not start and does not run now. To check it, run dg doctor.",
};

type DaemonDir = Pick<DgPaths, "daemonDir">;

export type CrashNoticeSeams = {
	send?: (notice: DesktopNotice) => Promise<NoticeResult>;
	env?: Record<string, string | undefined>;
	now?: number;
	bootId?: string;
	bootedAt?: number;
	isAlive?: (pid: number) => boolean;
};

function readBootId(): string {
	try {
		return readFileSync(BOOT_ID_PATH, "utf8").trim();
	} catch {
		return "";
	}
}

/** Records that this daemon runs. True when the last daemon left its own mark, so nobody asked it to stop. */
export function markRunning(paths: DaemonDir, pid: number = process.pid): boolean {
	const mark = join(paths.daemonDir, RUN_MARK_FILE);
	const left = existsSync(mark);
	ensurePrivateDir(paths.daemonDir);
	if (left) renameSync(mark, join(paths.daemonDir, CRASH_MARK_FILE));
	writeFileAtomic(mark, JSON.stringify({ pid, bootId: readBootId() }));
	return left;
}

/** Records that a person, a signal or the idle limit asked the daemon `pid` to stop. Never throws, so it cannot hold up the stop. */
export function markStopping(paths: DaemonDir, pid: number): void {
	const mark = join(paths.daemonDir, RUN_MARK_FILE);
	if (readMark(mark)?.pid !== pid) return;
	try {
		rmSync(mark, { force: true });
	} catch {
		return;
	}
}

type RunMark = { pid: number; bootId: string; startedAt: number };

function readMark(path: string): RunMark | undefined {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!isRecord(value) || typeof value.pid !== "number" || typeof value.bootId !== "string") return undefined;
		return { pid: value.pid, bootId: value.bootId, startedAt: statSync(path).mtimeMs };
	} catch {
		return undefined;
	}
}

function sameBoot(mark: RunMark, seams: CrashNoticeSeams): boolean {
	const bootId = seams.bootId ?? readBootId();
	if (bootId && mark.bootId) return mark.bootId === bootId;
	return mark.startedAt > (seams.bootedAt ?? Date.now() - uptime() * 1000);
}

function takeCrash(paths: DaemonDir, seams: CrashNoticeSeams): boolean {
	const path = join(paths.daemonDir, CRASH_MARK_FILE);
	const mark = readMark(path);
	rmSync(path, { force: true });
	if (!mark) return false;
	return !(seams.isAlive ?? isAlive)(mark.pid) && sameBoot(mark, seams);
}

function shownRecently(path: string, now: number): boolean {
	try {
		const at = Number(readFileSync(path, "utf8"));
		return at <= now && now - at < NOTICE_INTERVAL_MS;
	} catch {
		return false;
	}
}

function reserveHour(path: string, now: number): number | undefined {
	if (shownRecently(path, now)) return undefined;
	writeFileAtomic(path, String(now), 0o600);
	return now;
}

function releaseHour(path: string, reserved: number): void {
	if (existsSync(path) && readFileSync(path, "utf8") === String(reserved)) rmSync(path);
}

async function sendHourly(paths: DgPaths, notice: DesktopNotice, seams: CrashNoticeSeams): Promise<NoticeResult> {
	const path = join(paths.daemonDir, CRASH_NOTICE_FILE);
	const { sendAutomaticNotice } = await import("@dg/common/node/notice-switch");
	ensurePrivateDir(paths.daemonDir);
	const reserved = await withFileLock(path, () => reserveHour(path, seams.now ?? Date.now()));
	if (reserved === undefined) return "off";
	const result = await sendAutomaticNotice(notice, { env: seams.env, paths, send: seams.send });
	if (result !== "sent") await withFileLock(path, () => releaseHour(path, reserved));
	return result;
}

/** Shows one notice for the crash that `markRunning` found, at most one each hour. */
export async function showCrashNotice(paths: DgPaths, seams: CrashNoticeSeams = {}): Promise<NoticeResult> {
	return takeCrash(paths, seams) ? sendHourly(paths, CRASHED, seams) : "off";
}

/** Shows one notice when the service manager does not start the daemon again, at most one each hour. */
export async function showGaveUpNotice(paths: DgPaths, seams: CrashNoticeSeams = {}): Promise<NoticeResult> {
	return sendHourly(paths, NOT_RUNNING, seams);
}
