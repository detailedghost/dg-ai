import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CHAT_PROTOCOL_VERSION, type DaemonHandle } from "../src/chat-format";
import { resolveDgPaths } from "../src/node/dg-paths";
import {
	findLiveDaemon,
	isDaemonLive,
	readPidFile,
	removePidFileOwnedBy,
	resolveLiveDaemon,
	writePidFileAtomic,
} from "../src/node/pidfile";

const homes: string[] = [];
afterEach(() => {
	for (const home of homes.splice(0))
		rmSync(home, { recursive: true, force: true });
});

function setup() {
	const home = mkdtempSync(join(tmpdir(), "dg-pidfile-"));
	homes.push(home);
	const paths = resolveDgPaths({ env: { DG_HOME: home } });
	const logs: string[] = [];
	const spy = spyOn(console, "log").mockImplementation(
		(line: string) => void logs.push(line),
	);
	return { paths, logs, restore: () => spy.mockRestore() };
}

const handleFor = (
	port: number,
	pid: number,
	instanceId = "abc",
): DaemonHandle => ({
	pid,
	port,
	instanceId,
	versions: { package: "9.9.9", protocol: CHAT_PROTOCOL_VERSION },
});

const alive = () => {};
const dead = () => {
	throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
};

describe("resolveLiveDaemon", () => {
	it("reports no live daemon when there is no pid file", async () => {
		const { paths, logs, restore } = setup();
		expect(await resolveLiveDaemon(paths)).toBeUndefined();
		restore();
		expect(logs).toEqual(["dg daemon: no live daemon"]);
	});

	it("removes the pid file of a dead pid and says so", async () => {
		const { paths, logs, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 424242));
		expect(await resolveLiveDaemon(paths, dead)).toBeUndefined();
		restore();
		expect(logs).toEqual([
			"dg daemon: no live daemon (stale pid file removed)",
		]);
		expect(existsSync(paths.pidPath)).toBe(false);
	});

	it("keeps the pid file and flags the handle when the pid is alive but healthz does not answer", async () => {
		const { paths, logs, restore } = setup();
		const handle = handleFor(1, 424242);
		writePidFileAtomic(paths, handle);
		expect(await resolveLiveDaemon(paths, alive)).toEqual({
			handle,
			live: false,
		});
		restore();
		expect(logs).toEqual([]);
		expect(readPidFile(paths)).toEqual(handle);
	});

	it("returns a live handle when healthz answers with the recorded instance id", async () => {
		const { paths, restore } = setup();
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => Response.json({ instanceId: "abc" }),
		});
		const handle = handleFor(server.port as number, 424242);
		writePidFileAtomic(paths, handle);
		try {
			expect(await resolveLiveDaemon(paths, alive)).toEqual({
				handle,
				live: true,
			});
		} finally {
			restore();
			server.stop(true);
		}
	});
});

describe("isDaemonLive", () => {
	it("does not follow a /healthz redirect to a server that names the instance", async () => {
		const target = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => Response.json({ instanceId: "abc" }),
		});
		const listener = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (request) =>
				Response.redirect(`http://127.0.0.1:${target.port}${new URL(request.url).pathname}`, 307),
		});
		try {
			const handle = handleFor(listener.port as number, process.pid);
			expect(await isDaemonLive(handle)).toBe(false);
			const { paths, restore } = setup();
			restore();
			writePidFileAtomic(paths, handle);
			expect(await findLiveDaemon(paths)).toBeUndefined();
		} finally {
			listener.stop(true);
			target.stop(true);
		}
	});
});

describe("findLiveDaemon", () => {
	it.each([
		[0, false],
		[1, true],
	])("with process id %p in the pid file finds a daemon: %p", async (pid, found) => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => Response.json({ instanceId: "abc" }),
		});
		const { paths, restore } = setup();
		try {
			writePidFileAtomic(paths, handleFor(server.port as number, pid));
			expect((await findLiveDaemon(paths)) !== undefined).toBe(found);
		} finally {
			restore();
			server.stop(true);
		}
	});
});

describe("removePidFileOwnedBy", () => {
	it("removes the file of the owner", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 11, "mine"));
		removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" });
		expect(existsSync(paths.pidPath)).toBe(false);
		restore();
	});

	it("keeps a file that another daemon wrote", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 22, "other"));
		removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" });
		expect(readPidFile(paths)?.pid).toBe(22);
		restore();
	});

	it("keeps a file with the same pid and another instance id", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 11, "other"));
		removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" });
		expect(readPidFile(paths)?.instanceId).toBe("other");
		restore();
	});

	it("keeps a file a new daemon writes while the owner file is removed", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 11, "mine"));
		removePidFileOwnedBy(
			paths,
			{ pid: 11, instanceId: "mine" },
			{ afterRename: () => writePidFileAtomic(paths, handleFor(2, 33, "newer")) },
		);
		expect(readPidFile(paths)?.instanceId).toBe("newer");
		expect(readdirSync(dirname(paths.pidPath))).toEqual(["daemon.pid"]);
		restore();
	});

	it("never moves a foreign file", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 22, "other"));
		let renamed = false;
		removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" }, { afterRename: () => (renamed = true) });
		expect(renamed).toBe(false);
		expect(readPidFile(paths)?.instanceId).toBe("other");
		restore();
	});

	it("restores a foreign file and leaves no temp file behind", () => {
		const { paths, restore } = setup();
		writePidFileAtomic(paths, handleFor(1, 22, "other"));
		removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" });
		expect(readPidFile(paths)?.instanceId).toBe("other");
		expect(readdirSync(dirname(paths.pidPath))).toEqual(["daemon.pid"]);
		restore();
	});

	it("does nothing when no file exists", () => {
		const { paths, restore } = setup();
		expect(() => removePidFileOwnedBy(paths, { pid: 11, instanceId: "mine" })).not.toThrow();
		restore();
	});
});
