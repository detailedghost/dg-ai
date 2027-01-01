import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
} from "node:fs";
import path from "node:path";
import { cwdHash, scratchDir, writeFileAtomic } from "@dg/common/node";
import { configFile, readPhiSites } from "../../utils/phi-config";
import { ensurePrivateDir } from "./files";
import { call, type DaemonResponse } from "./socket";
import { browserSurvived, closeWindowsBrowser } from "./windows";

export const BROWSERS = [
	"chrome",
	"chromium",
	"msedge",
	"firefox",
	"webkit",
	"blood",
] as const;

export type BrowserName = (typeof BROWSERS)[number];

export type SessionRecord = {
	name: string;
	key: string;
	pid: number;
	socketPath: string;
	cwd: string;
	outputDir: string;
	mode: "local" | "cdp";
	browser: BrowserName;
	headless: boolean;
	scratch: boolean;
	codegen: boolean;
	snapshotDepth?: number;
	profileDir: string | null;
	cdpUrl?: string;
	winPid?: number;
	launchSites?: readonly string[];
	fallback?: true;
	guard?: number;
	/** The config.toml whose PHI list the daemon enforces. */
	config?: string;
	startedAt: string;
};

/** The version of the PHI guard in a daemon. A record without it belongs to a daemon that has no guard. */
export const GUARD_VERSION = 10;

type RuntimeDir = "sessions" | "sock" | "log";

export function runtimeDir(kind: RuntimeDir): string {
	const dir = path.join(scratchDir("pw", { cwdScope: false }), kind);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	return dir;
}

export const sessionKey = ({
	name,
	scratch,
}: {
	name: string;
	scratch: boolean;
}): string => (scratch ? `${name}@${cwdHash()}` : name);

export const SESSION_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}(@[0-9a-f]+)?$/;

function safeKey(key: string): string {
	if (!SESSION_KEY.test(key) || key.includes(".."))
		throw new Error(`Invalid session key '${key}'`);
	return key;
}

export const recordPath = (key: string): string =>
	path.join(runtimeDir("sessions"), `${safeKey(key)}.json`);
export const socketPathFor = (key: string): string =>
	path.join(runtimeDir("sock"), `${safeKey(key)}.sock`);
export const logPathFor = (key: string): string =>
	path.join(runtimeDir("log"), `${safeKey(key)}.err`);

export function defaultOutputDir(): string {
	const dir = scratchDir("pw");
	ensurePrivateDir(dir);
	return dir;
}

export const DAEMON_PATTERN =
	"^([^ ]*/)?bun(\\.exe)? (run )?[^ ]*" +
	"(dg\\.js (dg-skills|skills|dg)|launcher/src/dg\\.ts (dg-skills|skills|dg)|skills-cli/src/index\\.ts) " +
	"pw (__)?daemon |^[^ ]*/(dg-skills|dg|dg-core)( skills)? pw (__)?daemon ";

const daemonPattern = new RegExp(DAEMON_PATTERN);

export type WindowsSession = SessionRecord & {
	mode: "cdp";
	winPid: number;
	profileDir: string;
};

export const isWindowsSession = (
	record: SessionRecord,
): record is WindowsSession =>
	record.mode === "cdp" &&
	record.winPid !== undefined &&
	record.profileDir !== null;

export function readCmdline(pid: number): string[] | null {
	try {
		const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
		if (args.at(-1) === "") args.pop();
		return args;
	} catch {
		return null;
	}
}

export function isDaemonOf(
	record: Pick<SessionRecord, "pid" | "key">,
	cmdline: string[] | null = readCmdline(record.pid),
): boolean {
	if (!cmdline) return isAlive(record.pid);
	if (!daemonPattern.test(cmdline.join(" "))) return false;
	try {
		return (
			(JSON.parse(cmdline.at(-1) ?? "") as { key?: unknown }).key === record.key
		);
	} catch {
		return false;
	}
}

export const isLive = (record: SessionRecord): boolean =>
	isAlive(record.pid) && isDaemonOf(record);

