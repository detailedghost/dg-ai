import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { describeError } from "../errors";

export function stderrText(stderr: unknown): string {
	if (typeof stderr === "string") return stderr;
	if (stderr instanceof Uint8Array) return new TextDecoder().decode(stderr);
	return "";
}

export function lastLine(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.at(-1) ?? "";
}

/** A spawn that did not exit 0. An empty test double is not a failure. */
export function spawnFailed(result: { error?: Error; status?: number | null }): boolean {
	if (result.error) return true;
	if (result.status === null) return true;
	return typeof result.status === "number" && result.status !== 0;
}

/** Detect WSL from its environment marker or Linux kernel version; unreadable kernel metadata returns false. */
export function isWSL(): boolean {
	if (process.env.WSL_DISTRO_NAME) return true;
	if (process.platform !== "linux") return false;
	try {
		return readFileSync("/proc/version", "utf8")
			.toLowerCase()
			.includes("microsoft");
	} catch {
		return false;
	}
}

/** Chromium flags for WSL: --disable-gpu keeps WSLg GPU work off the Windows host unless PW_WSL_GPU=1. */
export function wslChromiumArgs(
	env: Record<string, string | undefined> = process.env,
	wsl: boolean = isWSL(),
): string[] {
	return wsl && env.PW_WSL_GPU !== "1" ? ["--disable-gpu"] : [];
}

type Opener = [string, (url: string) => string[]];

const WSL_OPENERS: Opener[] = [
	["wslview", (u) => [u]],
	[
		"powershell.exe",
		(u) => [
			"-NoProfile",
			"-Command",
			`Start-Process '${u.replace(/'/g, "''")}'`,
		],
	],
	["cmd.exe", (u) => ["/c", "start", "", u]],
];

/** Injectable platform, WSL check, environment and spawn for tryOpen. */
export type OpenSeams = {
	/** On WSL, launch the Windows browser only when DG_OPEN_WINDOWS=1. */
	requireWindowsOptIn?: boolean;
	platform?: NodeJS.Platform;
	wsl?: boolean;
	env?: Record<string, string | undefined>;
	spawn?: (
		command: string,
		args: string[],
		options: { stdio: "ignore"; detached: true },
	) => {
		on(event: "error" | "spawn", listener: () => void): unknown;
		unref(): void;
	};
};

function openers(seams: OpenSeams): Opener[] {
	const override = (seams.env ?? process.env).DG_OPEN_COMMAND;
	if (override) return [[override, (u) => [u]]];
	if ((seams.platform ?? process.platform) === "darwin") {
		return [["open", (u) => [u]]];
	}
	if (seams.wsl ?? isWSL()) {
		const optedIn = (seams.env ?? process.env).DG_OPEN_WINDOWS === "1";
		return !seams.requireWindowsOptIn || optedIn ? WSL_OPENERS : [];
	}
	return [["xdg-open", (u) => [u]]];
}

const OPEN_FAILED_HINT = "could not open a browser";

/** The stderr line for a failed open; on WSL it names the DG_OPEN_WINDOWS opt-in. */
export function openFailedHint(wsl: boolean = isWSL()): string {
	return wsl
		? `${OPEN_FAILED_HINT} (set DG_OPEN_WINDOWS=1 to open the Windows browser)`
		: OPEN_FAILED_HINT;
}

/** Try platform URL launchers in order; true means a launcher spawned, not that the page loaded. DG_OPEN_COMMAND replaces the launchers; under NODE_ENV=test without it or a spawn seam, nothing launches. */
export function tryOpen(url: string, seams: OpenSeams = {}): Promise<boolean> {
	const env = seams.env ?? process.env;
	if (env.NODE_ENV === "test" && !env.DG_OPEN_COMMAND && !seams.spawn)
		return Promise.resolve(false);
	const candidates = openers(seams);
	const launch = seams.spawn ?? spawn;
	return new Promise((resolve) => {
		const attempt = (i: number) => {
			if (i >= candidates.length) return resolve(false);
			const [cmd, build] = candidates[i];
			const child = launch(cmd, build(url), {
				stdio: "ignore",
				detached: true,
			});
			child.on("error", () => attempt(i + 1));
			child.on("spawn", () => {
				child.unref();
				resolve(true);
			});
		};
		attempt(0);
	});
}

/** Stream native output without accumulating build logs; merged mode implements 2>&1. */
export function runNative(
	command: string,
	args: string[],
	cwd: string,
	merged = false,
): Promise<number> {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd,
			stdio: ["inherit", "inherit", merged ? 1 : "inherit"],
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			(merged ? process.stdout : process.stderr).write(
				`${command}: ${error.message}\n`,
			);
			resolve(error.code === "ENOENT" ? 127 : 126);
		});
		child.on("close", (code, signal) =>
			resolve(code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0)),
		);
	});
}

/** Run argv synchronously, returning trimmed UTF-8 stdout and throwing on startup or command failure. */
export function run(
	command: string,
	args: string[],
	options: { cwd?: string } = {},
): string {
	const r = spawnSync(command, args, { encoding: "utf8", cwd: options.cwd });
	if (r.error) {
		throw new Error(
			`${command} not found or failed to start: ${r.error.message}`,
		);
	}
	if (r.status !== 0) {
		throw new Error(
			`${command} ${args.join(" ")} failed: ${r.stderr || r.stdout}`,
		);
	}
	return r.stdout.trim();
}

type RunCaptureOptions = {
	/** Null ignores stdin; undefined retains the default closed pipe. */
	stdin?: string | Uint8Array | null;
	cwd?: string;
	timeoutMs?: number;
};

type RunCaptureResult<Output = string> = {
	status: number;
	signal: NodeJS.Signals | null;
	stdout: Output;
	stderr: Output;
};

