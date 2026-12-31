import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { CODE_COMMAND } from "./code/index";
import { COMMANDS } from "./commands/index";
import {
	commandName,
	normalize,
	parse,
	SESSION_NAME,
	UsageError,
} from "./core/args";
import { BLOOD_START_ERROR, bloodSites, resolveBlood } from "./core/blood";
import { chromiumSpec, LIST_CHANGED_LINE, type RunRequest, staleRef, staleRefLine, switchToChromium, type VerbResult } from "./core/blood-fallback";
import { type BrowserHandle, chromiumExecutable, type LaunchPick, type LaunchSpec, pickLaunch } from "./core/browser";
import { notOpenMessage } from "./core/client";
import { describeError, dispatch, savedNote } from "./core/dispatch";
import { recordSaved } from "./core/files";
import { configPhiList } from "./core/phi-guard";
import { checkBeforeKill, closeSession, listDuringSwitch, openSession, ping, prepareVerb, registerSession, type Session, takeOver } from "./core/session";
import {
	BROWSERS,
	type BrowserName,
	GUARD_VERSION,
	remove,
	socketPathFor,
	touch,
	write,
} from "./core/registry";
import { configFile, readPhiSites } from "../utils/phi-config";
import { type DaemonRequest, type DaemonResponse, serve } from "./core/socket";
import type { DaemonHandler } from "./core/spec";
import {
	isProtectedProfile,
	isProtectedSession,
	protectedCdpOwner,
} from "./core/protected-session";
import { STATE_NAME, statesDir } from "./core/states";
import { parseCdpUrl } from "./core/url";
import {
	assertSafeProfileDir,
	isWindowsPath,
	WINDOWS_BROWSERS,
} from "./core/windows";
import { isSiteKey, PHI_SITES_MAX } from "@dg/common";
import { withTimeout } from "@dg/common/async";
import { exitAfterDrain } from "@dg/common/exit";

const SWAP_CLOSE_MS = 10_000;
const SWAP_OPEN_MS = 20_000;
const LEFT_CLOSE_MS = 3_000;
const CLOSE_WAIT_MS = 5_000;
const LAST_REPLIES_MS = 1_000;

export type ServeDeps = { openSession: typeof openSession; pickLaunch(): LaunchPick; swapOpenMs?: number; closeWaitMs?: number };

function late(message: string): never {
	throw new Error(message);
}