export function signalDaemon(
	record: SessionRecord,
	signal: NodeJS.Signals,
): void {
	if (isDaemonOf(record)) signalPid(record.pid, signal);
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function read(key: string): SessionRecord | null {
	const file = recordPath(key);
	if (!existsSync(file)) return null;
	try {
		return JSON.parse(readFileSync(file, "utf8")) as SessionRecord;
	} catch {
		rmSync(file, { force: true });
		return null;
	}
}

export function write(record: SessionRecord): void {
	writeFileAtomic(
		recordPath(record.key),
		`${JSON.stringify(record, null, 2)}\n`,
		0o600,
	);
}

export function remove(key: string): void {
	rmSync(recordPath(key), { force: true });
	rmSync(socketPathFor(key), { force: true });
}

export function touch(key: string): void {
	const now = new Date();
	try {
		utimesSync(recordPath(key), now, now);
	} catch {
		return;
	}
}

export function readAll(): SessionRecord[] {
	const records: SessionRecord[] = [];
	for (const file of readdirSync(runtimeDir("sessions"))) {
		if (!file.endsWith(".json")) continue;
		const record = read(file.slice(0, -".json".length));
		if (record) records.push(record);
	}
	return records.sort((a, b) => a.key.localeCompare(b.key));
}

function dropStale(record: SessionRecord): void {
	if (!isWindowsSession(record)) remove(record.key);
}

export function list(): SessionRecord[] {
	const live: SessionRecord[] = [];
	for (const record of readAll()) {
		if (isLive(record)) live.push(record);
		else dropStale(record);
	}
	return live;
}

export async function reapStale(
	closeBrowser: (profileDir: string) => Promise<unknown> = closeWindowsBrowser,
): Promise<void> {
	const records = readAll();
	const live = records.filter(isLive);
	for (const record of records) {
		if (live.includes(record)) continue;
		if (
			isWindowsSession(record) &&
			!live.some((other) => other.profileDir === record.profileDir)
		) {
			const closed = await closeBrowser(record.profileDir).then(
				(exit) => !browserSurvived(exit),
				() => false,
			);
			if (!closed) continue;
		}
		remove(record.key);
	}
}

export function resolve(name: string): SessionRecord | null {
	for (const key of [sessionKey({ name, scratch: true }), name]) {
		const record = read(key);
		if (!record) continue;
		if (isLive(record)) return record;
		dropStale(record);
	}
	return null;
}

export function signalPid(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(pid, signal);
	} catch {
		return;
	}
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isAlive(pid)) return true;
		await Bun.sleep(50);
	}
	return !isAlive(pid);
}

/** What to tell when a daemon ended and did not say that it checked its files, or undefined when no PHI list can cover its files. */
export function uncheckedNote(record: Pick<SessionRecord, "name" | "outputDir" | "config">, read: () => readonly string[] = () => readPhiSites()): string | undefined {
	const note = `pw cannot tell if session '${record.name}' checked its saved downloads against [pw] phi_sites. Ask the person to look in ${record.outputDir} and delete each file from a listed site.`;
	if (record.config !== undefined && record.config !== configFile()) return note;
	try {
		return read().length > 0 ? note : undefined;
	} catch {
		return note;
	}
}

/** The text of a daemon about the files that it left, and the note above when it did not check them against this list. */
export function fileWarning(record: SessionRecord, reply: DaemonResponse | undefined): string | undefined {
	if (!reply || !("result" in reply)) return uncheckedNote(record);
	const checked = (record.guard ?? 0) >= GUARD_VERSION && (record.config === undefined || record.config === configFile());
	return [reply.result.text, checked ? undefined : uncheckedNote(record)].filter(Boolean).join("\n") || undefined;
}

export type StopOptions = {
	graceMs?: number;
	termMs?: number;
	closeBrowser?: (profileDir: string) => Promise<unknown>;
	warn?: (text: string) => void;
};

/** Returns false, and keeps the record for a retry, when the browser did not close. The daemon answers after its browser closed, and `warn` gets the files of a listed site that it could not delete, or that no answer came. */
export async function stopSession(
	record: SessionRecord,
	{
		graceMs = 15_000,
		termMs = 5_000,
		closeBrowser = closeWindowsBrowser,
		warn = console.error,
	}: StopOptions = {},
): Promise<boolean> {
	const askedAt = Date.now();
	const reply = await call(record, { id: "stop", method: "stop" }, graceMs).catch(
		() => undefined,
	);
	const warning = fileWarning(record, reply);
	if (warning !== undefined) warn(warning);
	const restMs = Math.max(termMs, graceMs - (Date.now() - askedAt));
	if (await waitForExit(record.pid, restMs)) return read(record.key) === null;
	signalDaemon(record, "SIGTERM");
	if (!(await waitForExit(record.pid, termMs))) signalDaemon(record, "SIGKILL");
	if (isWindowsSession(record)) {
		const closed = await closeBrowser(record.profileDir).then(
			(exit) => !browserSurvived(exit),
			() => false,
		);
		if (!closed) return false;
	}
	remove(record.key);
	return true;
}

export function closeFailure(record: SessionRecord): string {
	return `Could not close the browser for session '${record.name}'${record.profileDir ? ` (${record.profileDir})` : ""}. Run pw close again, or pw kill-all.`;
}
