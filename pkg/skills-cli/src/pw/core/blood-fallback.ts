import { commandName, normalize, parse } from "./args";
import { BrowserMissingError, type LaunchPick, type LaunchSpec, launchTarget, pickLaunch } from "./browser";
import { releaseKey, startDaemon, startDetail } from "./launch";
import { isLive, read, type SessionRecord } from "./registry";
import { call, type DaemonRequest, type DaemonResult } from "./socket";
import type { ClientEnv } from "./spec";
import { isRef } from "./targets";
import screenshotSpec from "../commands/screenshot/spec";
import snapshotSpec from "../commands/snapshot/spec";

export const CLEAN_VERBS = [
	"goto",
	"snapshot",
	"screenshot",
	"pdf",
	"console",
	"network",
	"tab-list",
	"cookie-list",
	"cookie-get",
	"localstorage-list",
	"localstorage-get",
	"sessionstorage-list",
	"sessionstorage-get",
] as const;

const READ_VERBS = ["snapshot", "screenshot", "pdf"];
const TIMEOUT = /Timeout \d+ms exceeded/;
const NET_ERROR = /^(?:page\.)?goto: (net::ERR_[A-Z0-9_]+)/;

export const STATE_LOAD_REASON = "state-load does not run in Blood Browser";

const firstLine = (text: string | undefined): string | undefined => text?.split("\n", 1)[0];

/** Why a verb failed in a way that a switch to Chromium can fix, read from the first line of the two errors and the status only. */
export function failureOf(
	verb: string,
	rawError: string | undefined,
	rawSnapshotError: string | undefined,
	status: number | undefined,
): string | undefined {
	if (verb === "state-load") return STATE_LOAD_REASON;
	const error = firstLine(rawError);
	const snapshotError = firstLine(rawSnapshotError);
	const errors = [error, snapshotError];
	if (errors.some((text) => text?.includes("has been closed"))) return undefined;
	if (verb === "goto" && status === 429) return undefined;
	if (verb === "goto" && error !== undefined) {
		const code = NET_ERROR.exec(error)?.[1];
		if (code) return `the page did not load: ${code}`;
		if (TIMEOUT.test(error)) return "the page did not load: timeout";
	}
	if (errors.some((text) => text?.includes("Page memory limit exceeded"))) return "the page script failed";
	if (snapshotError !== undefined && TIMEOUT.test(snapshotError)) return "the page script failed";
	if (error !== undefined && READ_VERBS.includes(verb) && TIMEOUT.test(error)) return "the page script failed";
	if (errors.some((text) => text?.includes("Target crashed") || text?.includes("Page crashed"))) return "the page crashed";
	if (verb === "goto" && error === undefined && status === 403) return "the site answered 403";
	return undefined;
}

export const dirtyLine = (reason: string, dirtyVerb: string, verb: string): string =>
	`dg stayed in Blood Browser (${reason}): pw ${dirtyVerb} already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw ${verb} again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.`;

export type LeaveTarget = Pick<SessionRecord, "name" | "key" | "socketPath" | "cwd" | "outputDir" | "codegen" | "snapshotDepth"> & Partial<Pick<SessionRecord, "pid">>;

export type RunRequest = Extract<DaemonRequest, { params: unknown }>;

export type Leave = (target: LeaveTarget, request: RunRequest, reply: DaemonResult, env: ClientEnv) => Promise<DaemonResult>;

export type LeaveSeams = {
	pickLaunch(): LaunchPick;
	readRecord(key: string): SessionRecord | null;
	isLive(record: SessionRecord): boolean;
	releaseKey: typeof releaseKey;
	startDaemon(spec: LaunchSpec): Promise<number>;
	call: typeof call;
};

export function chromiumSpec(target: LeaveTarget, pick: LaunchPick, lease?: string): LaunchSpec {
	return {
		name: target.name,
		key: target.key,
		socketPath: target.socketPath,
		cwd: target.cwd,
		outputDir: target.outputDir,
		codegen: target.codegen,
		...(target.snapshotDepth === undefined ? {} : { snapshotDepth: target.snapshotDepth }),
		mode: "local",
		headless: true,
		scratch: true,
		profileDir: null,
		...(lease === undefined ? {} : { lease }),
		...launchTarget(pick),
	};
}

export const startNotice = (detail: string): string =>
	`- Browser: chromium. Blood Browser did not start (${detail}), so dg opened this session in Chromium.`;

const switchNotice = (reason: string, verb: string, address: string | undefined): string =>
	`- Browser: chromium. dg left Blood Browser (${reason}) and ran pw ${verb} one time in Chromium${address === undefined ? "" : `, after it loaded ${address} again`}. Element refs from before are stale.`;

const noChromiumLine = (reason: string): string =>
	`dg stayed in Blood Browser (${reason}): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.`;

const chromiumStartLine = (reason: string): string => `dg left Blood Browser (${reason}), but Chromium did not start. No session is open.`;

function realSeams(): LeaveSeams {
	return { pickLaunch: () => pickLaunch(), readRecord: read, isLive, releaseKey, startDaemon, call };
}

