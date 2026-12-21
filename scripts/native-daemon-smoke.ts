#!/usr/bin/env bun
/** Starts the daemon from the release pair layout and fails unless the expected runtime serves it. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export type Runtime = "native" | "bun";
export type LivePass = { number: number; runtime: Runtime };
export type LiveHome = { credLiveType: string | null; credLive: unknown; dekWrappedType: string | null; userVersion: number | null };
type Live = { identity: string; pass: LivePass };

const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const VERB_TIMEOUT_MS = 60_000;
const POLL_MS = 100;
const FOREGROUND_MS = 20_000;
const IMAGES: Record<Runtime, string> = { native: "dg", bun: "dg-core" };
const SCRUBBED = ["DG_", "CLAUDE", "CODEX_", "GROK_", "XDG_"];
const CREDENTIALS_FENCED_VERSION = 1001;
const KEYCHAIN_FILES = ["identity.in-keychain", "identity.dpapi"];
const START_FAULTS = ["dg daemon: dg.db migration", "dg daemon: cannot open the dg.db data key"];
const IDENTITY_HRP = "age-secret-key-pq-";
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

export const LIVE_PASSES: readonly LivePass[] = [
	{ number: 1, runtime: "native" },
	{ number: 2, runtime: "bun" },
	{ number: 3, runtime: "native" },
];

export const checkHealthz = (status: number): string | null => (status === 200 ? null : `GET /healthz answered ${status}, expected 200`);

export const checkPackageVersion = (actual: unknown, expected: string): string | null =>
	actual === expected ? null : `versions.package is ${JSON.stringify(actual)}, expected ${expected}`;

export function checkDaemonImage(image: string, runtime: Runtime): string | null {
	const expected = IMAGES[runtime];
	const stem = /\.exe$/i.test(image) ? image.slice(0, -4).toLowerCase() : image;
	return stem === expected ? null : `the daemon process is '${image}', expected ${expected}`;
}

export const checkStop = (exitCode: number | null): string | null => (exitCode === 0 ? null : `the daemon stop gave exit ${exitCode}, expected 0`);

export const checkPidFileGone = (exists: boolean): string | null => (exists ? "the pid file is still there after the daemon stopped" : null);

export function checkLiveHome(home: LiveHome): string[] {
	const problems: string[] = [];
	if (home.credLiveType !== "integer" || home.credLive !== 1) {
		const found = home.credLiveType === null ? "missing" : `${home.credLiveType} ${JSON.stringify(home.credLive)}`;
		problems.push(`core_meta.cred_live is ${found}, expected the integer 1`);
	}
	if (home.dekWrappedType !== "blob") problems.push(`core_meta.dek_wrapped is ${home.dekWrappedType ?? "missing"}, expected a blob`);
	if (home.userVersion !== CREDENTIALS_FENCED_VERSION) {
		problems.push(`credentials.db user_version is ${home.userVersion ?? "missing"}, expected ${CREDENTIALS_FENCED_VERSION}`);
	}
	return problems;
}

export function checkStartOutput(output: string, pass: number, runtime: Runtime): string | null {
	const line = output.split("\n").find((text) => START_FAULTS.some((fault) => text.startsWith(fault)));
	return line === undefined ? null : `pass ${pass} (${runtime === "bun" ? "Bun" : "native"} start) printed: ${line.trim()}`;
}

export const checkNoIdentityText = (output: string): string | null =>
	output.split("\n").some((text) => text.startsWith("AGE-SECRET-KEY-")) ? "the output holds a line that starts with AGE-SECRET-KEY-" : null;

/** Hides every age identity in a diagnostic line, so a failed start never prints one to a CI log. */
export const redactIdentities = (text: string): string => text.replace(/AGE-SECRET-KEY-[0-9A-Z-]+/gi, "AGE-SECRET-KEY-[redacted]");

/** The last 2000 characters of a diagnostic, redacted before the cut so no part of an identity is left. */
export const diagnosticTail = (text: string): string => redactIdentities(text).slice(-2000).replaceAll("\n", " | ");

export function checkNoKeychainFiles(found: string[]): string | null {
	const names = found.map((path) => basename(path)).filter((name) => KEYCHAIN_FILES.includes(name));
	return names.length === 0 ? null : `the home holds ${names.join(" and ")}, so a key reached the OS keychain path`;
}

function bech32Polymod(values: number[]): number {
	let check = 1;
	for (const value of values) {
		const top = check >>> 25;
		check = ((check & 0x1ffffff) << 5) ^ value;
		for (let bit = 0; bit < 5; bit++) if ((top >>> bit) & 1) check ^= BECH32_GENERATORS[bit] as number;
	}
	return check;
}

