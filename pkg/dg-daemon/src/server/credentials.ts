import {
	APPROVAL_KEY_CREDENTIAL,
	CLI_GRANT_PREFIX_HEADER,
	CLI_GRANT_TOKEN_HEADER,
	CLI_SESSION_ID_HEADER,
	CREDENTIAL_SEALED_PREFIX,
	type CredentialIntake,
	type CredentialsCliRequest,
	credentialNameInPrefix,
	isInjectionEnvName,
	SECRET_CODE_KEY,
	SECRET_PAGE_PATH,
	validateCredentialGrantPrefix,
	wait,
} from "@dg/common";
import { createScrubber } from "@dg/common/node";
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	removeCredentialGrantToken,
	writeCredentialGrantToken,
} from "@dg/common/node";
import type { ServerWebSocket } from "bun";
import type { CredentialStore } from "../store/credentials-store";
import { isExtensionPeer, type SocketState, sendViaQueue } from "./connection";
import { createApprovalSigner } from "./approval-signer";
import { checkExecAllowlist } from "./exec-allowlist";
import type { FrameHandlerDeps } from "./frame-handlers";
import { SECRET_INTENT_TTL_MS } from "./page-codes";

type Socket = ServerWebSocket<SocketState>;
export type Result =
	| { ok: true; value: unknown }
	| { ok: false; error: string };
type Access = { scope: "session" } | { scope: "prefix"; prefix: string };

export const EXTENSION_CREDENTIAL_PREFIX = "extension";
export const NOT_ALLOWED = "Credential request not allowed for this caller.";
const SEALED_GET = `Credentials under ${CREDENTIAL_SEALED_PREFIX}/ are never returned; use dg credentials exec to run a command with them.`;
export const APPROVAL_KEY_REFUSED =
	"The plugin approval key never leaves the daemon; ask the daemon to sign or verify instead.";
const isApprovalKey = (name: string | undefined) => name?.toLowerCase() === APPROVAL_KEY_CREDENTIAL;
const sealed = (name: string | undefined) => name !== undefined && credentialNameInPrefix(name, CREDENTIAL_SEALED_PREFIX);
const TRANSPORT_ERROR_SESSION_ID = "transport-error";

function socketSessionId(socket: Socket): string | undefined {
	return socket.data.capabilities.keys().next().value;
}

/** Sends the correlated result; the sessionId is the socket's session when it has one. */
export function sendCredentialsResult(
	requester: Socket,
	requestId: string,
	answer: Result,
): Promise<void> {
	return sendViaQueue(
		requester,
		JSON.stringify({
			type: "cli-credentials-result",
			sessionId: socketSessionId(requester) ?? TRANSPORT_ERROR_SESSION_ID,
			requestId,
			...answer,
		}),
	);
}

function resolveAccess(
	requester: Socket,
	frame: CredentialsCliRequest,
	deps: FrameHandlerDeps,
): Access | undefined {
	if (frame.grant)
		return deps.credentials.verifyCredentialGrant(
			frame.grant.prefix,
			frame.grant.token,
		)
			? { scope: "prefix", prefix: validateCredentialGrantPrefix(frame.grant.prefix) }
			: undefined;
	const sessionId = socketSessionId(requester);
	if (!sessionId) return undefined;
	if (requester.data.localPage) return undefined;
	if (isExtensionPeer(requester))
		return { scope: "prefix", prefix: EXTENSION_CREDENTIAL_PREFIX };
	if (requester.data.kind !== "cli") return undefined;
	return deps.registry.get(sessionId)?.state === "active"
		? { scope: "session" }
		: undefined;
}

export type ScopedReadInput =
	| { operation: "list" }
	| { operation: "get"; name: string };