export async function serveSession(spec: LaunchSpec, deps: ServeDeps = { openSession, pickLaunch: () => pickLaunch() }): Promise<void> {
	const list = configPhiList();
	let changesBefore = list.changes();
	let session = await deps.openSession(spec, list);
	let known = session;
	let leftFor: string | undefined;
	let leaving: BrowserHandle | undefined;
	let swapping: Promise<boolean> | undefined;
	let opening: Promise<Session> | undefined;
	const openMs = deps.swapOpenMs ?? SWAP_OPEN_MS;
	let closing = false;
	let lost = false;
	const startedAt = new Date().toISOString();
	const publish = (current: LaunchSpec): void => write({ ...current, pid: process.pid, guard: GUARD_VERSION, config: configFile(), startedAt });
	const watchList = setInterval(() => void prepareVerb(session, list).catch(() => undefined), 1_000);
	watchList.unref();

	/** True when the list is not empty or cannot be read, or when any read since the verb started found a change. */
	const listChanged = (): boolean => list.refresh().length > 0 || list.failure() !== undefined || list.changes() !== changesBefore;

	const closeLeft = async (): Promise<void> => {
		const closes = Promise.allSettled([session.handle.close(), opening?.then((opened) => opened.handle.close(), () => undefined)]);
		const results = await withTimeout(closes, LEFT_CLOSE_MS, () => late(`no close in ${LEFT_CLOSE_MS / 1000} s`));
		for (const result of results) if (result.status === "rejected") throw result.reason;
	};

	let askClose: () => void = () => undefined;
	const closeAsked = new Promise<void>((resolve) => (askClose = resolve));
	/** Ends the wait for a slow Chromium start some time after a close, so the close ends inside the time that its caller waits. */
	const closeWait = closeAsked.then(() => Bun.sleep(deps.closeWaitMs ?? CLOSE_WAIT_MS)).then(() => late("the session closed"));
	closeWait.catch(() => undefined);

	let cleanup: ReturnType<typeof closeSession> | undefined;
	const close = (): ReturnType<typeof closeSession> => {
		closing = true;
		askClose();
		return (cleanup ??= (async () => {
			await swapping?.catch(() => undefined);
			const ended = await closeSession(session, list, lost ? closeLeft : undefined);
			if (ended.closed) remove(spec.key);
			return ended;
		})());
	};
	const shutdown = async (code: number): Promise<never> => {
		const { closed } = await close();
		await Promise.race([queue, Bun.sleep(LAST_REPLIES_MS)]);
		await setImmediate();
		return exitAfterDrain(closed ? code : code || 1);
	};

	const watchClosed = (handle: BrowserHandle): void => void handle.closed.then(() => (lost || handle === leaving ? undefined : shutdown(0)));

	const swapNow = async (pick: LaunchPick, reason: string): Promise<boolean> => {
		if (closing) return false;
		leaving = session.handle;
		try {
			await withTimeout(leaving.close(), SWAP_CLOSE_MS, () => late(`Blood Browser did not close in ${SWAP_CLOSE_MS / 1000} s`));
			if (closing || listChanged()) return false;
			if (session.events.rateLimited()) late("a page answered 429 while Blood Browser closed. Next: give the site time, then start fresh with pw open.");
			const next = chromiumSpec(spec, pick);
			opening = deps.openSession(next, listDuringSwitch(list, session));
			const started = withTimeout(opening, openMs, () => late(`Chromium did not start in ${openMs / 1000} s`));
			session = takeOver(await Promise.race([started, closeWait]), session, list);
			opening = undefined;
			if (closing) return false;
			leftFor = reason;
			publish(next);
			watchClosed(session.handle);
			return true;
		} catch (error) {
			lost = true;
			if (closing) return false;
			throw new Error(describeError(error));
		}
	};

	let queue: Promise<unknown> = Promise.resolve();
	const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
		const result = queue.then(task, task);
		queue = result.catch(() => undefined);
		return result;
	};

	const run = async (
		request: RunRequest,
		from: Session,
		secondRun?: boolean,
	): Promise<{ id: string; result: VerbResult } | { id: string; error: string }> => {
		if (closing || lost) return { id: request.id, error: notOpenMessage(spec.name) };
		touch(spec.key);
		const argv = normalize(request.params.argv);
		const entry =
			request.method === "code"
				? CODE_COMMAND
				: COMMANDS.find(
						(candidate) => candidate.spec.name === commandName(argv),
					);
		if (entry?.spec.side !== "daemon") {
			return {
				id: request.id,
				error: `Not a browser command: ${commandName(argv) ?? ""}`,
			};
		}
		try {
			const args = parse(argv, entry.spec);
			if (leftFor !== undefined && from !== session) {
				const ref = staleRef(entry.spec, args);
				if (ref !== undefined) return { id: request.id, result: { text: staleRefLine(leftFor, entry.spec.name, ref), exitCode: 1, staleRef: true } };
			}
			const { ctx, state } = session;
			ctx.clientCwd = request.params.cwd;
			const handler = (await entry.load()).default as DaemonHandler;
			const gate = await prepareVerb(session, list);
			if (secondRun !== undefined && listChanged()) return { id: request.id, error: notOpenMessage(spec.name) };
			const result = await dispatch(handler, entry.spec, args, ctx, {
				raw: request.params.raw,
				codegen: secondRun !== false && (args.codegen || spec.codegen),
				state,
				sessionDepth: spec.snapshotDepth,
				envDepth: request.params.snapshotDepth,
				secondRun: secondRun === true,
				...gate,
			});
			return { id: request.id, result };
		} catch (error) {
			const exitCode = error instanceof UsageError ? 2 : 1;
			return {
				id: request.id,
				result: { text: describeError(error), exitCode },
			};
		}
	};

	const runOrSwitch = async (request: RunRequest, from: Session): Promise<DaemonResponse> => {
		list.refresh();
		changesBefore = list.changes();
		const recorder = recordSaved();
		try {
			const response = await run(request, from);
			if ("error" in response) return response;
			const { text, exitCode, fallback } = response.result;
			if (fallback === undefined) return { id: request.id, result: { text, exitCode } };
			const result = await switchToChromium(spec.name, request, { text, exitCode }, fallback, {
				pickLaunch: deps.pickLaunch,
				swap: (pick) => (swapping = swapNow(pick, fallback.reason)),
				run: async (again, secondRun) => {
					const ran = await run(again, from, secondRun);
					return "result" in ran ? ran.result : { text: ran.error, exitCode: 1, ended: true };
				},
			});
			known = session;
			if (!lost && !listChanged()) return closing ? { id: request.id, error: notOpenMessage(spec.name) } : { id: request.id, result };
			lost = true;
			const { left } = await close();
			void shutdown(1);
			if (!listChanged()) return { id: request.id, result };
			return { id: request.id, result: { text: [LIST_CHANGED_LINE, savedNote(recorder.files()), left].filter(Boolean).join(" "), exitCode: 1 } };
		} finally {
			recorder.stop();
		}
	};

	const onRequest = async (request: DaemonRequest): Promise<DaemonResponse> => {
		if (request.method === "stop") {
			const { left } = await close();
			void shutdown(0);
			return { id: request.id, result: { text: left, exitCode: 0 } };
		}
		if (request.method === "check") return { id: request.id, result: { text: await checkBeforeKill(session, list), exitCode: 0 } };
		if (request.method === "ping") {
			return enqueue(async () => (closing || lost ? { id: request.id, error: notOpenMessage(spec.name) } : { id: request.id, result: await ping(session, list) }));
		}
		const from = known;
		return enqueue(() => runOrSwitch(request, from));
	};

	await registerSession(session, list, async () => {
		await serve(spec.socketPath, onRequest);
		publish(spec);
	});
	watchClosed(session.handle);
	for (const signal of ["SIGTERM", "SIGINT"] as const)
		process.on(signal, () => void shutdown(0));
	process.stdout.write(`READY ${spec.socketPath}\n`);
}

