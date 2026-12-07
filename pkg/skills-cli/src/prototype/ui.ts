import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { scratchDir, selfCommand, tryOpen } from "@dg/common/node";
import { acceptanceHook, markFinal } from "./accepted";
import { assertSavedState, type Flags, parseFlags } from "./args";
import { parseManifestSource, render } from "./manifest";
import { rememberAccess } from "./signin";
import {
	assertNotSelftestName,
	assertProtoName,
	protoDir,
	sentinelPaths,
} from "./paths";
import { type WaitResult, printWait, wait, waitExitCode } from "./sentinels";

const SERVER_START_MS = 10_000;
const STALE_SENTINELS = [".selection", ".reject", ".more", ".notes", ".decision", ".url", ".claimed"];
const LAST_DIRECTORY = "_last";
const BOUND_LINE = /^prototype-serve: http:\/\/127\.0\.0\.1:(\d+)\//;

export interface UiState {
	name: string;
	cwd: string;
	sentinelDir: string;
	htmlPath: string;
	pid: number;
	port: number;
	light: boolean;
	series?: boolean;
	round?: number;
	sessionId?: string;
	prototype?: string;
	labels?: Record<string, string>;
	recordDir?: string;
	signIn?: string;
	stateName?: string;
}

type Described = Pick<
	UiState,
	"prototype" | "labels" | "recordDir" | "signIn" | "stateName"
>;

function stateDirectory(): string {
	return scratchDir("prototype-ui", { cwdScope: false });
}

function pinCwd(): string {
	return join(stateDirectory(), "_cwd");
}

function insideStateDirectory(name: string, extension: string): string {
	assertProtoName(name);
	const root = resolve(stateDirectory());
	const path = resolve(root, `${name}${extension}`);
	if (!path.startsWith(`${root}${sep}`))
		throw new Error(`invalid prototype name: ${JSON.stringify(name)}`);
	return path;
}

function statePathFor(name: string): string {
	return insideStateDirectory(name, ".json");
}

/** Load the recorded session for a chain key; wait, status and stop read this instead of the ambient cwd. */
export function loadState(name: string): UiState | undefined {
	const path = statePathFor(name);
	try {
		return JSON.parse(readFileSync(path, "utf8")) as UiState;
	} catch {
		return undefined;
	}
}

function lastPathFor(name: string): string {
	assertProtoName(name);
	return join(stateDirectory(), LAST_DIRECTORY, `${name}.json`);
}

/** The sentinel directory of a stopped session, so its kept pick stays reachable from any cwd. */
export function loadLastSentinelDir(name: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(lastPathFor(name), "utf8"));
		const dir =
			parsed && typeof parsed === "object" && "sentinelDir" in parsed && typeof parsed.sentinelDir === "string"
				? parsed.sentinelDir
				: undefined;
		return dir && existsSync(sentinelPaths(dir).claimed) ? dir : undefined;
	} catch {
		return undefined;
	}
}

function saveState(state: UiState): void {
	mkdirSync(stateDirectory(), { recursive: true });
	writeFileSync(
		statePathFor(state.name),
		`${JSON.stringify(state, null, 2)}\n`,
	);
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function clearSentinels(dir: string, keep?: string): void {
	for (const name of STALE_SENTINELS)
		if (name !== keep) rmSync(join(dir, name), { force: true });
}

function bumpReloadToken(dir: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(sentinelPaths(dir).reload, `${Date.now()}\n`);
}

async function launchServer(
	htmlPath: string,
	name: string,
	state: Pick<UiState, "cwd" | "sentinelDir" | "light">,
	port: number,
	idleSec: number,
): Promise<{ pid: number; port: number }> {
	const proc = Bun.spawn({
		cmd: selfCommand([
			"prototype",
			"serve",
			htmlPath,
			name,
			`--port=${port}`,
			`--idle=${idleSec}`,
			`--dir=${state.sentinelDir}`,
			...(state.light ? ["--light"] : []),
		]),
		cwd: state.cwd,
		stdout: "pipe",
		stderr: "ignore",
		stdin: "ignore",
	});
	const reader = proc.stdout.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let bound: number | undefined;
	const deadline = Date.now() + SERVER_START_MS;
	while (bound === undefined && Date.now() < deadline) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const newline = buffer.indexOf("\n");
		if (newline === -1) continue;
		const match = BOUND_LINE.exec(buffer.slice(0, newline));
		if (match) bound = Number(match[1]);
		buffer = buffer.slice(newline + 1);
	}
	reader.releaseLock();
	if (bound === undefined) {
		proc.kill();
		throw new Error("prototype serve did not report a bound port within 10s");
	}
	proc.unref();
	return { pid: proc.pid, port: bound };
}

function terminate(pid: number): void {
	try {
		process.kill(pid, "SIGTERM");
	} catch {
		return;
	}
}

function stopSession(state: UiState): void {
	if (isPidAlive(state.pid)) terminate(state.pid);
	for (const path of [statePathFor(state.name), state.htmlPath])
		rmSync(path, { force: true });
	clearSentinels(state.sentinelDir, ".claimed");
	const pointer = lastPathFor(state.name);
	rmSync(pointer, { force: true });
	if (!existsSync(sentinelPaths(state.sentinelDir).claimed)) return;
	mkdirSync(dirname(pointer), { recursive: true });
	writeFileSync(
		pointer,
		`${JSON.stringify({ sentinelDir: state.sentinelDir })}\n`,
	);
}

