import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { OWNER_TOKEN_HEADER } from "@dg/common";
import { readOwnerToken, resolveDgPaths } from "@dg/common/node";
import {
	allocatePort,
	cleanupDgHome,
	ENTRY,
	freshDgHome,
	killDaemonByPidFile,
	nativeTestBin,
	spawnServe,
	stopServe,
	subprocessEnv,
	trackChild,
	waitForDaemonExit,
	waitForHealth,
	waitForPidFile,
} from "../utils/daemon-harness";

const AGENT_ENTRY = join(import.meta.dir, "..", "..", "..", "dg-agent", "src", "index.ts");
const native = nativeTestBin() !== undefined;

type Rig = { dir: string; dgHome: string; port: number; env: Record<string, string>; workdir: string };
type AgentRun = { stdout: string; stderr: string; code: number };

const dirs: string[] = [];
const procs: Subprocess[] = [];

afterEach(async () => {
	for (const proc of procs.splice(0)) await stopServe(proc).catch(() => undefined);
	for (const dir of dirs.splice(0)) {
		await waitForDaemonExit(dir).catch(() => killDaemonByPidFile(dir));
		cleanupDgHome(dir);
	}
});

function rig(): Rig {
	const dir = mkdtempSync(join(tmpdir(), "dg-agent-parity-"));
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	for (const tool of ["systemctl", "launchctl", "loginctl", "secret-tool"]) {
		writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
		chmodSync(join(bin, tool), 0o755);
	}
	const dgHome = freshDgHome();
	dirs.push(dgHome);
	const port = allocatePort();
	const workdir = join(dir, "work");
	mkdirSync(workdir, { recursive: true });
	const env: Record<string, string> = {
		...subprocessEnv(dgHome, port),
		HOME: dir,
		USERPROFILE: dir,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		XDG_CONFIG_HOME: join(dir, ".config"),
		XDG_DATA_HOME: join(dir, ".local", "share"),
		XDG_STATE_HOME: join(dir, ".local", "state"),
		XDG_CACHE_HOME: join(dir, ".cache"),
		XDG_RUNTIME_DIR: join(dir, "run"),
		DG_PATH_FENCE: "",
		DG_IDLE_TTL_MS: "120000",
	};
	delete env["DG_DAEMON_TEST_BIN"];
	return { dir, dgHome, port, env, workdir };
}

async function agentStart(r: Rig): Promise<AgentRun> {
	const child = trackChild(
		Bun.spawn([process.execPath, AGENT_ENTRY, "start", "--json"], { cwd: r.workdir, env: r.env, stdout: "pipe", stderr: "pipe" }),
	);
	const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	return { stdout, stderr, code };
}

function mask(run: AgentRun, r: Rig): { stdout: Record<string, unknown>; stderr: string; code: number } {
	const parsed = JSON.parse(run.stdout) as Record<string, unknown>;
	const masked = { ...parsed, sessionId: "<session-id>", port: "<port>", ...(parsed.friendlyName === undefined ? {} : { friendlyName: "<name>" }) };
	const stderr = run.stderr
		.replaceAll(String(parsed.sessionId).slice(0, 8), "<session-prefix>")
		.replaceAll(String(r.port), "<port>")
		.replaceAll(String(parsed.friendlyName), "<name>");
	return { stdout: masked, stderr, code: run.code };
}

async function listLocal(r: Rig): Promise<{ sessionId: string }[]> {
	const owner = readOwnerToken(resolveDgPaths({ env: { DG_HOME: r.dgHome } }));
	const resp = await fetch(`http://127.0.0.1:${r.port}/sessions/local`, {
		headers: { Host: `127.0.0.1:${r.port}`, [OWNER_TOKEN_HEADER]: owner ?? "" },
	});
	return ((await resp.json()) as { sessions: { sessionId: string }[] }).sessions;
}

describe.skipIf(!native)("dg agent start against a native daemon", () => {
	it("registers a session on the native daemon, starts no Bun daemon, and prints what the Bun daemon run prints after masking", async () => {
		const bunRig = rig();
		const bunDaemon = trackChild(
			Bun.spawn([process.execPath, ENTRY, "serve"], { env: bunRig.env, stdout: "pipe", stderr: "pipe" }),
		);
		procs.push(bunDaemon);
		await waitForHealth(bunRig.port, 15_000);
		const expected = mask(await agentStart(bunRig), bunRig);

		const nativeRig = rig();
		const nativeDaemon = spawnServe(nativeRig.dgHome, nativeRig.port, nativeRig.env);
		procs.push(nativeDaemon);
		await waitForHealth(nativeRig.port, 15_000);
		const before = await waitForPidFile(nativeRig.dgHome);
		const actualRun = await agentStart(nativeRig);
		const actual = mask(actualRun, nativeRig);
		const after = await waitForPidFile(nativeRig.dgHome);

		expect(actualRun.code).toBe(0);
		expect(actual).toEqual(expected);
		expect(after.pid).toBe(before.pid);
		expect(after.instanceId).toBe(before.instanceId);
		expect(after.pid).toBe(nativeDaemon.pid);
		const listed = await listLocal(nativeRig);
		expect(listed.map((session) => session.sessionId)).toEqual([(JSON.parse(actualRun.stdout) as { sessionId: string }).sessionId]);
	}, 90_000);
});
