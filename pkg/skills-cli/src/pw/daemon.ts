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
import { type BrowserHandle, chromiumExecutable, type LaunchSpec, StillOpenError } from "./core/browser";
import { createSharedLogins, sharedParent } from "./core/cookies";
import { ALIVE_MS, createAllowFlow, ENDED_ERROR, type Plan, withAllowances } from "./core/phi-allow";
import { type AskDeps, askExtension, defaultAskDeps } from "./core/phi-ask";
import { render } from "./core/response";
import { describeError, dispatch } from "./core/dispatch";
import { configPhiList, within } from "./core/phi-guard";
import { checkBeforeKill, checkFiles, closeSession, discardRecordings, liveState, openSession, ping, prepareVerb, registerSession } from "./core/session";
import {
	BROWSERS,
	type BrowserName,
	GUARD_VERSION,
	remove,
	socketPathFor,
	touch,
	write,
} from "./core/registry";
import { configFile } from "../utils/phi-config";
import { type Caller, type DaemonRequest, type DaemonResponse, serve } from "./core/socket";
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
import { exitAfterDrain } from "@dg/common/exit";

export type ServeDeps = { ask: AskDeps };

export async function serveSession(spec: LaunchSpec, deps: ServeDeps = { ask: defaultAskDeps }): Promise<void> {
	const list = configPhiList();
	const logins = createSharedLogins();
	let instance = 1;
	const flow = createAllowFlow({ list, logins, ask: (input) => askExtension(deps.ask, input), parentOf: sharedParent, browserSession: spec.name, instance: () => instance });
	const view = withAllowances(list, flow.allowed, flow.sisters);
	let session = await openSession(spec, view, spec.mode === "local" ? logins : undefined);
	logins.hold(session.handle.withheld ?? []);
	let relaunching = false;
	let broken = false;
	let lost = false;
	let closeStray = async (): Promise<void> => undefined;
	const watchList = setInterval(() => {
		void prepareVerb(session, view).catch(() => undefined);
		if (flow.settle()) void relaunch().catch(() => undefined);
		else if (!broken) void flushLogins().catch(() => undefined);
	}, 1_000);
	watchList.unref();

	let relaunches: Promise<unknown> = Promise.resolve();
	let cleanup: ReturnType<typeof closeSession> | undefined;
	const endLogins = async (): Promise<void> => {
		await within(logins.flush(session.ctx.context).catch(() => undefined), CLEAR_MS);
		await within(discardRecordings(session.ctx), CLEAR_MS);
	};
	const closeNow = async (): ReturnType<typeof closeSession> => {
		await relaunches;
		logins.endAll();
		if (!lost) await endLogins();
		const ended = lost ? { closed: await closeStray().then(() => true, () => false), left: checkFiles(session, view) } : await closeSession(session, view);
		if (ended.closed) remove(spec.key);
		return ended;
	};
	const close = (): ReturnType<typeof closeSession> => (cleanup ??= closeNow());
	const shutdown = async (code: number): Promise<never> => {
		const { closed } = await close();
		await setImmediate();
		return exitAfterDrain(closed ? code : code || 1);
	};

	const watchClosed = (handle: BrowserHandle): void => void handle.closed.then(() => (session.handle === handle && !relaunching ? shutdown(0) : undefined));

	const relaunchNow = async (): Promise<void> => {
		if (cleanup) return;
		if (broken) throw new Error(NOT_CLOSED_ERROR);
		relaunching = true;
		try {
			flow.relaunched();
			await endLogins();
			logins.retire();
			const carried = spec.storageState ? await liveState(session.ctx) : undefined;
			const { closed, left } = await closeSession(session, view);
			if (!closed) throw new Error(NOT_CLOSED_ERROR);
			logins.closed();
			lost = true;
			instance += 1;
			session = await openSession(spec, view, logins, carried);
			lost = false;
			if (left) session.events.announce(`- [${left}]`);
			watchClosed(session.handle);
		} catch (error) {
			broken = true;
			if (error instanceof StillOpenError) closeStray = error.close;
			void setImmediate().then(() => shutdown(1));
			throw error;
		} finally {
			relaunching = false;
		}
	};

	const relaunch = (): Promise<void> => {
		const result = relaunches.then(relaunchNow, relaunchNow);
		relaunches = result.catch(() => undefined);
		return result;
	};

	/** Removes each login that ended. A browser that keeps one opens again; one that is already closing takes its logins with it. */
	const flushLogins = async (): Promise<void> => {
		const { context } = session.ctx;
		await logins.flush(context).catch(() => (relaunching || session.ctx.context !== context ? undefined : relaunch()));
	};

	/** Runs each due relaunch and removes each login that ended, until none is left. It returns the count of ended accesses at that moment, and throws when the browser could not start again. */
	const ready = async (agentSession?: string): Promise<number> => {
		for (;;) {
			const running = flow.settle() ? relaunch() : relaunches;
			const seen = relaunches;
			await running;
			if (cleanup) throw new Error("This browser is closing.");
			if (broken) throw new Error(NOT_CLOSED_ERROR);
			await flushLogins();
			if (seen === relaunches && !flow.due() && !logins.ending()) return flow.ended(agentSession);
		}
	};

	let queue: Promise<unknown> = Promise.resolve();
	const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
		const result = queue.then(task, task);
		queue = result.catch(() => undefined);
		return result;
	};

	let aliveAt = 0;
	const sweep = async (force = false): Promise<void> => {
		if (!flow.active() || (!force && Date.now() - aliveAt < ALIVE_MS)) return;
		aliveAt = Date.now();
		if (await flow.sweep()) await relaunch();
		else await flushLogins();
	};
	let checking: Promise<void> | undefined;
	const watchAlive = setInterval(() => {
		checking ??= sweep(true)
			.catch(() => undefined)
			.finally(() => {
				checking = undefined;
			});
	}, ALIVE_MS);
	watchAlive.unref();

	type RunRequest = Extract<DaemonRequest, { params: unknown }>;
	const refused = (request: RunRequest, text: string): DaemonResponse => ({
		id: request.id,
		result: { text: render({ error: text }, { raw: request.params.raw, codegen: false }), exitCode: 1 },
	});

	const askable = (): boolean => spec.mode === "local" && !session.unguarded;

	const preflight = async (request: RunRequest, caller: Caller): Promise<{ response?: DaemonResponse; plan?: Plan }> => {
		let address: string | undefined;
		try {
			const argv = normalize(request.params.argv);
			const entry = COMMANDS.find((candidate) => candidate.spec.name === commandName(argv));
			if (!entry?.spec.opensAddress) return {};
			address = parse(argv, entry.spec).positionals[0];
		} catch {
			return {};
		}
		if (address === undefined || !askable() || view.failure() !== undefined) return {};
		const plan = await flow.plan(address, request.params.agentSession, true, caller.waiting);
		return plan.kind === "refused" ? { response: refused(request, plan.text) } : { plan };
	};

	const run = async (
		request: RunRequest,
		plan?: Plan,
		caller?: Caller,
	): Promise<DaemonResponse> => {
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
			await sweep();
			await ready();
			if (plan?.kind === "go") {
				const failed = await flow.apply(plan, { relaunch, context: () => session.ctx.context, gone: () => caller?.gone === true });
				if (failed !== undefined) {
					await ready();
					return refused(request, failed);
				}
				if (plan.allow.length + plan.yes.length > 0) await sweep(true);
			}
			const { agentSession } = request.params;
			const handler = (await entry.load()).default as DaemonHandler;
			const endedBefore = await ready(agentSession);
			const { ctx, state } = session;
			ctx.clientCwd = request.params.cwd;
			const gate = await prepareVerb(session, view);
			const result = await dispatch(handler, entry.spec, args, ctx, {
				raw: request.params.raw,
				codegen: args.codegen || spec.codegen,
				state,
				sessionDepth: spec.snapshotDepth,
				envDepth: request.params.snapshotDepth,
				afterVerb: async () => {
					await sweep(true).catch(() => undefined);
					return flow.ended(agentSession) !== endedBefore;
				},
				stillAllowed: () => (flow.due(), flow.ended(agentSession) === endedBefore),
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

	const onRequest = async (request: DaemonRequest, caller: Caller): Promise<DaemonResponse> => {
		if (request.method === "stop") {
			const { left } = await close();
			void shutdown(0);
			return { id: request.id, result: { text: left, exitCode: 0 } };
		}
		if (request.method === "check") return { id: request.id, result: { text: await checkBeforeKill(session, view), exitCode: 0 } };
		if (request.method === "ping") {
			const result = await enqueue(async () => {
				await sweep(true);
				const endedBefore = await ready();
				const reply = await ping(session, view);
				await sweep(true).catch(() => undefined);
				return flow.ended() === endedBefore ? reply : { text: render({ error: ENDED_ERROR }, { raw: false, codegen: false }), exitCode: 1 };
			});
			return { id: request.id, result };
		}
		if (request.method === "run") {
			const asked = await preflight(request, caller);
			if (asked.response) return asked.response;
			return enqueue(() => run(request, asked.plan, caller));
		}
		return enqueue(() => run(request));
	};

	await registerSession(session, view, async () => {
		await serve(spec.socketPath, onRequest);
		write({ ...spec, pid: process.pid, guard: GUARD_VERSION, config: configFile(), startedAt: new Date().toISOString() });
	});
	watchClosed(session.handle);
	for (const signal of ["SIGTERM", "SIGINT"] as const)
		process.on(signal, () => void shutdown(0));
	process.stdout.write(`READY ${spec.socketPath}\n`);
}

type Wire = Record<string, unknown>;

const SCRATCH_KEY_SUFFIX = /^@[0-9a-f]{8}$/;
const INVALID_SPEC_EXIT = 2;
const CLEAR_MS = 3_000;
const NOT_CLOSED_ERROR = "This browser could not close or start again, so pw runs nothing in it. Next: run pw close, then pw open.";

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

function chromiumTarget(
	browser: BrowserName,
): Pick<LaunchSpec, "executablePath"> {
	if (browser !== "chromium") return {};
	const executablePath = chromiumExecutable();
	return executablePath ? { executablePath } : {};
}

type Target = Pick<
	LaunchSpec,
	"mode" | "browser" | "profileDir" | "executablePath" | "cdpUrl" | "winPid"
>;

function localTarget(wire: Wire, scratch: boolean): Target {
	const browser = BROWSERS.find((known) => known === wire["browser"]);
	if (!browser) invalid("browser", `must be one of ${BROWSERS.join(", ")}`);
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
