import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type DgPaths, resolveDgPaths, withInstallLock } from "@dg/common/node";
import { activeDaemonPath, readActiveDaemon, type SingleInstanceSeams } from "../../src/server/single-instance";
import {
	allocatePort,
	cleanupDgHome,
	freshDgHome,
	spawnServe,
	waitForHealth,
	waitForPidFile,
	waitForValue,
} from "../utils/daemon-harness";

type UserHome = { dir: string; env: Record<string, string>; recordPath: string; seams: SingleInstanceSeams };

const userHomes: string[] = [];
const dgHomes: string[] = [];
const procs: ReturnType<typeof spawnServe>[] = [];

afterEach(async () => {
	for (const proc of procs.splice(0)) {
		proc.kill("SIGKILL");
		await proc.exited;
	}
	for (const dir of userHomes.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const dir of dgHomes.splice(0)) cleanupDgHome(dir);
});

function userHome(): UserHome {
	const dir = mkdtempSync(join(tmpdir(), "dg-active-record-"));
	userHomes.push(dir);
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	for (const tool of ["systemctl", "launchctl", "loginctl"]) {
		writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
		chmodSync(join(bin, tool), 0o755);
	}
	const env: Record<string, string> = {
		DG_PATH_FENCE: "",
		HOME: dir,
		USERPROFILE: dir,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		XDG_CONFIG_HOME: join(dir, ".config"),
		XDG_DATA_HOME: join(dir, ".local", "share"),
		XDG_STATE_HOME: join(dir, ".local", "state"),
		XDG_CACHE_HOME: join(dir, ".cache"),
		XDG_RUNTIME_DIR: join(dir, "run"),
	};
	const recordPath = activeDaemonPath(env, process.platform, dir);
	expect(recordPath.startsWith(dir)).toBe(true);
	return { dir, env, recordPath, seams: { recordPath } };
}

function dgHome(): string {
	const dir = freshDgHome();
	dgHomes.push(dir);
	return dir;
}

const pathsOf = (home: string): DgPaths => resolveDgPaths({ env: { DG_HOME: home } });

function serve(home: string, port: number, user: UserHome, extra: Record<string, string> = {}) {
	const proc = spawnServe(home, port, { ...user.env, ...extra });
	procs.push(proc);
	return proc;
}

describe("the active-daemon record of a serving daemon", () => {
	it("appears after the pid file and is removed at shutdown when it names the own pid and instance", async () => {
		const user = userHome();
		const home = dgHome();
		const port = allocatePort();
		const proc = serve(home, port, user);
		await waitForHealth(port, 15_000);
		const handle = await waitForPidFile(home);

		const record = await waitForValue(
			() => {
				const current = readActiveDaemon(user.seams);
				return current?.instanceId === handle.instanceId ? current : undefined;
			},
			10_000,
			"the active-daemon record of the daemon",
		);

		expect(record).toMatchObject({
			pid: handle.pid,
			port: handle.port,
			instanceId: handle.instanceId,
			home,
			stateDir: pathsOf(home).stateDir,
			version: handle.versions.package,
		});
		proc.kill("SIGTERM");
		await proc.exited;
		expect(readActiveDaemon(user.seams)).toBeUndefined();
	}, 40_000);

	it("keeps a record that names another instance when the daemon shuts down", async () => {
		const user = userHome();
		const home = dgHome();
		const port = allocatePort();
		const proc = serve(home, port, user);
		await waitForHealth(port, 15_000);
		const handle = await waitForPidFile(home);
		await waitForValue(
			() => (readActiveDaemon(user.seams)?.instanceId === handle.instanceId ? true : undefined),
			10_000,
			"the record of the daemon",
		);
		const foreign = {
			pid: handle.pid + 100_000,
			port: 1,
			instanceId: "someone-else",
			home: null,
			stateDir: join(user.dir, "elsewhere"),
			version: "0.0.0",
		};
		writeFileSync(user.recordPath, JSON.stringify(foreign));

		proc.kill("SIGTERM");
		await proc.exited;

		expect(JSON.parse(readFileSync(user.recordPath, "utf8"))).toEqual(foreign);
	}, 40_000);

	it("is neither read nor written while DG_PATH_FENCE is set", async () => {
		const user = userHome();
		const home = dgHome();
		const port = allocatePort();
		mkdirSync(dirname(user.recordPath), { recursive: true });
		const planted = {
			pid: 4242,
			port: 47001,
			instanceId: "fenced-bystander",
			home: null,
			stateDir: join(user.dir, "bystander"),
			version: "1.0.0",
		};
		writeFileSync(user.recordPath, JSON.stringify(planted));
		const proc = serve(home, port, user, { DG_PATH_FENCE: resolve(tmpdir()) });
		await waitForHealth(port, 15_000);
		await waitForPidFile(home);

		proc.kill("SIGTERM");
		await proc.exited;

		expect(JSON.parse(readFileSync(user.recordPath, "utf8"))).toEqual(planted);
	}, 40_000);
});

describe("two daemons of different homes", () => {
	it("serve one after the other: the second becomes healthy, the first ends, the record names the second", async () => {
		const user = userHome();
		const homeA = dgHome();
		const homeB = dgHome();
		const portA = allocatePort();
		const a = serve(homeA, portA, user);
		await waitForHealth(portA, 15_000);
		const handleA = await waitForPidFile(homeA);

		const portB = allocatePort();
		const b = serve(homeB, portB, user);
		const stderr = new Response(b.stderr).text();
		await waitForHealth(portB, 20_000);
		await a.exited;
		const handleB = await waitForPidFile(homeB);

		const record = await waitForValue(
			() => {
				const current = readActiveDaemon(user.seams);
				return current?.instanceId === handleB.instanceId ? current : undefined;
			},
			10_000,
			"the record of the second daemon",
		);
		expect(record).toMatchObject({ pid: handleB.pid, home: homeB });
		expect(existsSync(pathsOf(homeA).pidPath)).toBe(false);
		b.kill("SIGTERM");
		await b.exited;
		expect(await stderr).toContain(`dg daemon: stopped the daemon of ${homeA} (pid ${handleA.pid}, port ${portA}) so only one runs`);
	}, 60_000);
});

describe("the lock of the active-daemon root", () => {
	it("makes the record write wait while a Bun process holds .install.lock, and the write follows the release", async () => {
		const user = userHome();
		const home = dgHome();
		const port = allocatePort();
		mkdirSync(dirname(user.recordPath), { recursive: true });
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let locked: () => void = () => {};
		const lockTaken = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const holder = withInstallLock(dirname(user.recordPath), async () => {
			locked();
			await held;
		});
		await lockTaken;
		const proc = serve(home, port, user);
		try {
			await waitForPidFile(home, 20_000);
			await Bun.sleep(500);
			expect(existsSync(user.recordPath)).toBe(false);
		} finally {
			release();
			await holder;
		}

		const handle = await waitForPidFile(home);
		await waitForValue(
			() => (readActiveDaemon(user.seams)?.instanceId === handle.instanceId ? true : undefined),
			10_000,
			"the record after the lock release",
		);
		proc.kill("SIGTERM");
		await proc.exited;
	}, 60_000);
});
