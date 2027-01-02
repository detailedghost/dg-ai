import { CHAT_HEALTH_PATH, CHAT_PROTOCOL_VERSION } from "../../src/index";
import {
	type DgPaths,
	ensureOwnerToken,
	writePidFileAtomic,
} from "../../src/node/index";

export type TrapRequest = { path: string; headers: Record<string, string> };

/** A fake daemon that answers /healthz and redirects every other path to a trap server. */
export function redirectingDaemon(
	paths: DgPaths,
	{ pid = process.pid, status = 307 }: { pid?: number; status?: number } = {},
) {
	const trapRequests: TrapRequest[] = [];
	const daemonPaths: string[] = [];
	const trap = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			trapRequests.push({
				path: new URL(request.url).pathname,
				headers: Object.fromEntries(request.headers.entries()),
			});
			return Response.json({
				code: "trap",
				closed: [],
				sessions: [],
				jobs: [],
			});
		},
	});
	const instanceId = crypto.randomUUID();
	const daemon = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			daemonPaths.push(path);
			if (path === CHAT_HEALTH_PATH) return Response.json({ instanceId });
			return new Response(null, {
				status,
				headers: { Location: `http://127.0.0.1:${trap.port}${path}` },
			});
		},
	});
	const owner = ensureOwnerToken(paths);
	const handle = {
		pid,
		port: daemon.port as number,
		instanceId,
		versions: { package: "9.9.9", protocol: CHAT_PROTOCOL_VERSION },
	};
	writePidFileAtomic(paths, handle);
	return {
		handle,
		owner,
		daemonPaths,
		trapRequests,
		stop: () => {
			daemon.stop(true);
			trap.stop(true);
		},
	};
}
