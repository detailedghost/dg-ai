import { spawn } from "node:child_process";
import { chmodSync, closeSync, openSync, readFileSync } from "node:fs";
import { chromiumSpec, startNotice } from "./blood-fallback";
import { BrowserMissingError, type LaunchPick, type LaunchSpec, pickLaunch } from "./browser";
import { daemonCommand } from "./daemon-command";
import {
	closeFailure,
	isLive,
	logPathFor,
	read,
	reapStale,
	remove,
	type SessionRecord,
	stopSession,
	uncheckedNote,
} from "./registry";
import { call, type DaemonRequest } from "./socket";
import type { ClientEnv } from "./spec";

/** Covers the start of the browser, the proof of the name block and the first check of its tabs. */
export const READY_TIMEOUT_MS = 50_000;
const LOG_TAIL_LINES = 12;
const NOTICE_DETAIL_MAX = 120;

export const refusal = (
	record: Pick<SessionRecord, "name" | "cwd" | "pid">,
): string =>
	`session '${record.name}' is open from ${record.cwd} (pid ${record.pid}). ` +
	`Run 'pw -s=${record.name} close' there or pick another -s=${record.name}.`;

function logTail(file: string): string {
	try {
		return readFileSync(file, "utf8")
			.trimEnd()
			.split("\n")
			.slice(-LOG_TAIL_LINES)
			.join("\n");
	} catch {
		return "";
	}
}

class NotReady extends Error {}

export function startDetail(key: string, error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const log = logTail(logPathFor(key));
	return error instanceof NotReady ? [message, log].filter(Boolean).join("\n") : log || message;
}

export async function releaseKey(
	{ key, scratch }: Pick<SessionRecord, "key" | "scratch">,
	env: ClientEnv,
	closeBrowser?: (profileDir: string) => Promise<unknown>,
): Promise<number | null> {
	const existing = read(key);
	if (existing && isLive(existing)) {
		if (!scratch && existing.cwd !== env.cwd) {
			env.err(refusal(existing));
			return 1;
		}
		if (!(await stopSession(existing, { closeBrowser }))) {
			env.err(closeFailure(existing));
			return 1;
		}
	} else if (existing) await reapStale(closeBrowser);
	return null;
}

export function startDaemon(spec: LaunchSpec, readyMs = READY_TIMEOUT_MS): Promise<number> {
	const logFile = logPathFor(spec.key);
	const errFd = openSync(logFile, "w", 0o600);
	chmodSync(logFile, 0o600);
	const [command, ...daemonArgs] = daemonCommand();
	const child = spawn(
		command as string,
		[...daemonArgs, JSON.stringify(spec)],
		{
			cwd: spec.cwd,
			detached: true,
			stdio: ["ignore", "pipe", errFd],
		},
	);
	closeSync(errFd);

	return new Promise<number>((resolve, reject) => {
		let output = "";
		const timer = setTimeout(
			() =>
				fail(new NotReady([`Daemon did not become ready within ${readyMs / 1000} s`, uncheckedNote(spec)].filter(Boolean).join("\n"))),
			readyMs,
		);
		const onError = (error: Error) => fail(error.message);
		const onExit = (code: number | null) =>
			fail(`Daemon exited with code ${code} before it was ready`);
		const onData = (chunk: string) => {
			output += chunk;
			const line = output
				.split("\n")
				.slice(0, -1)
				.find((l) => l.startsWith("READY ") || l.startsWith("ERROR "));
			if (!line) return;
			if (line.startsWith("ERROR ")) return fail(line.slice("ERROR ".length));
			settle();
			child.stdout?.destroy();
			child.unref();
			resolve(child.pid as number);
		};
		const settle = () => {
			clearTimeout(timer);
			child.off("error", onError);
			child.off("exit", onExit);
			child.stdout?.off("data", onData);
		};
		const fail = (failure: string | Error) => {
			settle();
			child.kill("SIGKILL");
			reject(typeof failure === "string" ? new Error(failure) : failure);
		};
		child.on("error", onError);
		child.on("exit", onExit);
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", onData);
	});
}

export async function launch(
	spec: LaunchSpec,
	url: string | undefined,
	env: ClientEnv,
	onFailure: () => Promise<unknown> = async () => undefined,
	seams: { startDaemon?: (spec: LaunchSpec) => Promise<number>; pickLaunch?: () => LaunchPick } = {},
): Promise<number> {
	const start = seams.startDaemon ?? startDaemon;
	const failed = async (error: unknown): Promise<number> => {
		remove(spec.key);
		await onFailure().catch(() => undefined);
		env.err(`### Error\n${startDetail(spec.key, error)}`);
		return 1;
	};
	let opened = spec;
	let pid: number;
	let notice: string | undefined;
	try {
		pid = await start(spec);
	} catch (error) {
		const chromium = spec.fallback === true ? chromiumFor(spec, seams.pickLaunch) : undefined;
		if (!chromium) return failed(error);
		const [detail = "", ...rest] = String(error instanceof Error ? error.message : error).split("\n");
		if (error instanceof NotReady && rest.length > 0) env.err(rest.join("\n"));
		notice = startNotice(detail.slice(0, NOTICE_DETAIL_MAX));
		remove(spec.key);
		try {
			pid = await start(chromium);
		} catch (retry) {
			return failed(retry);
		}
		opened = chromium;
	}

	env.out(`### Browser \`${spec.name}\` opened with pid ${pid}.`);
	if (opened.browser === "blood") env.out("- Browser: blood");
	if (notice) env.err(notice);
	return runRemote(opened, url ? ["goto", url] : undefined, env);
}

function chromiumFor(spec: LaunchSpec, pick = () => pickLaunch()): LaunchSpec | undefined {
	try {
		return chromiumSpec(spec, pick());
	} catch (error) {
		if (error instanceof BrowserMissingError) return undefined;
		throw error;
	}
}

export async function runRemote(
	record: Pick<SessionRecord, "socketPath" | "fallback">,
	argv: string[] | undefined,
	env: ClientEnv,
): Promise<number> {
	const request: DaemonRequest = argv
		? { id: "run", method: "run", params: { argv, cwd: env.cwd, raw: false } }
		: { id: "ping", method: "ping" };
	const response = await call(record, request);
	if ("error" in response) {
		env.err(response.error);
		return 1;
	}
	const { result } = response;
	if (result.notice) env.err(result.notice);
	(result.exitCode === 0 ? env.out : env.err)(result.text);
	return result.exitCode;
}
