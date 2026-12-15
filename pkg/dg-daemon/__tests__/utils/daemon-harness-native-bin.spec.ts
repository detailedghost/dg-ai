import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import { runCli } from "../commands/service-cli-helpers";
import { runCliWithoutDgHome } from "../commands/job-cli-helpers";
import {
	cleanupDgHome,
	cliInvocation,
	ENTRY,
	freshDgHome,
	nativeTestBin,
	removeScratchDirs,
	runDaemonCommand,
	runStatus,
} from "./daemon-harness";

const saved = {
	bin: process.env.DG_DAEMON_TEST_BIN,
	log: process.env.DG_DAEMON_TEST_BIN_LOG,
};
let scratch: string;

function restore(name: "DG_DAEMON_TEST_BIN" | "DG_DAEMON_TEST_BIN_LOG", value: string | undefined) {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

function fakeBin(): string {
	const path = join(scratch, "fake-dg");
	writeFileSync(
		path,
		'#!/bin/sh\nprintf "args=%s\\nnative=%s\\nport=%s\\n" "$*" "$DG_DAEMON_NATIVE" "$DG_PORT"\n',
	);
	chmodSync(path, 0o755);
	return path;
}

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "dg-harness-bin-"));
	delete process.env.DG_DAEMON_TEST_BIN;
	delete process.env.DG_DAEMON_TEST_BIN_LOG;
});

afterEach(() => {
	restore("DG_DAEMON_TEST_BIN", saved.bin);
	restore("DG_DAEMON_TEST_BIN_LOG", saved.log);
	rmSync(scratch, { recursive: true, force: true });
	removeScratchDirs();
});

describe("nativeTestBin", () => {
	it("is undefined when DG_DAEMON_TEST_BIN is unset", () => {
		expect(nativeTestBin()).toBeUndefined();
	});

	it("is undefined when DG_DAEMON_TEST_BIN is empty", () => {
		process.env.DG_DAEMON_TEST_BIN = "";

		expect(nativeTestBin()).toBeUndefined();
	});

	it("is the value of DG_DAEMON_TEST_BIN when set", () => {
		process.env.DG_DAEMON_TEST_BIN = "/some/dg";

		expect(nativeTestBin()).toBe("/some/dg");
	});
});

describe("daemon command runners with DG_DAEMON_TEST_BIN set", () => {
	it("runs <bin> daemon <args> with DG_DAEMON_NATIVE=1 for a daemon command", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const dgHome = freshDgHome();
		try {
			const result = await runDaemonCommand(dgHome, "serve", "--probe");

			expect(result.exitCode).toBe(0);
			expect(result.stdout).toContain("args=daemon serve --probe\n");
			expect(result.stdout).toContain("native=1\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("runs <bin> daemon status with DG_DAEMON_NATIVE=1 for the status runner", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const dgHome = freshDgHome();
		try {
			const result = await runStatus(dgHome);

			expect(result.stdout).toContain("args=daemon status\n");
			expect(result.stdout).toContain("native=1\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("appends one line per command to DG_DAEMON_TEST_BIN_LOG", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const log = join(scratch, "calls.log");
		process.env.DG_DAEMON_TEST_BIN_LOG = log;
		const dgHome = freshDgHome();
		try {
			await runDaemonCommand(dgHome, "stop");
			await runStatus(dgHome);

			expect(readFileSync(log, "utf8")).toBe("stop\nstatus\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});
});

describe("runCli and runCliWithoutDgHome with DG_DAEMON_TEST_BIN set", () => {
	it("runs <bin> daemon <args> with DG_DAEMON_NATIVE=1 and the given port", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const dgHome = freshDgHome();
		try {
			const result = await runCli(dgHome, ["job", "list"], { port: 4321 });

			expect(result.code).toBe(0);
			expect(result.stdout).toContain("args=daemon job list\n");
			expect(result.stdout).toContain("native=1\n");
			expect(result.stdout).toContain("port=4321\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("stamps the home so the native verbs run natively", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const dgHome = freshDgHome();
		try {
			await runCli(dgHome, ["job", "list"]);

			expect(existsSync(join(resolveDgPaths({ env: { DG_HOME: dgHome } }).daemonDir, "native-prestart.json"))).toBe(true);
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("appends the call to DG_DAEMON_TEST_BIN_LOG", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const log = join(scratch, "calls.log");
		process.env.DG_DAEMON_TEST_BIN_LOG = log;
		const dgHome = freshDgHome();
		try {
			await runCli(dgHome, ["job", "status", "x"]);

			expect(readFileSync(log, "utf8")).toBe("job status x\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("runs the bare-home call through the native bin with DG_HOME removed", async () => {
		process.env.DG_DAEMON_TEST_BIN = fakeBin();
		const dgHome = freshDgHome();
		try {
			const result = await runCliWithoutDgHome(["job", "list"], dgHome);

			expect(result.stdout).toContain("args=daemon job list\n");
			expect(result.stdout).toContain("native=1\n");
		} finally {
			cleanupDgHome(dgHome);
		}
	});
});

describe("runCli with DG_DAEMON_TEST_BIN unset", () => {
	it("spawns the Bun entry, not a native bin", async () => {
		const dgHome = freshDgHome();
		try {
			const result = await runCli(dgHome, ["no-such-verb"]);

			expect(result.stdout + result.stderr).not.toContain("args=");
			expect(result.code).not.toBe(0);
		} finally {
			cleanupDgHome(dgHome);
		}
	});
});

describe("daemon command runners with DG_DAEMON_TEST_BIN unset", () => {
	it("does not set DG_DAEMON_NATIVE in the child environment of a daemon command", async () => {
		const dgHome = freshDgHome();
		try {
			const result = await runDaemonCommand(dgHome, "no-such-verb");

			expect(result.stdout + result.stderr).not.toContain("args=");
		} finally {
			cleanupDgHome(dgHome);
		}
	});
});

describe("cliInvocation", () => {
	it("builds [bin, daemon, ...args] and DG_DAEMON_NATIVE=1 when DG_DAEMON_TEST_BIN is set", () => {
		process.env.DG_DAEMON_TEST_BIN = "/some/dg";
		const dgHome = freshDgHome();
		try {
			const { argv, env } = cliInvocation(dgHome, ["job", "add", "--name", "x"], 4321);

			expect(argv).toEqual(["/some/dg", "daemon", "job", "add", "--name", "x"]);
			expect(env.DG_DAEMON_NATIVE).toBe("1");
			expect(env.DG_PORT).toBe("4321");
		} finally {
			cleanupDgHome(dgHome);
		}
	});

	it("builds the Bun entry argv and no DG_DAEMON_NATIVE when DG_DAEMON_TEST_BIN is unset", () => {
		const inherited = process.env.DG_DAEMON_NATIVE;
		delete process.env.DG_DAEMON_NATIVE;
		const dgHome = freshDgHome();
		try {
			const { argv, env } = cliInvocation(dgHome, ["job", "add", "--name", "x"]);

			expect(argv).toEqual([process.execPath, ENTRY, "job", "add", "--name", "x"]);
			expect(env.DG_DAEMON_NATIVE).toBeUndefined();
		} finally {
			if (inherited !== undefined) process.env.DG_DAEMON_NATIVE = inherited;
			cleanupDgHome(dgHome);
		}
	});
});
