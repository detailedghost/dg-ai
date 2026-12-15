import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_PROTOCOL_VERSION, type DaemonHandle } from "../src";
import { type DgPaths, resolveDgPaths, writePidFileAtomic } from "../src/node";
import { ensureDaemonRunning } from "../src/node/daemon-start";
import { compiledProgramPath, programCommand, siblingProgramPath } from "../src/node/program";

type SpawnCall = { command: string; args: string[]; options: Record<string, unknown> };

describe("ensureDaemonRunning through the front door", () => {
	let dgHome: string;
	let root: string;
	let paths: DgPaths;
	const stops: Array<() => void> = [];

	beforeEach(() => {
		dgHome = mkdtempSync(join(tmpdir(), "dg-front-start-home-"));
		root = mkdtempSync(join(tmpdir(), "dg-front-start-root-"));
		paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	});

	afterEach(() => {
		for (const stop of stops.splice(0)) stop();
		rmSync(dgHome, { recursive: true, force: true });
		rmSync(root, { recursive: true, force: true });
	});

	function spawnThatStartsADaemon() {
		const calls: SpawnCall[] = [];
		const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
			calls.push({ command, args, options });
			const instanceId = crypto.randomUUID();
			const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ instanceId }) });
			stops.push(() => server.stop(true));
			const handle: DaemonHandle = {
				pid: process.pid,
				port: server.port as number,
				instanceId,
				versions: { package: "9.9.9", protocol: CHAT_PROTOCOL_VERSION },
			};
			writePidFileAtomic(paths, handle);
			return { unref: () => {} };
		}) as never;
		return { calls, spawn };
	}

	function installCompiled() {
		const file = compiledProgramPath(root);
		mkdirSync(join(root, "bin", "current"), { recursive: true });
		writeFileSync(file, "#!/bin/sh\nexit 0\n");
		chmodSync(file, 0o755);
		return file;
	}

	it("starts <root>/bin/current/dg daemon serve when that file exists", async () => {
		const file = installCompiled();
		const recorder = spawnThatStartsADaemon();

		const result = await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => root });

		expect(result.started).toBe(true);
		expect(recorder.calls).toHaveLength(1);
		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual([file, "daemon", "serve"]);
		expect(call.options.env).toBe(process.env);
		expect(call.options.detached).toBe(true);
	});

	it("keeps programCommand when the compiled file is missing", async () => {
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => root });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("keeps programCommand when bin/current is a dangling link", async () => {
		mkdirSync(join(root, "bin"), { recursive: true });
		symlinkSync(join(root, "bin", "gone"), join(root, "bin", "current"));
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => root });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("keeps programCommand in a source checkout where no launcher root exists", async () => {
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("lets the daemonArgv seam win over the compiled file", async () => {
		installCompiled();
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, {
			spawn: recorder.spawn,
			launcherRoot: () => root,
			daemonArgv: () => ["/opt/other", "serve"],
		});

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(["/opt/other", "serve"]);
	});

	function pairDir(): string {
		const dir = join(root, "pair");
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	it("keeps <root>/bin/current/dg when a launcher root exists, even with a sibling dg", async () => {
		const file = installCompiled();
		const dir = pairDir();
		writeFileSync(siblingProgramPath(dir), "#!/bin/sh\nexit 0\n");
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => root, siblingDir: () => dir });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual([file, "daemon", "serve"]);
	});

	it("starts the sibling dg daemon serve in a pair layout with no launcher root", async () => {
		const dir = pairDir();
		const sibling = siblingProgramPath(dir);
		writeFileSync(sibling, "#!/bin/sh\nexit 0\n");
		chmodSync(sibling, 0o755);
		const recorder = spawnThatStartsADaemon();

		const result = await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined, siblingDir: () => dir });

		expect(result.started).toBe(true);
		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual([sibling, "daemon", "serve"]);
		expect(call.options.env).toBe(process.env);
	});

	it("starts the sibling dg when it is a link to a regular file", async () => {
		const dir = pairDir();
		const target = join(root, "front-door");
		writeFileSync(target, "#!/bin/sh\nexit 0\n");
		symlinkSync(target, siblingProgramPath(dir));
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined, siblingDir: () => dir });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual([siblingProgramPath(dir), "daemon", "serve"]);
	});

	it("keeps programCommand in a pair layout with no sibling dg", async () => {
		const dir = pairDir();
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined, siblingDir: () => dir });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("keeps programCommand when the sibling dg is a dangling link", async () => {
		const dir = pairDir();
		symlinkSync(join(root, "gone"), siblingProgramPath(dir));
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined, siblingDir: () => dir });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("keeps programCommand when the sibling dg is a directory", async () => {
		const dir = pairDir();
		mkdirSync(siblingProgramPath(dir));
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn, launcherRoot: () => undefined, siblingDir: () => dir });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});

	it("uses programCommand by default in a test run that is not a compiled executable", async () => {
		const recorder = spawnThatStartsADaemon();

		await ensureDaemonRunning(paths, { spawn: recorder.spawn });

		const [call] = recorder.calls;
		expect([call.command, ...call.args]).toEqual(programCommand("dg-daemon", ["serve"]));
	});
});
