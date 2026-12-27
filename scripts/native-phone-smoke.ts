#!/usr/bin/env bun
/** Starts the native phone listener from the packaged release layout and fails unless it runs native. */
import { chmodSync, copyFileSync, existsSync, statSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { generateSecretKey, nip19 } from "nostr-tools";
import { resolveDgPaths } from "@dg/common/node";
import { seedListenerHome, startStub, writeDaemonHandle } from "./native-listener-ram";

const READY_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 10_000;
const POLL_MS = 20;
const CORE_MISSING = "dg-core not found";
const CORE_MISSING_EXIT = 127;

export type Packaged = { launcher: string; versionDir: string };

export const sqliteLoadName = (rid: string): string =>
	rid.startsWith("win-") ? "e_sqlite3.dll" : rid.startsWith("osx-") ? "libe_sqlite3.dylib" : "libe_sqlite3.so";

/** Lays out front door and library the way the installers do, with no dg-core beside them. */
export function packageLayout(options: { root: string; rid: string; version: string; front: string; sqlite: string | undefined }): Packaged {
	const windows = options.rid.startsWith("win-");
	const exe = windows ? "dg.exe" : "dg";
	const versionDir = join(options.root, "bin", options.version);
	mkdirSync(versionDir, { recursive: true });
	copyFileSync(options.front, join(versionDir, exe));
	chmodSync(join(versionDir, exe), 0o755);
	if (options.sqlite) copyFileSync(options.sqlite, join(versionDir, sqliteLoadName(options.rid)));
	const launcherDir = join(options.root, "launcher");
	mkdirSync(launcherDir, { recursive: true });
	if (windows) {
		linkSync(join(versionDir, exe), join(launcherDir, exe));
		if (options.sqlite) linkSync(join(versionDir, sqliteLoadName(options.rid)), join(launcherDir, sqliteLoadName(options.rid)));
	} else {
		symlinkSync(options.version, join(options.root, "bin", "current"));
		symlinkSync(join(options.root, "bin", "current", exe), join(launcherDir, exe));
	}
	return { launcher: join(launcherDir, exe), versionDir };
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
	const deadline = performance.now() + timeoutMs;
	while (performance.now() < deadline) {
		if (check()) return true;
		await Bun.sleep(POLL_MS);
	}
	return check();
}

const SCRUBBED = ["DG_", "CLAUDE", "CODEX_", "GROK_"];

function listenerEnv(home: string, native = "1"): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !SCRUBBED.some((prefix) => key.startsWith(prefix))) env[key] = value;
	}
	return { ...env, HOME: home, DG_HOME: home, DG_PHONE_NATIVE: native };
}

