import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProcessIdentity, readProcessIdentity } from "@dg/common/node/process-identity";
import { type AutostartDeps, resolveDgPaths, writePidFileAtomic } from "@dg/common/node";
import { stopDaemon } from "../src/commands/stop";
import { daemonIdentity, isDaemonServeArgs, isOurDaemon } from "../src/legacy-daemon-identity";
import { trackChild } from "./utils/child-registry";

const WRITTEN_MS = 1_800_000_000_000;
async function execed(pid: number, ready: (args: readonly string[]) => boolean): Promise<void> {
	const deadline = Date.now() + 8000;
	while (Date.now() < deadline) {
		const identity = readProcessIdentity(pid);
		if (identity.kind === "dead") break;
		if (identity.kind === "found" && ready(identity.args)) return;
		await Bun.sleep(10);
	}
	throw new Error(`process ${pid} never showed the expected command line`);
}

const found = (args: string[], startMs: number): ProcessIdentity => ({ kind: "found", args, startMs });

describe("isDaemonServeArgs", () => {
	test.each([
		[["/usr/bin/bun", "/home/u/.dg/lib/current/dg.js", "dg-daemon", "__serve"]],
		[["/usr/bin/bun", "/repo/pkg/dg-daemon/src/index.ts", "__serve"]],
		[["/home/u/bin/dg-daemon", "__serve"]],
		[["C:\\dg\\dg-daemon.exe", "__serve"]],
		[["/usr/bin/bun", "/home/u/.dg/lib/current/dg.js", "dg-daemon", "serve"]],
		[["/home/u/bin/dg-daemon", "serve"]],
		[["/home/u/.local/bin/dg", "daemon", "serve"]],
		[["dg", "daemon", "serve"]],
		[["C:\\dg\\dg.exe", "daemon", "serve"]],
		[["/opt/dg/dg.exe", "daemon", "serve"]],
	])("accepts %j", (args) => {
		expect(isDaemonServeArgs(args)).toBe(true);
	});

	test.each([
		[["sleep", "300"]],
		[["/usr/bin/bun", "/repo/pkg/dg-daemon/src/index.ts", "status"]],
		[["/usr/bin/node", "server.js", "__serve"]],
		[["/usr/bin/vim", "notes-dg-daemon.txt", "__serve"]],
		[["/usr/bin/node", "server.js", "serve"]],
		[["/home/u/bin/dg", "daemon", "status"]],
		[["/home/u/bin/dg", "serve"]],
		[["/home/u/bin/dg", "serve", "daemon"]],
		[["/home/u/bin/not-dg", "daemon", "serve"]],
		[["/usr/bin/vim", "dg", "notes", "daemon", "serve"]],
	])("rejects %j", (args) => {
		expect(isDaemonServeArgs(args)).toBe(false);
	});
});

describe("daemonIdentity", () => {
	const serve = ["bun", "dg.js", "dg-daemon", "__serve"];

	test("is ours when the start is before the pid file write", () => {
		expect(daemonIdentity(found(serve, WRITTEN_MS - 5000), WRITTEN_MS)).toBe("ours");
	});

	test("is ours when the start is within the slack after the pid file write", () => {
		expect(daemonIdentity(found(serve, WRITTEN_MS + 1500), WRITTEN_MS)).toBe("ours");
	});

	test("is foreign when the process started well after the pid file write", () => {
		expect(daemonIdentity(found(serve, WRITTEN_MS + 60_000), WRITTEN_MS)).toBe("foreign");
	});

	test("is foreign for a command line that is not a daemon serve", () => {
		expect(daemonIdentity(found(["sleep", "300"], WRITTEN_MS - 5000), WRITTEN_MS)).toBe("foreign");
	});

	test("is foreign for a dead process and unknown when the lookup fails", () => {
		expect(daemonIdentity({ kind: "dead" }, WRITTEN_MS)).toBe("foreign");
		expect(daemonIdentity({ kind: "unknown" }, WRITTEN_MS)).toBe("unknown");
	});

	test("is unknown when the pid file time is unreadable", () => {
		expect(daemonIdentity(found(serve, WRITTEN_MS), undefined)).toBe("unknown");
	});
});

describe("daemonIdentity of a native daemon", () => {
	test("is ours for a dg daemon serve command line that started before the pid file write", () => {
		expect(daemonIdentity(found(["/home/u/.local/bin/dg", "daemon", "serve"], WRITTEN_MS - 5000), WRITTEN_MS)).toBe("ours");
		expect(daemonIdentity(found(["C:\\dg\\dg.exe", "daemon", "serve"], WRITTEN_MS - 5000), WRITTEN_MS)).toBe("ours");
	});

	test("is foreign for a dg daemon serve process that started well after the pid file write", () => {
		expect(daemonIdentity(found(["/home/u/.local/bin/dg", "daemon", "serve"], WRITTEN_MS + 60_000), WRITTEN_MS)).toBe("foreign");
	});
});

describe("isOurDaemon", () => {
	test("is ours for a live process whose command line is dg daemon serve", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-daemon-identity-native-"));
		const program = join(dir, "dg");
		writeFileSync(program, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
		const pidFile = join(dir, "daemon.pid");
		writeFileSync(pidFile, "{}");
		const child = Bun.spawn([program, "daemon", "serve"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
		try {
			await execed(child.pid, isDaemonServeArgs);
			utimesSync(pidFile, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
			expect(isOurDaemon(child.pid, pidFile)).toBe("ours");
		} finally {
			child.kill("SIGKILL");
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("is foreign for the test's own child, which is not a daemon serve", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-daemon-identity-"));
		const child = Bun.spawn(["sleep", "300"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
		try {
			const pidFile = join(dir, "daemon.pid");
			writeFileSync(pidFile, "{}");
			utimesSync(pidFile, new Date(), new Date());
			await execed(child.pid, (args) => args.includes("sleep"));
			expect(isOurDaemon(child.pid, pidFile)).toBe("foreign");
		} finally {
			child.kill("SIGKILL");
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("dg daemon stop --force on a native daemon that does not answer", () => {
	test("ends the process whose command line is dg daemon serve and removes its pid file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-daemon-stop-native-"));
		const program = join(dir, "dg");
		writeFileSync(program, "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
		const paths = resolveDgPaths({ env: { DG_HOME: join(dir, "home") } });
		const child = trackChild(Bun.spawn([program, "daemon", "serve"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }));
		const inert: AutostartDeps = {
			platform: "linux",
			homeDir: join(dir, "user"),
			env: {},
			uid: 1000,
			writeFile: () => {},
			removeFile: () => {},
			fileExists: () => false,
			run: async () => ({ code: 0, stdout: "", stderr: "" }),
		};
		try {
			await execed(child.pid, isDaemonServeArgs);
			writePidFileAtomic(paths, {
				pid: child.pid,
				port: 1,
				instanceId: "native-silent",
				versions: { package: "9.9.9", protocol: 1 },
			});

			await expect(stopDaemon(paths, { force: true }, { autostart: inert, waitMs: 5000 })).rejects.toThrow(
				"could not list the jobs (the daemon does not answer)",
			);
			await child.exited;

			expect(() => process.kill(child.pid, 0)).toThrow();
			expect(existsSync(paths.pidPath)).toBe(false);
		} finally {
			child.kill("SIGKILL");
			rmSync(dir, { recursive: true, force: true });
		}
	}, 20_000);
});