/** The age post-quantum identity line for a 32-byte seed. The smoke checkout has no packages, so it cannot ask typage. */
export function encodePqIdentity(seed: Uint8Array): string {
	if (seed.length !== 32) throw new Error("an age post-quantum identity seed is 32 bytes");
	const words: number[] = [];
	let buffer = 0;
	let bits = 0;
	for (const byte of seed) {
		buffer = (buffer << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			words.push((buffer >>> bits) & 31);
		}
		buffer &= (1 << bits) - 1;
	}
	if (bits > 0) words.push((buffer << (5 - bits)) & 31);
	const expanded = [...[...IDENTITY_HRP].map((char) => char.charCodeAt(0) >>> 5), 0, ...[...IDENTITY_HRP].map((char) => char.charCodeAt(0) & 31)];
	const mod = bech32Polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
	const checksum = [0, 1, 2, 3, 4, 5].map((index) => (mod >>> (5 * (5 - index))) & 31);
	return `${IDENTITY_HRP}1${[...words, ...checksum].map((word) => BECH32_CHARSET[word]).join("")}`.toUpperCase();
}

/** The executable name of a live process, or an empty string when it cannot be read. */
export function readImageName(pid: number): string {
	if (process.platform === "linux") {
		try {
			return basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ""));
		} catch {
			return "";
		}
	}
	if (process.platform === "win32") {
		const listed = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
		return /^"([^"]+)"/.exec((listed.stdout ?? "").trim())?.[1] ?? "";
	}
	const listed = spawnSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
	return basename((listed.stdout ?? "").trim());
}

function freePort(): Promise<number> {
	return new Promise((done, fail) => {
		const server = createServer();
		server.once("error", fail);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() => (typeof address === "object" && address ? done(address.port) : fail(new Error("no free port"))));
		});
	});
}

export function smokeEnv(root: string, port: number, live?: Live): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !SCRUBBED.some((prefix) => key.startsWith(prefix))) env[key] = value;
	}
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const runtimeChoice: Record<string, string> = live
		? live.pass.runtime === "bun"
			? { DG_DAEMON_NATIVE: "0" }
			: {}
		: process.env.DG_DAEMON_NATIVE === undefined
			? {}
			: { DG_DAEMON_NATIVE: process.env.DG_DAEMON_NATIVE };
	return {
		...env,
		...runtimeChoice,
		...(live ? { DG_DB_MIGRATE: "1", DG_AGE_IDENTITY: live.identity } : { DG_DB_MIGRATE: "0" }),
		HOME: home,
		USERPROFILE: home,
		LOCALAPPDATA: join(home, "AppData", "Local"),
		APPDATA: join(home, "AppData", "Roaming"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		DG_HOME: join(root, "dg"),
		DG_PORT: String(port),
		DG_KEY_SOURCE: "file",
		NO_COLOR: "1",
	};
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function healthz(port: number): Promise<number> {
	const authority = `127.0.0.1:${port}`;
	const deadline = Date.now() + READY_TIMEOUT_MS;
	let status = 0;
	while (Date.now() < deadline) {
		try {
			status = (await fetch(`http://${authority}/healthz`, { headers: { Host: authority }, signal: AbortSignal.timeout(2000) })).status;
			if (status === 200) return status;
		} catch {
			status = 0;
		}
		await sleep(POLL_MS);
	}
	return status;
}

function findFiles(dir: string, names: string[]): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isFile() && names.includes(entry.name)) found.push(path);
		else if (entry.isDirectory()) found.push(...findFiles(path, names));
	}
	return found;
}

const findPidFile = (dir: string): string | undefined => findFiles(dir, ["daemon.pid"])[0];

function dg(bin: string, args: string[], env: Record<string, string>, cwd: string): { code: number | null; stdout: string; stderr: string } {
	const result = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: VERB_TIMEOUT_MS });
	return { code: result.status, stdout: result.stdout ?? "", stderr: (result.stderr ?? "").trim() };
}

function logFiles(dir: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...logFiles(path));
		else if (entry.isFile() && entry.name.endsWith(".log")) found.push(path);
	}
	return found;
}