type Wire = Record<string, unknown>;

const SCRATCH_KEY_SUFFIX = /^@[0-9a-f]{8}$/;
const INVALID_SPEC_EXIT = 2;

function invalid(field: string, rule: string): never {
	throw new Error(`Invalid launch spec: ${field} ${rule}`);
}

function bool(wire: Wire, field: string): boolean {
	const value = wire[field];
	if (typeof value !== "boolean") invalid(field, "must be true or false");
	return value;
}

function absolutePath(wire: Wire, field: string): string {
	const value = wire[field];
	if (
		typeof value !== "string" ||
		value.includes("\0") ||
		path.resolve(value) !== value
	) {
		invalid(field, "must be an absolute, normalized path");
	}
	return value;
}

function sessionName(wire: Wire): string {
	const name = wire["name"];
	if (
		typeof name !== "string" ||
		!SESSION_NAME.test(name) ||
		name.includes("..")
	) {
		throw new Error(`Invalid session name '${String(name)}'`);
	}
	return name;
}

function sessionKeyOf(wire: Wire, name: string, scratch: boolean): string {
	const key = wire["key"];
	const suffix =
		typeof key === "string" && key.startsWith(name)
			? key.slice(name.length)
			: null;
	const matches =
		suffix !== null &&
		(scratch ? SCRATCH_KEY_SUFFIX.test(suffix) : suffix === "");
	if (!matches || typeof key !== "string")
		throw new Error(`Invalid session key '${String(key)}'`);
	return key;
}

function snapshotDepth(wire: Wire): Pick<LaunchSpec, "snapshotDepth"> {
	const depth = wire["snapshotDepth"];
	if (depth === undefined) return {};
	if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 0) {
		invalid("snapshotDepth", "must be a non-negative integer");
	}
	return { snapshotDepth: depth };
}

function launchSites(wire: Wire): Pick<LaunchSpec, "launchSites"> {
	const sites = wire["launchSites"];
	if (sites === undefined) return {};
	const valid =
		Array.isArray(sites) &&
		sites.length <= PHI_SITES_MAX &&
		sites.every((site) => typeof site === "string" && isSiteKey(site));
	if (!valid) invalid("launchSites", "must be a list of site keys");
	return { launchSites: sites };
}

function storageState(wire: Wire): Pick<LaunchSpec, "storageState"> {
	const file = wire["storageState"];
	if (file === undefined) return {};
	const dir = statesDir();
	const saved =
		typeof file === "string" &&
		file.endsWith(".json") &&
		file === path.join(dir, path.basename(file)) &&
		STATE_NAME.test(path.basename(file, ".json"));
	if (!saved) invalid("storageState", `must be a saved state under ${dir}`);
	return { storageState: file };
}

function bloodTarget(): Pick<LaunchSpec, "executablePath"> {
	if (bloodSites(() => readPhiSites()).length > 0) throw new Error(BLOOD_START_ERROR);
	return { executablePath: resolveBlood().path };
}

function chromiumTarget(
	browser: BrowserName,
): Pick<LaunchSpec, "executablePath"> {
	if (browser === "blood") return bloodTarget();
	if (browser !== "chromium") return {};
	const executablePath = chromiumExecutable();
	return executablePath ? { executablePath } : {};
}

type Target = Pick<
	LaunchSpec,
	"mode" | "browser" | "profileDir" | "executablePath" | "cdpUrl" | "winPid"
>;

function bloodRules(wire: Wire, scratch: boolean): void {
	if (!scratch) invalid("scratch", "must be true for browser blood");
	if (wire["storageState"] !== undefined)
		invalid("storageState", "is not allowed for browser blood");
	if (wire["headless"] !== true) invalid("headless", "must be true for browser blood");
}

