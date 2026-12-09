import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "@dg/common";
import { isAlive, scratchPath, statePath, stateRoot } from "@dg/common/node";

export const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export type JobKind = "shell" | "proxy";

export interface JobMeta {
	id: string;
	command: string;
	cwd: string;
	startedAt: string;
	logFile: string;
	statusFile: string;
	pidFile: string;
	launcherPid: number;
	kind: JobKind;
	proxyBackend?: string;
	noShell?: boolean;
	session?: string;
}

export interface JobState extends JobMeta {
	state: "running" | "done" | "unknown" | "canceled";
	exitCode: number | null;
	pendingUpdate: string | null;
	drainOutput: string | null;
}

export interface JobPaths {
	logFile: string;
	statusFile: string;
	pidFile: string;
	metaFile: string;
	pendingFile: string;
	canceledFile: string;
	drainFile: string;
	identityFile: string;
}

export interface JobFilter {
	session?: string;
}

export function metaFileNames(dir: string): string[] {
	try {
		return readdirSync(dir).filter((f) => f.endsWith(".meta.json"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

export function matchesSession(meta: JobMeta, session: string | undefined): boolean {
	return session === undefined || (typeof meta.session === "string" && meta.session === session);
}

/** Every known job with its derived state, newest first; a session filter skips other jobs before deriving state. */
export function listJobs(filter: JobFilter = {}): JobState[] {
	const dir = path.join(stateRoot(), "bg");
	return metaFileNames(dir)
		.map((f) => readMetaFile(path.join(dir, f)))
		.filter((meta): meta is JobMeta => meta !== null && matchesSession(meta, filter.session))
		.map(deriveState)
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function deriveState(meta: JobMeta): JobState {
	const paths = jobPaths(meta.id);
	const pendingUpdate = existsSync(paths.pendingFile)
		? readFileSync(paths.pendingFile, "utf8").trim() || null
		: null;
	const drainOutput = existsSync(paths.drainFile)
		? readFileSync(paths.drainFile, "utf8").trim() || null
		: null;
	const base = { ...meta, pendingUpdate, drainOutput };

	if (existsSync(paths.canceledFile))
		return { ...base, state: "canceled", exitCode: null };
	if (existsSync(paths.statusFile)) {
		const raw = readFileSync(paths.statusFile, "utf8").trim();
		const code = raw === "" ? Number.NaN : Number.parseInt(raw, 10);
		return {
			...base,
			state: "done",
			exitCode: Number.isNaN(code) ? null : code,
		};
	}
	const pid = readPid(meta);
	if (pid !== null && isAlive(pid))
		return { ...base, state: "running", exitCode: null };
	return { ...base, state: "unknown", exitCode: null };
}

export function readPid(meta: JobMeta): number | null {
	try {
		const raw = readFileSync(jobPaths(meta.id).pidFile, "utf8").trim();
		if (!/^[0-9]+$/.test(raw)) return null;
		const pid = Number(raw);
		if (
			!Number.isSafeInteger(pid) ||
			pid <= 1 ||
			pid === process.pid ||
			pid === process.ppid
		)
			return null;
		const identityFile = jobPaths(meta.id).identityFile;
		const recorded = JSON.parse(readFileSync(identityFile, "utf8")) as {
			pid: number;
			started?: string;
		};
		if (recorded.pid !== pid) return null;
		if (
			recorded.started !== undefined &&
			(typeof recorded.started !== "string" ||
				!/^[0-9A-Za-z: ]+$/.test(recorded.started))
		)
			return null;
		if (!recorded.started || recorded.started !== processIdentity(pid)?.started)
			return null;
		return pid;
	} catch {
		return null;
	}
}

export function processIdentity(
	pid: number,
): { group: number; started: string } | null {
	return process.platform === "linux" ? procIdentity(pid) : psIdentity(pid);
}

function procIdentity(pid: number): { group: number; started: string } | null {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		const group = Number(fields[2]);
		const started = fields[19];
		if (
			!Number.isSafeInteger(group) ||
			group <= 0 ||
			!/^[0-9]+$/.test(started ?? "")
		)
			return null;
		return { group, started };
	} catch {
		return null;
	}
}

function psIdentity(pid: number): { group: number; started: string } | null {
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	const result = spawnSync(
		"ps",
		["-o", "pgid=", "-o", "lstart=", "-p", String(pid)],
		{ encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
	);
	if (result.status !== 0) return null;
	const match = /^\s*([0-9]+)\s+(\S.*?)\s*$/.exec(result.stdout);
	if (!match) return null;
	const group = Number(match[1]);
	if (!Number.isSafeInteger(group) || group <= 0) return null;
	return { group, started: match[2].replace(/\s+/g, " ") };
}

export function recordedPidAlive(meta: JobMeta): boolean {
	try {
		const raw = readFileSync(jobPaths(meta.id).pidFile, "utf8").trim();
		const pid = Number(raw);
		return /^[0-9]+$/.test(raw) && pid > 1 && isAlive(pid);
	} catch {
		return false;
	}
}

export function jobFiles(
	id: string,
	dirs: { state: string; scratch: string },
): JobPaths {
	const p = (suffix: string) => path.join(dirs.state, `${id}.${suffix}`);
	const ephemeral = (suffix: string) =>
		path.join(dirs.scratch, `${id}.${suffix}`);
	return {
		logFile: p("log"),
		statusFile: p("status"),
		pidFile: ephemeral("pid"),
		identityFile: ephemeral("identity.json"),
		metaFile: p("meta.json"),
		pendingFile: p("pending"),
		canceledFile: p("canceled"),
		drainFile: p("drain.log"),
	};
}

export function jobPaths(id: string): JobPaths {
	const name = `${id}.log`;
	return jobFiles(id, {
		state: path.dirname(statePath("bg", name, { cwdScope: false })),
		scratch: path.dirname(scratchPath("bg", name, { cwdScope: false })),
	});
}

export function readMetaFile(file: string): JobMeta | null {
	try {
		const meta: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (
			!isRecord(meta) ||
			typeof meta.id !== "string" ||
			!JOB_ID_PATTERN.test(meta.id) ||
			typeof meta.cwd !== "string"
		)
			return null;
		return meta as unknown as JobMeta;
	} catch {
		return null;
	}
}
