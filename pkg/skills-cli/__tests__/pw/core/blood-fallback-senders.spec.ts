import { describe, expect, test } from "bun:test";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
import type { Leave } from "../../../src/pw/core/blood-fallback";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { forward, notOpenMessage } from "../../../src/pw/core/client";
import { launch, runRemote } from "../../../src/pw/core/launch";
import { socketPathFor } from "../../../src/pw/core/registry";
import { restoreState } from "../../../src/pw/core/state-restore";
import type { DaemonRequest, DaemonResult } from "../../../src/pw/core/socket";
import {
	argsFor,
	clientEnv,
	startFakeDaemon,
	useTempEnv,
	useTempScratch,
} from "../../../src/pw/test-support";

useTempScratch();
useTempEnv("AI_STATE_DIR");

const MARKED: DaemonResult = { text: "blood text", exitCode: 1, fallback: { reason: "the page script failed", address: "http://127.0.0.1:1/a" } };

function leaving(result: DaemonResult) {
	const seen: { target: unknown; request: DaemonRequest; reply: DaemonResult }[] = [];
	const leave: Leave = async (target, request, reply) => {
		seen.push({ target, request, reply });
		return result;
	};
	return { leave, seen };
}

describe("senders of a marked reply", () => {
	test("forward hands the marked reply to leave one time and prints the reply that leave returns", async () => {
		const daemon = await startFakeDaemon("main", {}, () => MARKED);
		const env = clientEnv();
		const { leave, seen } = leaving({ text: "chromium text", exitCode: 0 });
		const parsed = { ...argsFor(snapshotSpec), session: "main" };
		const code = await forward(parsed, "run", ["snapshot"], env, leave);
		daemon.dispose();
		expect(code).toBe(0);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.reply).toEqual(MARKED);
		expect((seen[0]?.target as { name: string }).name).toBe("main");
		expect((seen[0]?.request as { params: { argv: string[] } }).params.argv).toEqual(["snapshot"]);
		expect(env.stdout).toEqual(["chromium text"]);
		expect(env.stderr).toEqual([]);
	});

	test("forward prints a failed reply of leave on stderr and returns its exit code", async () => {
		const daemon = await startFakeDaemon("main", {}, () => MARKED);
		const env = clientEnv();
		const { leave } = leaving({ text: "chromium failed", exitCode: 1 });
		const code = await forward({ ...argsFor(snapshotSpec), session: "main" }, "run", ["snapshot"], env, leave);
		daemon.dispose();
		expect(code).toBe(1);
		expect(env.stderr).toEqual(["chromium failed"]);
		expect(env.stdout).toEqual([]);
	});

	test("forward for a session whose process ended prints the not-open text, calls no leave and starts no browser", async () => {
		const daemon = await startFakeDaemon("main", {}, () => MARKED);
		daemon.dispose();
		const { leave, seen } = leaving({ text: "x", exitCode: 0 });
		const env = clientEnv();
		const code = await forward({ ...argsFor(snapshotSpec), session: "main" }, "run", ["snapshot"], env, leave);
		expect(code).toBe(1);
		expect(seen).toEqual([]);
		expect(env.stderr).toEqual([notOpenMessage("main")]);
	});

	test("forward for a session with no record prints the not-open text and calls no leave", async () => {
		const { leave, seen } = leaving({ text: "x", exitCode: 0 });
		const env = clientEnv();
		const code = await forward({ ...argsFor(snapshotSpec), session: "gone" }, "run", ["snapshot"], env, leave);
		expect(code).toBe(1);
		expect(seen).toEqual([]);
		expect(env.stderr).toEqual([notOpenMessage("gone")]);
	});

	test("forward does not call leave for a reply with no fallback member", async () => {
		const daemon = await startFakeDaemon("main", {}, () => ({ text: "fine", exitCode: 0 }));
		const { leave, seen } = leaving({ text: "x", exitCode: 0 });
		const env = clientEnv();
		await forward({ ...argsFor(snapshotSpec), session: "main" }, "run", ["snapshot"], env, leave);
		daemon.dispose();
		expect(seen).toEqual([]);
		expect(env.stdout).toEqual(["fine"]);
	});

	test("runRemote hands the marked goto reply to leave one time", async () => {
		const daemon = await startFakeDaemon("main@0123abcd", {}, () => ({ ...MARKED, fallback: { reason: "the site answered 403" } }));
		const env = clientEnv();
		const { leave, seen } = leaving({ text: "chromium goto", exitCode: 0 });
		const code = await runRemote(daemon.record, ["goto", "http://127.0.0.1:1/"], env, leave);
		daemon.dispose();
		expect(code).toBe(0);
		expect(seen).toHaveLength(1);
		expect(env.stdout).toEqual(["chromium goto"]);
	});

	test("restoreState hands the state-load reply to leave and prints only the Loaded message on exit code 0", async () => {
		const daemon = await startFakeDaemon("main@0123abcd", { scratch: true }, () => MARKED);
		const env = clientEnv();
		const { leave, seen } = leaving({ text: "chromium loaded", exitCode: 0 });
		const code = await restoreState(daemon.record, "login", { cookies: [{}] as never, origins: [] }, env, leave);
		daemon.dispose();
		expect(code).toBe(0);
		const argv = (seen[0]?.request as { params: { argv: string[] } }).params.argv;
		expect(argv[0]).toBe("state-load");
		expect(argv[1]).toContain("login");
		expect(env.stdout).toEqual(["Loaded 1 cookies, 0 origins into session 'main'."]);
		expect(env.stderr).toEqual([]);
	});

	test("restoreState prints the leave text on stderr and returns 1 on exit code 1", async () => {
		const daemon = await startFakeDaemon("main@0123abcd", { scratch: true }, () => MARKED);
		const env = clientEnv();
		const { leave } = leaving({ text: "chromium failed", exitCode: 1 });
		const code = await restoreState(daemon.record, "login", { cookies: [], origins: [] }, env, leave);
		daemon.dispose();
		expect(code).toBe(1);
		expect(env.stderr).toEqual(["chromium failed"]);
		expect(env.stdout).toEqual([]);
	});
});

