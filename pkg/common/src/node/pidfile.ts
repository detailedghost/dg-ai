import { randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import {
	CHAT_HEALTH_PATH,
	CHAT_PROTOCOL_VERSION,
	type DaemonHandle,
	validateDaemonHandle,
} from "../chat-format";
import { DgCliError, EXIT_PROTOCOL_MISMATCH } from "../errors";
import type { DgPaths } from "./dg-paths";
import { ensurePrivateDir, writeFileAtomic } from "./fs";
import { isAlive } from "./process";

export function readPidFile(paths: Pick<DgPaths, "pidPath">): DaemonHandle | undefined {
	if (!existsSync(paths.pidPath)) return undefined;
	try {
		return validateDaemonHandle(
			JSON.parse(readFileSync(paths.pidPath, "utf8")),
		);
	} catch {
		return undefined;
	}
}

export function writePidFileAtomic(paths: DgPaths, handle: DaemonHandle): void {
	ensurePrivateDir(dirname(paths.pidPath));
	writeFileAtomic(paths.pidPath, JSON.stringify(handle));
}

export function removePidFile(paths: DgPaths): void {
	rmSync(paths.pidPath, { force: true });
}

export function removePidFileOwnedBy(
	paths: Pick<DgPaths, "pidPath">,
	owner: { pid: number; instanceId: string },
	seams: { afterRename?: () => void } = {},
): void {
	const owns = (handle: DaemonHandle | undefined) =>
		handle?.pid === owner.pid && handle.instanceId === owner.instanceId;
	if (!owns(readPidFile(paths))) return;
	const claimed = `${paths.pidPath}.${process.pid}.${randomUUID()}.reap`;
	try {
		renameSync(paths.pidPath, claimed);
	} catch {
		return;
	}
	try {
		seams.afterRename?.();
		if (owns(readPidFile({ pidPath: claimed }))) return;
		try {
			linkSync(claimed, paths.pidPath);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") renameSync(claimed, paths.pidPath);
		}
	} finally {
		rmSync(claimed, { force: true });
	}
}

/** Refuses to talk to a daemon of another protocol, naming the remedy the caller knows. */
export function requireMatchingProtocol(
	handle: DaemonHandle,
	remedy: string,
): void {
	if (handle.versions.protocol === CHAT_PROTOCOL_VERSION) return;
	throw new DgCliError(
		`the dg daemon on port ${handle.port} speaks protocol v${handle.versions.protocol}, ` +
			`this CLI speaks v${CHAT_PROTOCOL_VERSION}. ${remedy}`,
		EXIT_PROTOCOL_MISMATCH,
	);
}

type HealthFetcher = (url: string, init?: RequestInit) => Promise<Response>;

export function loopbackHostHeader(port: number): { Host: string } {
	return { Host: `127.0.0.1:${port}` };
}

export async function isDaemonLive(
	handle: DaemonHandle,
	fetchImpl: HealthFetcher = fetch,
	timeoutMs = 1500,
): Promise<boolean> {
	try {
		const resp = await fetchImpl(
			`http://127.0.0.1:${handle.port}${CHAT_HEALTH_PATH}`,
			{
				headers: loopbackHostHeader(handle.port),
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			},
		);
		if (!resp.ok) return false;
		const body = (await resp.json()) as { instanceId?: unknown };
		return body.instanceId === handle.instanceId;
	} catch {
		return false;
	}
}

/** True when a caller may send a secret: the health answer names the recorded instance. */
export async function isTrustedDaemon(handle: DaemonHandle): Promise<boolean> {
	return handle.pid >= 1 && (await isDaemonLive(handle));
}

/** The pid file handle, only when its daemon is trusted. */
export async function findLiveDaemon(
	paths: Pick<DgPaths, "pidPath">,
): Promise<DaemonHandle | undefined> {
	const handle = readPidFile(paths);
	return handle && (await isTrustedDaemon(handle)) ? handle : undefined;
}

/** Reads the pid file; `live` is false for a pid that still runs but does not answer /healthz. A dead pid loses its file. */
export async function resolveLiveDaemon(
	paths: DgPaths,
	probe?: (pid: number, signal: 0) => void,
): Promise<{ handle: DaemonHandle; live: boolean } | undefined> {
	const handle = readPidFile(paths);
	if (!handle) {
		console.log("dg daemon: no live daemon");
		return undefined;
	}
	if (await isDaemonLive(handle)) return { handle, live: true };
	if (isAlive(handle.pid, probe)) return { handle, live: false };
	removePidFile(paths);
	console.log("dg daemon: no live daemon (stale pid file removed)");
	return undefined;
}