export async function expectNative(launcher: string, root: string, version: string): Promise<string[]> {
	const secret = generateSecretKey();
	const stub = startStub(nip19.nsecEncode(secret));
	const env = listenerEnv(join(root, "home"));
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		const pidFile = join(resolveDgPaths({ env }).phoneRoot, "listener.pid");
		const child = Bun.spawn([launcher, "agent", "phone", "listen"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const stderr = new Response(child.stderr).text();
		const isReady = () => existsSync(pidFile) && stub.requests() >= 2;
		await waitFor(() => isReady() || child.exitCode !== null, READY_TIMEOUT_MS);
		const failures: string[] = [];
		if (!isReady()) {
			child.kill();
			await child.exited;
			return [`the listener never became ready, so it did not run native: ${(await stderr).trim()}`];
		}
		const socket = join(resolveDgPaths({ env }).phoneRoot, "listener.sock");
		if (process.platform !== "win32") {
			if (!(await waitFor(() => existsSync(socket), READY_TIMEOUT_MS))) failures.push("the listener served no local socket");
			else if ((statSync(socket).mode & 0o777) !== 0o600) failures.push(`listener.sock mode is ${(statSync(socket).mode & 0o777).toString(8)}, expected 600`);
		}
		const pid = JSON.parse(readFileSync(pidFile, "utf8")) as { pid: number; version: string };
		if (pid.version !== version) failures.push(`listener.pid version is '${pid.version}', expected ${version}`);
		if (pid.pid !== child.pid) failures.push(`listener.pid names process ${pid.pid}, expected the launched dg ${child.pid}`);
		child.kill(process.platform === "win32" ? undefined : "SIGTERM");
		const stopped = await Promise.race([child.exited, Bun.sleep(STOP_TIMEOUT_MS).then(() => undefined)]);
		if (stopped === undefined) {
			child.kill("SIGKILL");
			failures.push("the listener did not stop within 10 s of SIGTERM");
		} else if (process.platform !== "win32" && stopped !== 0) {
			failures.push(`the listener exited ${stopped} after SIGTERM, expected 0: ${(await stderr).trim()}`);
		}
		if (process.platform !== "win32" && existsSync(socket)) failures.push("listener.sock is still there after SIGTERM");
		return failures;
	} finally {
		stub.stop();
	}
}

export async function expectStaleSocketReplaced(launcher: string, root: string): Promise<string[]> {
	const secret = generateSecretKey();
	const stub = startStub(nip19.nsecEncode(secret));
	const env = listenerEnv(join(root, "home"));
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		const paths = resolveDgPaths({ env });
		const socket = join(paths.phoneRoot, "listener.sock");
		const spawn = () => Bun.spawn([launcher, "agent", "phone", "listen"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const first = spawn();
		if (!(await waitFor(() => existsSync(socket), READY_TIMEOUT_MS))) {
			first.kill("SIGKILL");
			return ["the first listener served no local socket"];
		}
		first.kill("SIGKILL");
		await first.exited;
		if (!existsSync(socket)) return ["kill -9 left no stale socket file, so the replace case is not proven"];
		const second = spawn();
		const failures: string[] = [];
		const answers = await waitFor(() => {
			try {
				return Bun.spawnSync(["python3", "-c", `import socket,sys;s=socket.socket(socket.AF_UNIX);s.settimeout(1);s.connect(${JSON.stringify(socket)})`]).exitCode === 0;
			} catch {
				return false;
			}
		}, READY_TIMEOUT_MS);
		second.kill("SIGTERM");
		await Promise.race([second.exited, Bun.sleep(STOP_TIMEOUT_MS)]);
		if (second.exitCode === null) second.kill("SIGKILL");
		const stderr = await new Response(second.stderr).text();
		if (!answers) failures.push(`the next listener did not replace the stale socket: ${stderr.trim()}`);
		return failures;
	} finally {
		stub.stop();
	}
}

type Exit = { code: number; stderr: string };

async function runToExit(launcher: string, root: string, env: Record<string, string>): Promise<Exit> {
	const child = Bun.spawn([launcher, "agent", "phone", "listen"], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
	const stderr = await new Response(child.stderr).text();
	const code = await child.exited;
	clearTimeout(timer);
	return { code, stderr };
}

const fellBack = ({ code, stderr }: Exit): boolean => code === CORE_MISSING_EXIT && stderr.includes(CORE_MISSING);

const notFallenBack = (when: string, { code, stderr }: Exit): string =>
	`${when} the front door must fall back to dg-core (exit ${CORE_MISSING_EXIT}), got exit ${code}: ${stderr.trim()}`;

export async function expectNoSocketWhenNativeOff(launcher: string, root: string): Promise<string[]> {
	const secret = generateSecretKey();
	const stub = startStub(nip19.nsecEncode(secret));
	const env = listenerEnv(join(root, "home"), "0");
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		const { phoneRoot } = resolveDgPaths({ env });
		let created = false;
		const watcher = watch(phoneRoot, (_, name) => {
			if (name === "listener.sock") created = true;
		});
		try {
			const exit = await runToExit(launcher, root, env);
			await Bun.sleep(POLL_MS);
			const failures: string[] = [];
			if (created || existsSync(join(phoneRoot, "listener.sock"))) failures.push("DG_PHONE_NATIVE=0 still created listener.sock");
			if (!fellBack(exit)) failures.push(notFallenBack("with DG_PHONE_NATIVE=0", exit));
			return failures;
		} finally {
			watcher.close();
		}
	} finally {
		stub.stop();
	}
}

export async function expectFallback(launcher: string, root: string): Promise<string[]> {
	const secret = generateSecretKey();
	const stub = startStub(nip19.nsecEncode(secret));
	const env = listenerEnv(join(root, "home"));
	try {
		seedListenerHome(env, `ws://127.0.0.1:${stub.port}`, secret);
		writeDaemonHandle(env, stub.port);
		const exit = await runToExit(launcher, root, env);
		return fellBack(exit) ? [] : [notFallenBack("without the library", exit)];
	} finally {
		stub.stop();
	}
}

async function main(): Promise<number> {
	const { values } = parseArgs({
		options: {
			front: { type: "string" },
			sqlite: { type: "string" },
			rid: { type: "string" },
			version: { type: "string" },
		},
	});
	if (!values.front || !values.sqlite || !values.rid || !values.version) {
		console.error("usage: native-phone-smoke.ts --front <dg-front-rid> --sqlite <dg-sqlite-rid.ext> --rid <rid> --version <x.y.z>");
		return 2;
	}
	const { rid, version } = values;
	const scratch = mkdtempSync(join(process.platform === "win32" ? tmpdir() : (process.env.DG_SMOKE_TMP ?? "/tmp"), "dgs-"));
	const failures: string[] = [];
	try {
		const full = packageLayout({ root: join(scratch, "full"), rid, version, front: resolve(values.front), sqlite: resolve(values.sqlite) });
		failures.push(...(await expectNative(full.launcher, join(scratch, "full"), version)));
		if (process.platform !== "win32") {
			failures.push(...(await expectStaleSocketReplaced(full.launcher, join(scratch, "full"))));
			failures.push(...(await expectNoSocketWhenNativeOff(full.launcher, join(scratch, "full"))));
			const bare = packageLayout({ root: join(scratch, "bare"), rid, version, front: resolve(values.front), sqlite: undefined });
			failures.push(...(await expectFallback(bare.launcher, join(scratch, "bare"))));
		}
	} finally {
		try {
			rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		} catch {}
	}
	for (const failure of failures) console.error(`::error::${failure}`);
	if (failures.length === 0) console.log(`native phone listener runs from the packaged ${rid} layout and reports ${version}`);
	return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