async function send(seams: LeaveSeams, target: LeaveTarget, request: RunRequest): Promise<DaemonResult> {
	try {
		const response = await seams.call(target, request);
		return "error" in response ? { text: response.error, exitCode: 1 } : response.result;
	} catch (error) {
		return { text: error instanceof Error ? error.message : String(error), exitCode: 1 };
	}
}

const stay = (seams: LeaveSeams, target: LeaveTarget, lease: string | undefined): Promise<unknown> =>
	lease === undefined ? Promise.resolve() : seams.call(target, { id: "stay", method: "stay", lease }, 5_000).catch(() => undefined);

async function commit(seams: LeaveSeams, target: LeaveTarget, lease: string | undefined): Promise<boolean> {
	if (lease === undefined) return false;
	try {
		const response = await seams.call(target, { id: "commit", method: "commit", lease }, 5_000);
		return "result" in response && response.result.exitCode === 0;
	} catch {
		return false;
	}
}

const savedLine = (reason: string, name: string): string =>
	`dg stayed in Blood Browser (${reason}): a saved session named ${name} is open, and commands could reach it while dg moves this one. Next: run pw close, open with --scratch --headless --browser=chromium, and run the command again.`;

const movedLine = (reason: string): string =>
	`dg stayed in Blood Browser (${reason}): the session changed before dg could move it, and dg ran nothing again. Next: run the command again.`;

function elementOf(verb: string, argv: readonly string[]): string | undefined {
	const spec = verb === "snapshot" ? snapshotSpec : verb === "screenshot" ? screenshotSpec : undefined;
	if (spec === undefined) return undefined;
	try {
		const target = parse([...argv], spec).positionals[0];
		return target !== undefined && (isRef(target) || target.includes("aria-ref=")) ? target : undefined;
	} catch {
		return undefined;
	}
}

const staleRefLine = (reason: string, verb: string, ref: string): string =>
	`dg left Blood Browser (${reason}) and did not run pw ${verb} ${ref}: a ref from Blood Browser can name another element in Chromium. Next: take a new ref from the snapshot of this page and run pw ${verb} again.`;

/** Moves a Blood session to a new Chromium session and runs the request there one time. */
export async function leaveBlood(
	target: LeaveTarget,
	request: RunRequest,
	reply: DaemonResult,
	env: ClientEnv,
	overrides: Partial<LeaveSeams> = {},
): Promise<DaemonResult> {
	const seams = { ...realSeams(), ...overrides };
	const blood = { text: reply.text, exitCode: reply.exitCode };
	const reason = reply.fallback?.reason ?? "";
	let pick: LaunchPick;
	try {
		pick = seams.pickLaunch();
	} catch (error) {
		await stay(seams, target, reply.lease);
		if (!(error instanceof BrowserMissingError)) throw error;
		env.err(noChromiumLine(reason));
		return blood;
	}
	const saved = target.name === target.key ? null : seams.readRecord(target.name);
	if (saved !== null && seams.isLive(saved)) {
		await stay(seams, target, reply.lease);
		return { text: `${reply.text}\n${savedLine(reason, target.name)}`, exitCode: 1 };
	}
	if (!(await commit(seams, target, reply.lease))) return { text: `${reply.text}\n${movedLine(reason)}`, exitCode: 1 };
	const held = seams.readRecord(target.key);
	if (held === null || (target.pid !== undefined && held.pid !== target.pid)) {
		await stay(seams, target, reply.lease);
		return { text: `${reply.text}\n${movedLine(reason)}`, exitCode: 1 };
	}
	if ((await seams.releaseKey({ key: target.key, scratch: true }, env)) !== null) {
		await stay(seams, target, reply.lease);
		return { text: reply.text, exitCode: 1 };
	}
	try {
		await seams.startDaemon(chromiumSpec(target, pick, reply.lease));
	} catch (error) {
		return { text: `${chromiumStartLine(reason)}\n${startDetail(target.key, error)}`, exitCode: 1 };
	}
	try {
		return await replay(seams, target, request, reply, env, reason);
	} finally {
		await stay(seams, target, reply.lease);
	}
}

async function replay(seams: LeaveSeams, target: LeaveTarget, request: RunRequest, reply: DaemonResult, env: ClientEnv, reason: string): Promise<DaemonResult> {
	const params = { ...request.params, ...(reply.lease === undefined ? {} : { lease: reply.lease }) };
	const argv = normalize(request.params.argv);
	const verb = commandName(argv) ?? "";
	const address = verb === "goto" ? undefined : reply.fallback?.address;
	let loaded: DaemonResult | undefined;
	if (address !== undefined) {
		loaded = await send(seams, target, { ...request, params: { ...params, argv: ["goto", address] } });
		if (loaded.exitCode !== 0) {
			env.err(switchNotice(reason, "goto", undefined));
			return { text: loaded.text, exitCode: loaded.exitCode };
		}
	}
	const ref = elementOf(verb, argv);
	if (ref !== undefined) return { text: [loaded?.text, staleRefLine(reason, verb, ref)].filter(Boolean).join("\n"), exitCode: 1 };
	const result = await send(seams, target, { ...request, params });
	env.err(switchNotice(reason, verb, address));
	return { text: result.text, exitCode: result.exitCode };
}
