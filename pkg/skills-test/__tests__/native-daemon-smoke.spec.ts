import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
	checkDaemonImage,
	checkHealthz,
	checkPackageVersion,
	checkPidFileGone,
	checkStop,
	readImageName,
} from "../../../scripts/native-daemon-smoke";
import { removeTempDirs } from "./test-support";

afterEach(removeTempDirs);

const RELEASE = "9.8.7";

describe("checkPackageVersion", () => {
	test("passes when versions.package is the release version", () => {
		expect(checkPackageVersion(RELEASE, RELEASE)).toBeNull();
	});

	test.each([["9.8.6"], ["10.8.7"], [""], [undefined], [null], [987]])("fails when versions.package is %p", (actual) => {
		const problem = checkPackageVersion(actual, RELEASE);
		expect(problem).not.toBeNull();
		expect(problem).toContain(RELEASE);
	});
});

describe("checkDaemonImage", () => {
	test.each([["dg"], ["dg.exe"]])("the native step accepts image %p", (image) => {
		expect(checkDaemonImage(image, "native")).toBeNull();
	});

	test.each([["dg-core"], ["dg-core.exe"], ["bun"], ["bun.exe"], [""]])("the native step fails on image %p", (image) => {
		expect(checkDaemonImage(image, "native")).not.toBeNull();
	});

	test.each([["dg-core"], ["dg-core.exe"]])("the DG_DAEMON_NATIVE=0 step accepts image %p", (image) => {
		expect(checkDaemonImage(image, "bun")).toBeNull();
	});

	test.each([["dg"], ["dg.exe"], ["bun"], [""]])("the DG_DAEMON_NATIVE=0 step fails on image %p", (image) => {
		expect(checkDaemonImage(image, "bun")).not.toBeNull();
	});

	test("the failure names the image that ran", () => {
		expect(checkDaemonImage("dg-core", "native")).toContain("dg-core");
		expect(checkDaemonImage("dg", "bun")).toContain("dg");
	});
});

describe("checkDaemonImage on Windows image names", () => {
	test.each([["DG.EXE"], ["Dg.Exe"], ["dg.EXE"]])("the native step accepts image %p in any case", (image) => {
		expect(checkDaemonImage(image, "native")).toBeNull();
	});

	test.each([["DG-CORE.EXE"], ["Dg-Core.exe"]])("the DG_DAEMON_NATIVE=0 step accepts image %p in any case", (image) => {
		expect(checkDaemonImage(image, "bun")).toBeNull();
	});

	test.each([["DG"], ["Dg"]])("fails image %p without .exe in both steps", (image) => {
		expect(checkDaemonImage(image, "native")).not.toBeNull();
		expect(checkDaemonImage(image, "bun")).not.toBeNull();
	});

	test.each([["DG.EXE"], ["Dg.Exe"]])("the DG_DAEMON_NATIVE=0 step fails on image %p", (image) => {
		expect(checkDaemonImage(image, "bun")).not.toBeNull();
	});

	test.each([["DG-CORE.EXE"], ["Dg-Core.Exe"]])("the native step fails on image %p", (image) => {
		expect(checkDaemonImage(image, "native")).not.toBeNull();
	});

	test.each([["DG-CORE"]])("the DG_DAEMON_NATIVE=0 step fails on image %p without .exe", (image) => {
		expect(checkDaemonImage(image, "bun")).not.toBeNull();
	});

	test("the failure names the raw image", () => {
		expect(checkDaemonImage("DG-CORE.EXE", "native")).toContain("DG-CORE.EXE");
	});
});

describe("checkDaemonImage lookalikes", () => {
	test.each([["dg-daemon"], ["dgx"], ["dg.exe.bak"], ["DG.EXE.BAK"], ["xdg"], ["XDG.EXE"]])("fails a lookalike image %p in both steps", (image) => {
		expect(checkDaemonImage(image, "native")).not.toBeNull();
		expect(checkDaemonImage(image, "bun")).not.toBeNull();
	});
});

describe("checkStop", () => {
	test("passes on exit 0", () => {
		expect(checkStop(0)).toBeNull();
	});

	test.each([[1], [78], [127], [137], [143], [null]])("fails on exit %p", (code) => {
		expect(checkStop(code)).not.toBeNull();
	});
});

describe("checkPidFileGone", () => {
	test("passes when the pid file is gone and fails when it is left", () => {
		expect(checkPidFileGone(false)).toBeNull();
		expect(checkPidFileGone(true)).not.toBeNull();
	});
});

describe("checkHealthz", () => {
	test("passes on 200 only", () => {
		expect(checkHealthz(200)).toBeNull();
		for (const status of [0, 204, 404, 500, 503]) expect(checkHealthz(status)).not.toBeNull();
	});
});

describe.skipIf(process.platform !== "linux")("readImageName", () => {
	test("returns the image name of a live process through /proc", async () => {
		const child = Bun.spawn(["cat"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
		try {
			child.stdin.write("ready\n");
			await child.stdin.flush();
			const reader = child.stdout.getReader();
			await reader.read();
			reader.releaseLock();
			expect(readImageName(child.pid)).toBe("cat");
		} finally {
			child.kill();
			await child.exited;
		}
	});
});

describe.skipIf(process.platform !== "linux")("readImageName for a process that is gone", () => {
	test("returns an empty string so the image check fails instead of throwing", async () => {
		const child = Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" });
		await child.exited;
		expect(readImageName(child.pid)).toBe("");
		expect(checkDaemonImage(readImageName(child.pid), "native")).not.toBeNull();
	});
});

describe("native-daemon-smoke.ts as a command", () => {
	test("exits 2 and prints usage when --dg or --version is missing", async () => {
		const script = fileURLToPath(new URL("../../../scripts/native-daemon-smoke.ts", import.meta.url));
		const run = Bun.spawn(["bun", script, "--dg", "/nonexistent/dg"], { stdout: "pipe", stderr: "pipe" });
		const [code, err] = await Promise.all([run.exited, new Response(run.stderr).text()]);
		expect(code).toBe(2);
		expect(err).toContain("usage");
	});
});