describe("launch of a picked Blood session", () => {
	const KEY = "main@0123abcd";
	const bloodSpec = (extra: Partial<LaunchSpec> = {}): LaunchSpec => ({
		name: "main",
		key: KEY,
		socketPath: socketPathFor(KEY),
		cwd: "/work",
		outputDir: "/tmp/out",
		mode: "local",
		browser: "blood",
		headless: true,
		scratch: true,
		codegen: false,
		profileDir: null,
		...extra,
	});

	test("a failed Blood start makes one Chromium start and runs the goto of the open one time", async () => {
		const requests: DaemonRequest[] = [];
		let daemon: Awaited<ReturnType<typeof startFakeDaemon>> | undefined;
		const started: LaunchSpec[] = [];
		const env = clientEnv();
		const code = await launch(bloodSpec({ fallback: true }), "http://127.0.0.1:1/", env, undefined, {
			startDaemon: async (spec) => {
				started.push(spec);
				if (started.length === 1) throw new Error("Blood Browser start check failed: boom");
				daemon = await startFakeDaemon(KEY, {}, (request) => (requests.push(request), { text: "page text", exitCode: 0 }));
				return 4242;
			},
			pickLaunch: () => ({ executablePath: "/dl/chromium/chrome" }),
		});
		daemon?.dispose();
		expect(code).toBe(0);
		expect(started).toHaveLength(2);
		expect(started[1]?.browser).toBe("chromium");
		expect("fallback" in (started[1] as object)).toBe(false);
		expect(env.stdout).toEqual(["### Browser `main` opened with pid 4242.", "page text"]);
		expect(env.stderr).toEqual([
			"- Browser: chromium. Blood Browser did not start (Blood Browser start check failed: boom), so dg opened this session in Chromium.",
		]);
		expect(requests.filter((request) => request.method === "run")).toHaveLength(1);
	});

	test("the notice cuts the detail at 120 characters", async () => {
		let daemon: Awaited<ReturnType<typeof startFakeDaemon>> | undefined;
		const env = clientEnv();
		let count = 0;
		await launch(bloodSpec({ fallback: true }), undefined, env, undefined, {
			startDaemon: async () => {
				if ((count += 1) === 1) throw new Error(`${"x".repeat(200)}\nsecond line`);
				daemon = await startFakeDaemon(KEY, {}, () => ({ text: "", exitCode: 0 }));
				return 1;
			},
			pickLaunch: () => ({ channel: "chrome" }),
		});
		daemon?.dispose();
		expect(env.stderr[0]).toBe(`- Browser: chromium. Blood Browser did not start (${"x".repeat(120)}), so dg opened this session in Chromium.`);
	});

	test("a Blood spec without fallback prints the error as the base does and starts once", async () => {
		const env = clientEnv();
		let count = 0;
		const code = await launch(bloodSpec(), "http://127.0.0.1:1/", env, undefined, {
			startDaemon: async () => {
				count += 1;
				throw new Error("Blood Browser start check failed: boom");
			},
			pickLaunch: () => ({ channel: "chrome" }),
		});
		expect(code).toBe(1);
		expect(count).toBe(1);
		expect(env.stderr).toEqual(["### Error\nBlood Browser start check failed: boom"]);
	});

	test("with no Chromium the Blood start error prints and the exit code is 1", async () => {
		const env = clientEnv();
		let count = 0;
		const { BrowserMissingError } = await import("../../../src/pw/core/browser");
		const code = await launch(bloodSpec({ fallback: true }), undefined, env, undefined, {
			startDaemon: async () => {
				count += 1;
				throw new Error("Blood Browser start check failed: boom");
			},
			pickLaunch: () => {
				throw new BrowserMissingError([]);
			},
		});
		expect(code).toBe(1);
		expect(count).toBe(1);
		expect(env.stderr).toEqual(["### Error\nBlood Browser start check failed: boom"]);
	});
});
