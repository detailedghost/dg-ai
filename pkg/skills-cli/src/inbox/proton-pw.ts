import {
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { InboxBrowserRequest, InboxBrowserResponse } from "@dg/common";
import { isAlive, isWSL, resolveDgPaths } from "@dg/common/node";
import {
	createPwBrowserRequest,
	HEADER_WAIT_ATTEMPTS,
	HEADER_WAIT_MS,
	isProtonMailOrigin,
	PROTON_MAIL_URL,
	PROTON_SESSION_NAME,
	PROTON_SIGN_IN_COMMAND,
	type ProtonPwSession,
	type ProtonPwSessionSpec,
	ProtonSignedOutError,
	protonProfilePaths,
} from "@dg/inbox";
import { exitAfterDrain } from "@dg/common/exit";
import {
	protonRequestLog,
	type PwRunner,
	pwCommandError,
} from "./proton-request-log";

export { PROTON_SIGN_IN_COMMAND, ProtonSignedOutError, protonProfilePaths };

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const OPEN_REFUSED = /is open from|Could not close the browser for session/;
const SIGN_IN_POLL_MS = 2_000;
/** pw's error when the user closed every tab and the browser still runs (`NO_OPEN_TABS_ERROR`). */
export const PW_NO_OPEN_TABS = /No open tabs/;
/** pw's error when the browser itself is gone, for example after its last window closed (`notOpenMessage`). */
export const PW_BROWSER_GONE = /is not open\. Run: pw open/;
const REOPEN_LIMIT = 3;
const CONTEXT_DESTROYED =
	/Execution context was destroyed|most likely because of a navigation/;
const EVAL_ATTEMPTS = 5;
const EVAL_RETRY_MS = 300;

export type { PwRunner };

export type SignInDeps = {
	openSession(spec: ProtonPwSessionSpec): Promise<ProtonPwSession>;
	sleep(ms: number): Promise<void>;
	log(line: string): void;
	timeoutMs?: number;
	/** Runs onCancel on SIGINT or SIGTERM and returns the unregister function. */
	trapSignals?(onCancel: () => Promise<void>): () => void;
};

export const protonDataDir = (): string => resolveDgPaths().stateDir;

export const isProtonSignedIn = (dataDir: string): boolean =>
	readSignedInMarker(dataDir) !== undefined;

export function assertProtonSignedIn(dataDir: string): void {
	if (!isProtonSignedIn(dataDir)) throw new ProtonSignedOutError();
}

export type ProtonProfileLocation = "windows" | "local";

export type ProtonSignInMarker = {
	signedInAt?: string;
	profile?: ProtonProfileLocation;
};

export const protonProfileLocation = (): ProtonProfileLocation =>
	isWSL() ? "windows" : "local";

export function writeSignedInMarker(
	dataDir: string,
	profile: ProtonProfileLocation = protonProfileLocation(),
): void {
	const { markerPath } = protonProfilePaths(dataDir);
	mkdirSync(dirname(markerPath), { recursive: true, mode: 0o700 });
	const temporary = `${markerPath}.${process.pid}.tmp`;
	const marker: ProtonSignInMarker = {
		signedInAt: new Date().toISOString(),
		profile,
	};
	writeFileSync(temporary, JSON.stringify(marker), { mode: 0o600 });
	renameSync(temporary, markerPath);
}

export function readSignedInMarker(
	dataDir: string,
): ProtonSignInMarker | undefined {
	const { markerPath } = protonProfilePaths(dataDir);
	if (!existsSync(markerPath)) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(markerPath, "utf8"));
	} catch {
		return undefined;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
		return undefined;
	const { signedInAt, profile } = parsed as Record<string, unknown>;
	return {
		...(typeof signedInAt === "string" ? { signedInAt } : {}),
		...(profile === "windows" || profile === "local" ? { profile } : {}),
	};
}

export function clearSignedInMarker(dataDir: string): void {
	rmSync(protonProfilePaths(dataDir).markerPath, { force: true });
}

export const protonLockPath = (dataDir: string): string =>
	join(dataDir, "inbox", "proton-session.lock");

