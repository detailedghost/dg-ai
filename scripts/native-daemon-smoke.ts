#!/usr/bin/env bun
/** Starts the daemon from the release pair layout and fails unless the expected runtime serves it. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export type Runtime = "native" | "bun";

const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 15_000;
const VERB_TIMEOUT_MS = 60_000;
const POLL_MS = 100;
const FOREGROUND_MS = 20_000;
const IMAGES: Record<Runtime, string> = { native: "dg", bun: "dg-core" };
const SCRUBBED = ["DG_", "CLAUDE", "CODEX_", "GROK_", "XDG_"];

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

function smokeEnv(root: string, port: number): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !SCRUBBED.some((prefix) => key.startsWith(prefix))) env[key] = value;
	}
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	return {
		...env,
		...(process.env.DG_DAEMON_NATIVE === undefined ? {} : { DG_DAEMON_NATIVE: process.env.DG_DAEMON_NATIVE }),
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

function findPidFile(dir: string): string | undefined {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isFile() && entry.name === "daemon.pid") return path;
		if (entry.isDirectory()) {
			const found = findPidFile(path);
			if (found) return found;
		}
	}
	return undefined;
}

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
	const tail = (text: string) => text.slice(-2000).replaceAll("\n", " | ");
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
	const text = Buffer.concat(output).toString("utf8").slice(-2000).replaceAll("\n", " | ");
	return `dg daemon serve in the foreground: ${code === "running" ? `still running after ${FOREGROUND_MS / 1000} s` : `exit ${code}`}, output: ${text}`;
}

function exited(child: ChildProcess): Promise<number | null> {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
	return new Promise((done) => child.once("exit", (code) => done(code)));
}

async function smoke(bin: string, version: string, runtime: Runtime, root: string): Promise<string[]> {
	const port = await freePort();
	const env = smokeEnv(root, port);
	const work = join(root, "work");
	mkdirSync(work, { recursive: true });
	const failures: string[] = [];
	const note = (problem: string | null) => problem !== null && failures.push(problem);
	const windows = process.platform === "win32";
	let child: ChildProcess | undefined;
	const output: Buffer[] = [];
	let detached = false;
	try {
		if (windows) {
			detached = true;
			const started = dg(bin, ["daemon", "start"], env, work);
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

async function main(): Promise<number> {
	const { values } = parseArgs({ options: { dg: { type: "string" }, version: { type: "string" } } });
	if (!values.dg || !values.version) {
		console.error("usage: native-daemon-smoke.ts --dg <pair/dg> --version <x.y.z>   (DG_DAEMON_NATIVE=0 expects dg-core)");
		return 2;
	}
	const runtime: Runtime = process.env.DG_DAEMON_NATIVE === "0" ? "bun" : "native";
	const root = mkdtempSync(join(tmpdir(), "native-daemon-smoke-"));
	let failures: string[];
	try {
		failures = await smoke(resolve(values.dg), values.version, runtime, root);
	} finally {
		try {
			rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		} catch {}
	}
	for (const failure of failures) console.error(`::error::${failure}`);
	if (failures.length === 0) console.log(`the ${runtime} daemon (${IMAGES[runtime]}) served version ${values.version} from the pair layout`);
	return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