/** Collect untrimmed UTF-8 streams and exit/signal status; startup errors reject instead of returning a status. */
export async function runCapture(
	command: string,
	args: string[],
	options: RunCaptureOptions = {},
): Promise<RunCaptureResult> {
	const result = await runCaptureBytes(command, args, options);
	return {
		...result,
		stdout: result.stdout.toString("utf8"),
		stderr: result.stderr.toString("utf8"),
	};
}

/** How long to wait for a closed pipe's final buffered output once the child itself has exited. */
const EXIT_TO_CLOSE_GRACE_MS = 500;

/**
 * Capture exact bytes and signal-derived status; startup errors reject and nonzero exits resolve.
 * Null stdin ignores input, undefined closes an empty pipe, and a string supplies its exact contents.
 */
export function runCaptureBytes(
	command: string,
	args: string[],
	options: RunCaptureOptions = {},
): Promise<RunCaptureResult<Buffer>> {
	return new Promise((resolve, reject) => {
		const captureOptions = {
			cwd: options.cwd,
			detached: options.timeoutMs !== undefined && process.platform !== "win32",
		};
		const child =
			options.stdin === null
				? spawn(command, args, {
						...captureOptions,
						stdio: ["ignore", "pipe", "pipe"],
					})
				: spawn(command, args, { ...captureOptions, stdio: "pipe" });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;
		let graceTimer: ReturnType<typeof setTimeout> | undefined;
		let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
		child.stdout.on("data", (chunk: Buffer) => {
			stdout.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr.push(chunk);
		});
		child.on("error", (error) => {
			clearTimeout(timeoutTimer);
			reject(error);
		});
		const settle = (code: number | null, signal: NodeJS.Signals | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(graceTimer);
			clearTimeout(timeoutTimer);
			const status =
				code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0);
			resolve({
				status,
				signal,
				stdout: Buffer.concat(stdout),
				stderr: Buffer.concat(stderr),
			});
		};
		if (options.timeoutMs !== undefined) {
			timeoutTimer = setTimeout(() => {
				if (typeof child.pid === "number") killProcessTree(child.pid);
			}, options.timeoutMs);
		}
		child.on("close", settle);
		child.on("exit", (code, signal) => {
			graceTimer = setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
				settle(code, signal);
			}, EXIT_TO_CLOSE_GRACE_MS);
		});
		child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code !== "EPIPE") reject(error);
		});
		try {
			if (typeof options.stdin === "string" || options.stdin instanceof Uint8Array)
				child.stdin?.write(options.stdin);
			child.stdin?.end();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error);
		}
	});
}

/** Wait for stdout to accept the text, propagating write errors. */
export function writeStdout(value: string | Uint8Array): Promise<void> {
	return new Promise((resolve, reject) => {
		const onError = (error: Error) => reject(error);
		process.stdout.on("error", onError);
		process.stdout.write(value, (error) => {
			setImmediate(() => process.stdout.off("error", onError));
			if (error) reject(error);
			else resolve();
		});
	});
}

/** Wait for stderr to accept the text, propagating write errors. */
export function writeStderr(value: string): Promise<void> {
	return new Promise((resolve, reject) => {
		process.stderr.write(value, (error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

/** Reads stdin, abandoning it the moment it passes the cap; undefined means it did. */
export async function readCappedStdin(
	capBytes: number,
): Promise<string | undefined> {
	return (await readCappedStdinBytes(capBytes))?.toString("utf8");
}

/** Like readCappedStdin, but keeps the raw bytes. */
export async function readCappedStdinBytes(
	capBytes: number,
): Promise<Buffer | undefined> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = Bun.stdin.stream().getReader();
	try {
		for (
			let next = await reader.read();
			!next.done;
			next = await reader.read()
		) {
			total += next.value.byteLength;
			if (total > capBytes) return undefined;
			chunks.push(next.value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks);
}

type KillSeams = {
	platform?: NodeJS.Platform;
	kill?: (pid: number, signal: NodeJS.Signals) => void;
	exec?: (command: string, args: string[]) => void;
};

/** True when the pid exists; EPERM counts because the process is alive but not ours. */
export function isAlive(
	pid: number,
	signal: (pid: number, signal: 0) => void = process.kill.bind(process),
): boolean {
	try {
		signal(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Pids 0 and 1 and every non-integer would signal a group or init, never one process. */
export function isSignalablePid(pid: number): boolean {
	return Number.isInteger(pid) && pid > 1;
}

/** Kills a process and its children; on POSIX tries the group (-pid) before the pid. */
export function killProcessTree(
	pid: number,
	{
		platform = process.platform,
		kill = process.kill.bind(process),
		exec = (command, args) => {
			spawnSync(command, args, { stdio: "ignore", windowsHide: true });
		},
	}: KillSeams = {},
): void {
	if (!isSignalablePid(pid)) return;
	if (platform === "win32") {
		exec("taskkill", ["/T", "/F", "/PID", String(Math.trunc(pid))]);
		return;
	}
	try {
		kill(-pid, "SIGKILL");
	} catch {
		try {
			kill(pid, "SIGKILL");
		} catch {
			return;
		}
	}
}

export type RunResult = { code: number; stdout: string; stderr: string };

function envRecord(env: NodeJS.ProcessEnv): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}

/** Run an argv with captured output and no shell; a spawn failure gives code 1. */
export async function runArgv(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<RunResult> {
	let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
	try {
		proc = Bun.spawn(argv, {
			stdout: "pipe",
			stderr: "pipe",
			stdin: "ignore",
			env: envRecord(env),
		});
	} catch (err) {
		return { code: 1, stdout: "", stderr: describeError(err) };
	}
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}