/** What the daemon left behind when it never became healthy: its exit, its output and the tail of each log file. */
function startReport(root: string, child: ChildProcess | undefined, output: Buffer[]): string[] {
	const tail = diagnosticTail;
	const report: string[] = [];
	if (child) report.push(`dg daemon serve exit ${child.exitCode} signal ${child.signalCode}, output: ${tail(Buffer.concat(output).toString("utf8"))}`);
	for (const file of logFiles(root)) report.push(`${file.slice(root.length)}: ${tail(readFileSync(file, "utf8"))}`);
	return report;
}

/** Runs dg daemon serve in the foreground for a short time and reports how it ended and what it printed. */
async function foregroundReport(bin: string, env: Record<string, string>, cwd: string): Promise<string> {
	const output: Buffer[] = [];
	const child = spawn(bin, ["daemon", "serve"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
	child.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
	child.stderr?.on("data", (chunk: Buffer) => output.push(chunk));
	const code = await Promise.race([exited(child), sleep(FOREGROUND_MS).then(() => "running" as const)]);
	if (code === "running") {
		child.kill();
		await exited(child);
	}
	const text = diagnosticTail(Buffer.concat(output).toString("utf8"));
	return `dg daemon serve in the foreground: ${code === "running" ? `still running after ${FOREGROUND_MS / 1000} s` : `exit ${code}`}, output: ${text}`;
}

function exited(child: ChildProcess): Promise<number | null> {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
	return new Promise((done) => child.once("exit", (code) => done(code)));
}

function startText(root: string, output: Buffer[], started: string): string {
	const logs = logFiles(root).map((file) => readFileSync(file, "utf8"));
	return [Buffer.concat(output).toString("utf8"), started, ...logs].join("\n");
}

async function smoke(bin: string, version: string, runtime: Runtime, root: string, live?: Live): Promise<string[]> {
	const port = await freePort();
	const env = smokeEnv(root, port, live);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const failures: string[] = [];
	const note = (problem: string | null) => problem !== null && failures.push(problem);
	const windows = process.platform === "win32";
	let child: ChildProcess | undefined;
	const output: Buffer[] = [];
	let detached = false;
	let startedText = "";
	try {
		if (windows) {
			detached = true;
			const started = dg(bin, ["daemon", "start"], env, work);
			startedText = `${started.stdout}\n${started.stderr}`;
			if (started.code !== 0)
				return [`dg daemon start gave exit ${started.code}: ${started.stderr}`, ...startReport(root, undefined, []), await foregroundReport(bin, env, work)];
		} else {
			child = spawn(bin, ["daemon", "serve"], { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
			child.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
			child.stderr?.on("data", (chunk: Buffer) => output.push(chunk));
		}
		const status = await healthz(port);
		note(checkHealthz(status));
		if (status !== 200) return [...failures, ...startReport(root, child, output)];
		if (live) return await liveStop(bin, runtime, root, live, { child, output, startedText, env, work, windows, failures, note });
		const reported = dg(bin, ["daemon", "status"], env, work);
		let body: { versions?: { package?: unknown } } = {};
		try {
			body = JSON.parse(reported.stdout);
		} catch {
			failures.push(`dg daemon status printed no JSON (exit ${reported.code}): ${reported.stdout.trim()} ${reported.stderr}`);
		}
		note(checkPackageVersion(body.versions?.package, version));
		const pidFile = findPidFile(root);
		if (!pidFile) return [...failures, "the daemon wrote no daemon.pid under the fresh home"];
		const pid = (JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid;
		if (child && pid !== child.pid) failures.push(`daemon.pid names process ${pid}, expected the started dg ${child.pid}`);
		note(checkDaemonImage(readImageName(pid), runtime));
		const added = dg(bin, ["job", "add", "--name", "smoke", "--cwd", work, "--every", "1h", "--", resolve(bin), "--version"], env, work);
		if (added.code !== 0) failures.push(`dg job add gave exit ${added.code}: ${added.stderr}`);
		const ran = dg(bin, ["job", "start", "smoke"], env, work);
		if (ran.code !== 0) failures.push(`dg job start gave exit ${ran.code}: ${ran.stderr}`);
		if (windows) {
			const stopped = dg(bin, ["daemon", "stop"], env, work).code;
			detached = stopped !== 0;
			note(checkStop(stopped));
			note(checkPidFileGone(existsSync(pidFile)));
		} else if (child) {
			child.kill("SIGTERM");
			const code = await Promise.race([exited(child), sleep(STOP_TIMEOUT_MS).then(() => "timeout" as const)]);
			if (code === "timeout") failures.push(`the daemon did not stop within ${STOP_TIMEOUT_MS / 1000} s of SIGTERM`);
			else note(checkStop(code));
		}
		return failures;
	} finally {
		if (child && child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await exited(child);
		}
		if (detached) dg(bin, ["daemon", "stop", "--force"], env, work);
	}
}

type LiveRun = {
	child: ChildProcess | undefined;
	output: Buffer[];
	startedText: string;
	env: Record<string, string>;
	work: string;
	windows: boolean;
	failures: string[];
	note: (problem: string | null) => unknown;
};

async function liveStop(bin: string, runtime: Runtime, root: string, live: Live, run: LiveRun): Promise<string[]> {
	const pidFile = findPidFile(root);
	if (!pidFile) return [...run.failures, "the daemon wrote no daemon.pid under the home"];
	const pid = (JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number }).pid;
	run.note(checkDaemonImage(readImageName(pid), runtime));
	if (run.windows) {
		run.note(checkStop(dg(bin, ["daemon", "stop"], run.env, run.work).code));
	} else if (run.child) {
		run.child.kill("SIGTERM");
		const code = await Promise.race([exited(run.child), sleep(STOP_TIMEOUT_MS).then(() => "timeout" as const)]);
		if (code === "timeout") run.failures.push(`the daemon did not stop within ${STOP_TIMEOUT_MS / 1000} s of SIGTERM`);
		else run.note(checkStop(code));
	}
	const text = startText(root, run.output, run.startedText);
	run.note(checkStartOutput(text, live.pass.number, runtime));
	run.note(checkNoIdentityText(text));
	if (run.failures.length === 0) console.log(`live pass ${live.pass.number}: the ${runtime} daemon (${IMAGES[runtime]}) opened the data key`);
	return run.failures;
}

export function readLiveHome(root: string): LiveHome {
	const dgDb = findFiles(root, ["dg.db"])[0];
	const credentialsDb = findFiles(root, ["credentials.db"])[0];
	const home: LiveHome = { credLiveType: null, credLive: null, dekWrappedType: null, userVersion: null };
	if (dgDb) {
		const db = new Database(dgDb, { readwrite: true });
		try {
			const typed = (key: string) => db.query("SELECT typeof(value) AS type, value FROM core_meta WHERE key = ?").get(key) as { type: string; value: unknown } | null;
			const credLive = typed("cred_live");
			home.credLiveType = credLive?.type ?? null;
			home.credLive = credLive?.value ?? null;
			home.dekWrappedType = typed("dek_wrapped")?.type ?? null;
		} finally {
			db.close();
		}
	}
	if (credentialsDb) {
		const db = new Database(credentialsDb, { readwrite: true });
		try {
			home.userVersion = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
		} finally {
			db.close();
		}
	}
	return home;
}

async function liveSmoke(bin: string, version: string, root: string): Promise<string[]> {
	const identity = join(root, "identity.agekey");
	writeFileSync(identity, `${encodePqIdentity(crypto.getRandomValues(new Uint8Array(32)))}\n`, { mode: 0o600 });
	for (const pass of LIVE_PASSES) {
		const failures = await smoke(bin, version, pass.runtime, root, { identity, pass });
		if (failures.length > 0) return failures;
		if (pass.number === 1) {
			const home = checkLiveHome(readLiveHome(root));
			if (home.length > 0) return home;
		}
	}
	const keychain = checkNoKeychainFiles(findFiles(root, KEYCHAIN_FILES));
	return keychain === null ? [] : [keychain];
}

async function main(): Promise<number> {
	const { values } = parseArgs({ options: { dg: { type: "string" }, version: { type: "string" }, live: { type: "boolean" } } });
	if (!values.dg || !values.version) {
		console.error("usage: native-daemon-smoke.ts --dg <pair/dg> --version <x.y.z> [--live]   (DG_DAEMON_NATIVE=0 expects dg-core; --live ignores it)");
		return 2;
	}
	const runtime: Runtime = process.env.DG_DAEMON_NATIVE === "0" ? "bun" : "native";
	const root = mkdtempSync(join(tmpdir(), "native-daemon-smoke-"));
	let failures: string[];
	try {
		failures = values.live ? await liveSmoke(resolve(values.dg), values.version, root) : await smoke(resolve(values.dg), values.version, runtime, root);
	} finally {
		try {
			rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		} catch {}
	}
	for (const failure of failures) console.error(`::error::${redactIdentities(failure)}`);
	if (failures.length === 0 && values.live) console.log(`the live home opened with native, Bun and native again from the pair layout`);
	else if (failures.length === 0) console.log(`the ${runtime} daemon (${IMAGES[runtime]}) served version ${values.version} from the pair layout`);
	return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