/** Reads under one prefix. */
export function scopedRead(
	input: ScopedReadInput,
	prefix: string,
	store: Pick<CredentialStore, "listCredentials" | "getCredential">,
): Result {
	if (input.operation === "list")
		return {
			ok: true,
			value: store
				.listCredentials()
				.filter((entry) => credentialNameInPrefix(entry.name, prefix)),
		};
	if (sealed(input.name)) return { ok: false, error: SEALED_GET };
	if (isApprovalKey(input.name)) return { ok: false, error: APPROVAL_KEY_REFUSED };
	if (credentialNameInPrefix(input.name, prefix))
		return { ok: true, value: store.getCredential(input.name) ?? null };
	return { ok: false, error: NOT_ALLOWED };
}

function prefixRead(
	frame: CredentialsCliRequest,
	prefix: string,
	store: Pick<CredentialStore, "listCredentials" | "getCredential">,
): Result {
	if (frame.operation === "list")
		return scopedRead({ operation: "list" }, prefix, store);
	if (frame.operation === "get" && typeof frame.name === "string")
		return scopedRead({ operation: "get", name: frame.name }, prefix, store);
	return { ok: false, error: NOT_ALLOWED };
}

export function hasCredentialGrant(
	req: Request,
	store: Pick<CredentialStore, "verifyCredentialGrant">,
): boolean {
	const prefix = req.headers.get(CLI_GRANT_PREFIX_HEADER);
	const token = req.headers.get(CLI_GRANT_TOKEN_HEADER);
	return (
		prefix !== null &&
		token !== null &&
		!req.headers.has(CLI_SESSION_ID_HEADER) &&
		store.verifyCredentialGrant(prefix, token)
	);
}

function sessionOperation(
	frame: CredentialsCliRequest,
	deps: FrameHandlerDeps,
): unknown {
	const store = deps.credentials;
	switch (frame.operation) {
		case "set":
			if (isApprovalKey(frame.name)) throw new SealedError(APPROVAL_KEY_REFUSED);
			store.setCredential(frame.name!, frame.value!, frame.meta);
			return null;
		case "get":
			if (sealed(frame.name)) throw new SealedError(SEALED_GET);
			if (isApprovalKey(frame.name)) throw new SealedError(APPROVAL_KEY_REFUSED);
			return store.getCredential(frame.name!) ?? null;
		case "list":
			return store.listCredentials();
		case "delete":
			return store.deleteCredential(frame.name!);
		case "grant": {
			const prefix = validateCredentialGrantPrefix(frame.prefix!);
			const token = store.createCredentialGrant(prefix);
			return {
				prefix,
				path: writeCredentialGrantToken(deps.paths, prefix, token),
			};
		}
		case "revoke": {
			const prefix = validateCredentialGrantPrefix(frame.prefix!);
			removeCredentialGrantToken(deps.paths, prefix);
			return store.deleteCredentialGrant(prefix);
		}
		case "grant-list":
			return store.listCredentialGrants();
		case "intake":
			if (isApprovalKey(frame.name)) throw new SealedError(APPROVAL_KEY_REFUSED);
			return mintIntake(frame, deps);
		case "approval-sign":
			return createApprovalSigner(store).sign(frame.purpose!, frame.fields!);
		case "approval-verify":
			return createApprovalSigner(store).verify(frame.purpose!, frame.fields!, frame.mac!);
		case "exec":
			throw new Error("exec runs through runExec");
	}
}

function mintIntake(
	frame: CredentialsCliRequest,
	deps: FrameHandlerDeps,
): CredentialIntake {
	const { name, meta } = frame;
	if (name === undefined || meta === undefined) {
		throw new Error("intake needs a name and meta");
	}
	const code = deps.secretIntents.mint({ name, meta });
	return {
		url: `http://127.0.0.1:${deps.port}${SECRET_PAGE_PATH}#${SECRET_CODE_KEY}=${code}`,
		expiresAt: new Date(Date.now() + SECRET_INTENT_TTL_MS).toISOString(),
	};
}

class SealedError extends Error {}

const KILL_GRACE_MS = 2000;
const SAFE_ENV = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLORTERM|NO_COLOR|COLUMNS|LINES|USER|LOGNAME)$/;