function readOwner(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function liveOwner(raw: string | undefined): number | undefined {
	const pid = Number.parseInt(raw ?? "", 10);
	return Number.isInteger(pid) && pid > 0 && isAlive(pid) ? pid : undefined;
}

function publishOwner(path: string, owner: string): boolean {
	const temporary = `${path}.${owner}.tmp`;
	writeFileSync(temporary, owner, { mode: 0o600 });
	try {
		linkSync(temporary, path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return false;
	} finally {
		rmSync(temporary, { force: true });
	}
}

function releaseOwner(path: string, owner: string): void {
	if (readOwner(path) === owner) rmSync(path, { force: true });
}

const busyError = (pid: number) =>
	new Error(
		`Another inbox command (pid ${pid}) is using the Proton pw session. Wait for it to finish, then retry.`,
	);

/** Takes the cross-process Proton session lock and returns its release function. */
export function acquireProtonLock(dataDir: string): () => void {
	const lockPath = protonLockPath(dataDir);
	const reclaimPath = `${lockPath}.reclaim`;
	mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
	const owner = String(process.pid);
	for (let attempt = 0; attempt < 3; attempt++) {
		if (publishOwner(lockPath, owner))
			return () => releaseOwner(lockPath, owner);
		const stale = readOwner(lockPath);
		const holder = liveOwner(stale);
		if (holder !== undefined) throw busyError(holder);
		if (stale === undefined) continue;
		if (!publishOwner(reclaimPath, owner)) {
			const reclaimer = liveOwner(readOwner(reclaimPath));
			if (reclaimer !== undefined) throw busyError(reclaimer);
			rmSync(reclaimPath, { force: true });
			continue;
		}
		try {
			if (readOwner(lockPath) === stale) rmSync(lockPath, { force: true });
		} finally {
			releaseOwner(reclaimPath, owner);
		}
	}
	throw new Error("Could not take the Proton pw session lock. Retry.");
}

async function runPw(argv: string[]) {
	const { main } = await import("../pw/cli");
	let out = "";
	let err = "";
	const code = await main(argv, {
		cwd: process.cwd(),
		out: (text) => void (out += `${text}\n`),
		err: (text) => void (err += `${text}\n`),
	});
	return { code, out: out.trim(), err: err.trim() };
}

const firstReason = (err: string): string =>
	err.split("\n").find((line) => line.trim() !== "" && line.trim() !== "### Error") ?? "unknown error";

export async function openProtonSession(
	spec: ProtonPwSessionSpec,
	run: PwRunner = runPw,
): Promise<ProtonPwSession> {
	const session = `-s=${spec.name}`;
	const placement =
		protonProfileLocation() === "windows"
			? ["--windows"]
			: ["--profile", spec.profileDir];
	const opened = await run([
		session,
		"open",
		...placement,
		...(spec.headless ? ["--headless"] : []),
		spec.url ?? PROTON_MAIL_URL,
	]);
	if (opened.code !== 0) {
		if (!OPEN_REFUSED.test(opened.err)) await run([session, "close"]);
		throw new Error(
			`Could not open the Proton pw profile: ${firstReason(opened.err)}`,
		);
	}
	const evaluate = async (source: string): Promise<unknown> => {
		let last = { code: 1, out: "", err: "unknown error" };
		for (let attempt = 1; attempt <= EVAL_ATTEMPTS; attempt++) {
			if (attempt > 1)
				await new Promise((resolve) => setTimeout(resolve, EVAL_RETRY_MS));
			const result = await run([session, "--raw", "eval", source]);
			last = result;
			if (result.code === 0) return JSON.parse(result.out);
			if (!CONTEXT_DESTROYED.test(result.err)) break;
		}
		throw pwCommandError("Proton page evaluation failed.", last);
	};
	const log = protonRequestLog(session, run);
	const url = spec.url ?? PROTON_MAIL_URL;
	return {
		page: {
			url: async () => String(await evaluate("location.href")),
			clearObservedHeaders: log.reset,
			observedHeaders: log.sessionHeaders,
			evaluate: (script, call) =>
				evaluate(`async () => (${script})(${JSON.stringify(call)})`),
			reopen: async () => {
				const reopened = await run([session, "goto", url]);
				if (reopened.code !== 0)
					throw pwCommandError("Could not reopen the Proton tab.", reopened);
			},
		},
		close: async () => {
			const closed = await run([session, "close"]);
			if (closed.code !== 0)
				throw pwCommandError("Could not close the Proton pw session.", closed);
		},
	};
}

export function protonPwRuntime(
	dataDir: string,
	openSession: (
		spec: ProtonPwSessionSpec,
	) => Promise<ProtonPwSession> = openProtonSession,
): {
	pwBrowserRequest(request: InboxBrowserRequest): Promise<InboxBrowserResponse>;
	close(): Promise<void>;
} {
	let release: (() => void) | undefined;
	const transport = createPwBrowserRequest({
		dataDir,
		openSession: (spec) => {
			release ??= acquireProtonLock(dataDir);
			return openSession(spec);
		},
	});
	let closing: Promise<void> | undefined;
	return {
		close() {
			closing ??= transport.close().finally(() => {
				release?.();
				release = undefined;
				closing = undefined;
			});
			return closing;
		},
		async pwBrowserRequest(request) {
			assertProtonSignedIn(dataDir);
			try {
				return await transport.browserRequest(request);
			} catch (error) {
				if (error instanceof ProtonSignedOutError) clearSignedInMarker(dataDir);
				throw error;
			}
		},
	};
}

const realSignInDeps: SignInDeps = {
	openSession: (spec) => openProtonSession(spec),
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	log: (line) => console.error(line),
	trapSignals: (onCancel) => {
		const onSignal = (signal: NodeJS.Signals) =>
			void onCancel().finally(() =>
				exitAfterDrain(signal === "SIGINT" ? 130 : 143),
			);
		process.once("SIGINT", onSignal);
		process.once("SIGTERM", onSignal);
		return () => {
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
		};
	},
};

/** True once the page is on a Proton mail origin and an API request was accepted. */
async function sessionReady(page: ProtonPwSession["page"]): Promise<boolean> {
	const url = await page.url();
	return (
		isProtonMailOrigin(new URL(url).origin) &&
		Boolean((await page.observedHeaders())?.uid)
	);
}

const errorText = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

type Watch = "signed-in" | "browser-gone";

/**
 * Checks the saved session headless first and opens a window only when it is
 * signed out. A closed tab is opened again in the same window, and a window
 * the user closed is followed by a headless check, so a finished sign-in is
 * never lost on hand-back.
 */
export async function runProtonSignIn(
	dataDir: string,
	deps: SignInDeps = realSignInDeps,
): Promise<void> {
	const { profileDir } = protonProfilePaths(dataDir);
	const release = acquireProtonLock(dataDir);
	let canceled = false;
	let active: Promise<ProtonPwSession> | undefined;
	let cancelling: Promise<void> | undefined;
	const untrap = deps.trapSignals?.(() => {
		canceled = true;
		cancelling ??= Promise.resolve(active)
			.then((session) => session?.close())
			.catch(() => undefined)
			.finally(release);
		return cancelling;
	});
	const assertLive = () => {
		if (canceled) throw new Error("Proton sign-in was canceled.");
	};
	/** Opens the profile, runs body and closes it. A failed close never hides the body's error. */
	const phase = async <T>(
		headless: boolean,
		body: (session: ProtonPwSession) => Promise<T>,
		closeMayFail: (result: T) => boolean = () => false,
	): Promise<T> => {
		assertLive();
		active = deps.openSession({
			name: PROTON_SESSION_NAME,
			profileDir,
			headless,
		});
		const session = await active;
		let result: { value: T } | undefined;
		try {
			result = { value: await body(session) };
			assertLive();
			return result.value;
		} finally {
			try {
				if (cancelling) await cancelling;
				else await session.close();
			} catch (closeError) {
				if (result && !closeMayFail(result.value)) throw closeError;
			}
		}
	};
	/** The same 40 × 500 ms budget as the headless session wait in pw-client. */
	const savedSession = async (session: ProtonPwSession) => {
		for (let attempt = 1; ; attempt++) {
			assertLive();
			if (await sessionReady(session.page)) return true;
			if (attempt >= HEADER_WAIT_ATTEMPTS) return false;
			await deps.sleep(HEADER_WAIT_MS);
		}
	};
	const watchSignIn = async (session: ProtonPwSession): Promise<Watch> => {
		const deadline = Date.now() + (deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
		let reopened = 0;
		for (;;) {
			assertLive();
			try {
				if (await sessionReady(session.page)) return "signed-in";
			} catch (error) {
				const text = errorText(error);
				if (PW_BROWSER_GONE.test(text)) return "browser-gone";
				if (
					!PW_NO_OPEN_TABS.test(text) ||
					!session.page.reopen ||
					reopened >= REOPEN_LIMIT
				)
					throw error;
				reopened += 1;
				deps.log(
					"The Proton tab was closed. Opening Proton Mail again in the same window. Leave it open until this command finishes.",
				);
				try {
					await session.page.reopen();
				} catch (reopenError) {
					// The last tab closing can take the browser down with it.
					if (PW_BROWSER_GONE.test(errorText(reopenError))) return "browser-gone";
					throw reopenError;
				}
				continue;
			}
			if (Date.now() >= deadline)
				throw new Error(
					`Proton sign-in timed out. Run ${PROTON_SIGN_IN_COMMAND} again.`,
				);
			await deps.sleep(SIGN_IN_POLL_MS);
		}
	};
	let alreadySignedIn = false;
	try {
		deps.log("Checking the saved Proton Mail session.");
		alreadySignedIn = await phase(true, savedSession);
		if (!alreadySignedIn) {
			deps.log(
				"Sign in to Proton Mail in the browser window. This command waits.",
			);
			const outcome = await phase(
				false,
				watchSignIn,
				(watched) => watched === "browser-gone",
			);
			if (outcome === "browser-gone") {
				deps.log(
					"The sign-in window closed. Checking whether Proton Mail saved the session.",
				);
				if (!(await phase(true, savedSession)))
					throw new Error(
						`The sign-in window closed before Proton Mail finished signing in. Run ${PROTON_SIGN_IN_COMMAND} again and leave the window open until this command says the profile is saved.`,
					);
			}
		}
	} finally {
		untrap?.();
		try {
			if (cancelling) await cancelling;
		} finally {
			release();
		}
	}
	writeSignedInMarker(dataDir);
	deps.log(
		alreadySignedIn
			? "Proton Mail is still signed in. The profile is saved."
			: "Proton Mail is signed in. The profile is saved.",
	);
}
