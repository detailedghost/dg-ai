import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CHAT_HEALTH_PATH, CHAT_PROTOCOL_VERSION, CHAT_SESSIONS_CLEAR_PATH, DgCliError } from "@dg/common";
import { type DgPaths, ensureOwnerToken, resolveDgPaths, writePidFileAtomic } from "@dg/common/node";
import { Command } from "commander";
import { redirectingDaemon } from "../../../common/__tests__/utils/redirect-daemon";
import { registerSessionCommands } from "../../src/commands/sessions";
import { cleanupDgHome, freshDgHome } from "../utils/daemon-harness";

const cleanups: (() => void)[] = [];
const saved: Record<string, string | undefined> = {};
let paths: DgPaths;
let errors: string[];
let savedExitCode: typeof process.exitCode;
const originalError = console.error;

beforeEach(() => {
	const dgHome = freshDgHome();
	cleanups.push(() => cleanupDgHome(dgHome));
	for (const key of ["DG_HOME", "DG_PORT"]) saved[key] = process.env[key];
	process.env.DG_HOME = dgHome;
	process.env.DG_PORT = "1";
	paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	errors = [];
	savedExitCode = process.exitCode;
	process.exitCode = 0;
	console.error = (...args: unknown[]) => {
		errors.push(args.map(String).join(" "));
	};
});

afterEach(() => {
	console.error = originalError;
	process.exitCode = savedExitCode;
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function runClear(): Promise<unknown> {
	const program = new Command().exitOverride();
	registerSessionCommands(program);
	return program.parseAsync(["node", "dg", "sessions", "clear"]);
}

function recordingDaemon(health: string) {
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === CHAT_HEALTH_PATH) return Response.json({ instanceId: health });
			requests.push(path);
			return Response.json({ closed: [] });
		},
	});
	cleanups.push(() => server.stop(true));
	ensureOwnerToken(paths);
	writePidFileAtomic(paths, {
		pid: process.pid,
		port: server.port as number,
		instanceId: "fixture-daemon",
		versions: { package: "9.9.9", protocol: CHAT_PROTOCOL_VERSION },
	});
	return requests;
}

describe("dg daemon sessions clear", () => {
	it("refuses a redirect and sends the owner token nowhere else", async () => {
		const fake = redirectingDaemon(paths);
		cleanups.push(fake.stop);

		const failure = await runClear().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as Error).message).toContain("redirect");
		expect(fake.daemonPaths).toContain(CHAT_SESSIONS_CLEAR_PATH);
		expect(fake.trapRequests).toEqual([]);
	});

	it("sends nothing when the pid file names another daemon instance", async () => {
		const requests = recordingDaemon("another-instance");

		await runClear();

		expect(requests).toEqual([]);
		expect(process.exitCode).toBe(1);
		expect(errors).toEqual(["dg daemon: no daemon is running"]);
	});

	it("clears sessions on a live daemon", async () => {
		const requests = recordingDaemon("fixture-daemon");

		await runClear();

		expect(requests).toEqual([CHAT_SESSIONS_CLEAR_PATH]);
		expect(process.exitCode).toBe(0);
	});
});