function writable(path: string): boolean {
	try {
		accessSync(path, constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

/** A fixed system PATH for a pw/ exec; Windows keeps the daemon's own. */
export function sealedPath(platform = process.platform, canWrite = writable): string {
	if (platform === "win32") return process.env.PATH ?? "";
	const homebrew = platform === "darwin" && !canWrite("/opt/homebrew/bin") ? ["/opt/homebrew/bin"] : [];
	return ["/usr/local/bin", "/usr/bin", "/bin", ...homebrew].join(":");
}

/** Only locale, terminal and user names from the caller, with a fixed PATH, the daemon's HOME and XDG_CONFIG_HOME, and a private TMPDIR. */
function sealedEnv(env: Record<string, string>, tmp: string): Record<string, string> {
	const kept = Object.fromEntries(Object.entries(env).filter(([name]) => SAFE_ENV.test(name)));
	const own = (name: string) => (process.env[name] === undefined ? {} : { [name]: process.env[name] as string });
	return { ...kept, PATH: sealedPath(), ...own("HOME"), ...own("XDG_CONFIG_HOME"), TMPDIR: tmp };
}

/** Writes the checked bytes to a private 0700 dir as a 0500 file, with a private tmp dir beside it. */
function privateCopy(path: string, bytes: Uint8Array): { dir: string; copy: string; tmp: string } {
	const dir = mkdtempSync(join(tmpdir(), "dg-exec-"));
	const bin = join(dir, "bin");
	const tmp = join(dir, "tmp");
	mkdirSync(bin, { mode: 0o700 });
	mkdirSync(tmp, { mode: 0o700 });
	const copy = join(bin, basename(path));
	writeFileSync(copy, bytes, { mode: 0o500 });
	return { dir, copy, tmp };
}

/** Runs a command with stored values in env vars, streams its scrubbed output, and resolves to its exit code; values never leave the daemon. */
async function runExec(requester: Socket, frame: CredentialsCliRequest, deps: FrameHandlerDeps): Promise<Result> {
	const spec = frame.exec!;
	const injected: Record<string, string> = {};
	if (spec.bindings.some((binding) => isApprovalKey(binding.name))) return { ok: false, error: APPROVAL_KEY_REFUSED };
	for (const binding of spec.bindings) {
		const record = deps.credentials.getCredential(binding.name);
		if (!record) return { ok: false, error: `No credential named ${binding.name}.` };
		if (record.value.length < 4)
			return { ok: false, error: `The credential ${binding.name} is shorter than 4 characters, so its output cannot be scrubbed; exec refuses it.` };
		injected[binding.env] = record.value;
	}
	const values = Object.values(injected);
	const sealedNames = spec.bindings.map((binding) => binding.name).filter((name) => sealed(name));
	let argv = spec.argv;
	let run: ReturnType<typeof privateCopy> | undefined;
	if (sealedNames.length && spec.bindings.some((binding) => isInjectionEnvName(binding.env)))
		return { ok: false, error: "credentials exec with pw/ values refuses to bind a loader, runtime or PATH variable." };
	if (sealedNames.length) {
		const allowed = checkExecAllowlist({
			file: deps.paths.execAllowlistPath,
			command: spec.argv[0] as string,
			cwd: spec.cwd,
			names: sealedNames,
		});
		if (!allowed.ok) return allowed;
		try {
			run = privateCopy(allowed.path, allowed.bytes);
		} catch {
			return { ok: false, error: `Could not make a private copy of ${allowed.path} to run.` };
		}
		argv = [run.copy, ...spec.argv.slice(1)];
	}
	const cleanup = () => {
		if (run) rmSync(run.dir, { recursive: true, force: true });
	};
	let child: ReturnType<typeof Bun.spawn>;
	try {
		child = Bun.spawn(argv, {
			cwd: run ? homedir() : spec.cwd,
			env: { ...(run ? sealedEnv(spec.env, run.tmp) : spec.env), ...injected },
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			detached: process.platform !== "win32",
		});
	} catch {
		cleanup();
		return { ok: false, error: `Could not start ${spec.argv[0]}.` };
	}
	const kill = () => {
		const group = (signal: NodeJS.Signals) => {
			try {
				process.kill(-child.pid, signal);
			} catch {}
		};
		if (process.platform === "win32") {
			try {
				Bun.spawn(["taskkill", "/T", "/F", "/PID", String(child.pid)], { stdout: "ignore", stderr: "ignore" });
			} catch {}
			child.kill();
			return;
		}
		group("SIGTERM");
		child.kill();
		setTimeout(() => group("SIGKILL"), KILL_GRACE_MS).unref?.();
	};
	requester.data.closeWaiters.add(kill);
	let settled = false;
	let sending = 0;
	const tails: Array<() => Promise<void>> = [];
	const pump = async (reader: ReadableStreamDefaultReader<Uint8Array>, name: "stdout" | "stderr") => {
		const scrubber = createScrubber(values);
		const decoder = new TextDecoder();
		const emit = async (data: string) => {
			if (!data || settled) return;
			sending++;
			try {
				await sendViaQueue(
					requester,
					JSON.stringify({
						type: "cli-credentials-exec-output",
						sessionId: socketSessionId(requester) ?? TRANSPORT_ERROR_SESSION_ID,
						requestId: frame.requestId,
						stream: name,
						data,
					}),
				);
			} finally {
				sending--;
			}
		};
		let open = true;
		const tail = () => {
			if (!open) return Promise.resolve();
			open = false;
			return emit(scrubber.push(decoder.decode()) + scrubber.flush());
		};
		tails.push(tail);
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			await emit(scrubber.push(decoder.decode(value, { stream: true })));
		}
		await tail();
	};
	const readers = [
		(child.stdout as ReadableStream<Uint8Array>).getReader(),
		(child.stderr as ReadableStream<Uint8Array>).getReader(),
	];
	try {
		const pumped = Promise.all([pump(readers[0], "stdout"), pump(readers[1], "stderr")]);
		pumped.catch(() => undefined);
		const exitCode = await Promise.race([child.exited, pumped.then(() => child.exited)]);
		await Promise.race([pumped, wait(KILL_GRACE_MS)]);
		if (sending > 0) {
			settled = true;
			return { ok: false, error: `${spec.argv[0]} exited with code ${exitCode}, but its output was cut off because the client did not read it in time.` };
		}
		for (const tail of tails) tail().catch(() => undefined);
		settled = true;
		return { ok: true, value: { exitCode } };
	} finally {
		await Promise.all(readers.map((reader) => reader.cancel().catch(() => undefined)));
		requester.data.closeWaiters.delete(kill);
		kill();
		cleanup();
	}
}


/** Serves a session with full access, and a service grant or the extension with get/list under one prefix. */
export async function handleCredentialsRequest(
	requester: Socket,
	frame: CredentialsCliRequest,
	deps: FrameHandlerDeps,
): Promise<void> {
	let answer: Result;
	try {
		const access = resolveAccess(requester, frame, deps);
		if (!access) answer = { ok: false, error: NOT_ALLOWED };
		else if (frame.operation === "exec")
			answer =
				access.scope === "session" && requester.data.kind === "cli"
					? await runExec(requester, frame, deps)
					: { ok: false, error: NOT_ALLOWED };
		else if (access.scope === "prefix")
			answer = prefixRead(frame, access.prefix, deps.credentials);
		else answer = { ok: true, value: sessionOperation(frame, deps) };
	} catch (error) {
		if (error instanceof SealedError) {
			await sendCredentialsResult(requester, frame.requestId, { ok: false, error: error.message });
			return;
		}
		answer = {
			ok: false,
			error:
				"Credential storage failed; check daemon health and encryption key access.",
		};
	}
	await sendCredentialsResult(requester, frame.requestId, answer);
}