function finish(result: WaitResult, state: UiState): number {
	if (result.status === "ok" && result.notes === "" && !state.series)
		stopSession(state);
	return waitExitCode(result);
}

/** Claim a session's decision as one JSON line, from the sentinel directory recorded when it started. */
export async function waitSession(
	state: UiState,
	timeoutSec: number,
): Promise<number> {
	const target =
		state.prototype && state.recordDir
			? {
					dir: state.recordDir,
					name: state.prototype,
					chain: state.name,
					labels: state.labels,
					...(state.signIn ? { signIn: state.signIn } : {}),
					...(state.stateName ? { stateName: state.stateName } : {}),
				}
			: undefined;
	return finish(
		await wait(
			sentinelPaths(state.sentinelDir),
			timeoutSec,
			target && acceptanceHook(target),
			(claimed) => printWait(claimed, true),
			{
				round: state.round ?? 1,
				superseded: () => {
					const current = loadState(state.name);
					return (
						current !== undefined &&
						(current.sessionId !== state.sessionId ||
							(current.round ?? 1) !== (state.round ?? 1))
					);
				},
			},
		),
		state,
	);
}

/** Render a manifest or ProtoPlan, serve it on one chain-keyed server and tab, and block for the decision. */
export async function runUi(argv: string[]): Promise<number> {
	const flags = parseFlags(argv, [
		"--chain",
		"--series",
		"--light",
		"--port",
		"--timeout",
		"--no-open",
		"--sign-in",
		"--state",
	]);
	assertSavedState(flags);
	const source = flags.rest[0];
	if (!source) throw new Error("ui requires <manifest-file|->");
	const manifest = parseManifestSource(
		source === "-" ? readFileSync(0, "utf8") : readFileSync(source, "utf8"),
	);
	const rendered = render(manifest);
	const html = flags.series
		? rendered.replace(
				"<head>",
				"<head>\n<script>window.__protoSeries=true</script>",
			)
		: rendered;
	const key = assertNotSelftestName(
		assertProtoName(flags.chain ?? manifest.chain),
	);

	const recordDir = protoDir(manifest.name, { cwd: process.cwd(), light: flags.light });
	rememberAccess(recordDir, { signIn: flags.signIn, stateName: flags.stateName });
	const described: Described = {
		prototype: manifest.name,
		labels: manifest.labels,
		recordDir,
		signIn: flags.signIn,
		stateName: flags.stateName,
	};
	const existing = loadState(key);
	let state: UiState;
	if (existing && isPidAlive(existing.pid)) {
		state = {
			...existing,
			...described,
			recordDir:
				existing.recordDir && existing.prototype === described.prototype
					? existing.recordDir
					: described.recordDir,
			series: flags.series,
			round: (existing.round ?? 1) + 1,
		};
		saveState(state);
		writeFileSync(existing.htmlPath, html);
		bumpReloadToken(existing.sentinelDir);
		clearSentinels(existing.sentinelDir);
	} else {
		state = await startSession(key, html, flags, described);
	}
	return waitSession(state, flags.timeoutSec);
}

async function startSession(
	key: string,
	html: string,
	flags: Flags,
	described: Described,
): Promise<UiState> {
	const cwd = pinCwd();
	mkdirSync(cwd, { recursive: true });
	const htmlPath = insideStateDirectory(key, ".html");
	writeFileSync(htmlPath, html);
	const sentinelDir = protoDir(key, { cwd, light: flags.light });
	clearSentinels(sentinelDir);
	bumpReloadToken(sentinelDir);
	const { pid, port } = await launchServer(
		htmlPath,
		key,
		{ cwd, sentinelDir, light: flags.light },
		flags.port,
		flags.timeoutSec,
	);
	const state: UiState = {
		name: key,
		cwd,
		sentinelDir,
		htmlPath,
		pid,
		port,
		light: flags.light,
		series: flags.series,
		round: 1,
		sessionId: randomUUID(),
		...described,
	};
	rmSync(lastPathFor(key), { force: true });
	saveState(state);
	if (!flags.noOpen && !(await tryOpen(`http://127.0.0.1:${port}/`)))
		process.stderr.write(
			"prototype: warning: failed to auto-open the browser (continuing anyway)\n",
		);
	return state;
}

/** Stop a session's server and drop its state; stopping an unknown chain is a no-op. */
export function stopChain(name: string): string {
	const state = loadState(name);
	if (state) {
		if (state.recordDir) markFinal(state.recordDir);
		stopSession(state);
	}
	return `${JSON.stringify({ status: "stopped", chain: name, found: state !== undefined })}\n`;
}

export function openInBrowser(target: string): Promise<boolean> {
	if (/^https?:\/\//.test(target) || !existsSync(target))
		return tryOpen(target);
	const converted = spawnSync("wslpath", ["-w", target], { encoding: "utf8" });
	return tryOpen(converted.status === 0 ? converted.stdout.trim() : target);
}