function fallback(wire: Wire, browser: BrowserName): Pick<LaunchSpec, "fallback"> {
	const value = wire["fallback"];
	if (value === undefined) return {};
	if (browser !== "blood") invalid("fallback", "is only for browser blood");
	if (value !== true) invalid("fallback", "must be true");
	return { fallback: true };
}

function localTarget(wire: Wire, scratch: boolean): Target {
	const browser = BROWSERS.find((known) => known === wire["browser"]);
	if (!browser) invalid("browser", `must be one of ${BROWSERS.join(", ")}`);
	if (browser === "blood") bloodRules(wire, scratch);
	if (scratch && wire["profileDir"] !== null)
		invalid("profileDir", "must be null for a scratch session");
	const profileDir = scratch ? null : absolutePath(wire, "profileDir");
	return {
		mode: "local",
		browser,
		profileDir,
		...chromiumTarget(browser),
	};
}

function cdpTarget(wire: Wire, scratch: boolean): Target {
	if (scratch) invalid("scratch", "must be false for a CDP session");
	const browser = WINDOWS_BROWSERS.find((known) => known === wire["browser"]);
	if (!browser)
		invalid(
			"browser",
			`must be one of ${WINDOWS_BROWSERS.join(", ")} for a CDP session`,
		);
	const cdpUrl = wire["cdpUrl"];
	if (typeof cdpUrl !== "string")
		invalid("cdpUrl", "is required for a CDP session");
	parseCdpUrl(cdpUrl);
	const winPid = wire["winPid"];
	const profileDir = wire["profileDir"];
	if (winPid === undefined) {
		if (profileDir !== null)
			invalid("profileDir", "must be null for an attached CDP session");
		return { mode: "cdp", browser, profileDir: null, cdpUrl };
	}
	if (
		typeof winPid !== "number" ||
		!Number.isSafeInteger(winPid) ||
		winPid < 1
	) {
		invalid("winPid", "must be a positive integer");
	}
	if (typeof profileDir !== "string" || !isWindowsPath(profileDir)) {
		invalid(
			"profileDir",
			"must be a Windows path for a Windows browser session",
		);
	}
	assertSafeProfileDir(profileDir);
	return { mode: "cdp", browser, profileDir, cdpUrl, winPid };
}

export function validateSpec(input: unknown): LaunchSpec {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		throw new Error("Invalid launch spec: must be a JSON object");
	}
	const wire: Wire = Object.fromEntries(Object.entries(input));
	const name = sessionName(wire);
	const scratch = bool(wire, "scratch");
	const key = sessionKeyOf(wire, name, scratch);
	const mode = wire["mode"];
	if (mode !== "local" && mode !== "cdp")
		invalid("mode", "must be local or cdp");
	const target =
		mode === "local" ? localTarget(wire, scratch) : cdpTarget(wire, scratch);
	if (!isProtectedSession(name)) {
		if (target.profileDir && isProtectedProfile(target.profileDir))
			invalid("profileDir", "is the protected inbox-proton profile");
		if (target.cdpUrl && protectedCdpOwner(target.cdpUrl))
			invalid("cdpUrl", "belongs to the protected inbox-proton browser");
	}
	return {
		name,
		key,
		socketPath: socketPathFor(key),
		cwd: absolutePath(wire, "cwd"),
		outputDir: absolutePath(wire, "outputDir"),
		headless: bool(wire, "headless"),
		scratch,
		codegen: bool(wire, "codegen"),
		...snapshotDepth(wire),
		...storageState(wire),
		...launchSites(wire),
		...fallback(wire, target.browser),
		...target,
	};
}

function readSpec(specJson: string | undefined): unknown {
	if (specJson === undefined) throw new Error("missing launch spec");
	try {
		return JSON.parse(specJson);
	} catch {
		throw new Error("launch spec is not valid JSON");
	}
}

export function runDaemon(specJson: string | undefined): Promise<void> {
	process.on("unhandledRejection", (reason) =>
		console.error(`unhandledRejection: ${describeError(reason)}`),
	);
	process.on("uncaughtException", (error) =>
		console.error(`uncaughtException: ${describeError(error)}`),
	);

	let trusted: LaunchSpec;
	try {
		trusted = validateSpec(readSpec(specJson));
	} catch (error) {
		process.stdout.write(`ERROR ${describeError(error)}\n`);
		return exitAfterDrain(INVALID_SPEC_EXIT);
	}
	return serveSession(trusted).catch((error) => {
		const message = describeError(error);
		console.error(message);
		process.stdout.write(`ERROR ${message.split("\n")[0]}\n`);
		return exitAfterDrain(1);
	});
}
