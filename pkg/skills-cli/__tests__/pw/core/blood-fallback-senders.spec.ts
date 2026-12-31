import { describe, expect, test } from "bun:test";
import snapshotSpec from "../../../src/pw/commands/snapshot/spec";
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

const MOVED: DaemonResult = { text: "chromium text", exitCode: 0, notice: "the notice" };

describe("senders print the notice of the daemon on stderr", () => {
	const main = { ...argsFor(snapshotSpec), session: "main" };

	test("forward prints the notice, then the text on stdout or stderr by its exit code", async () => {
		for (const exitCode of [0, 1]) {
			const daemon = await startFakeDaemon("main", {}, () => ({ ...MOVED, exitCode }));
			const env = clientEnv();
			expect(await forward(main, "run", ["snapshot"], env)).toBe(exitCode);
			daemon.dispose();
			expect(env.stdout).toEqual(exitCode === 0 ? ["chromium text"] : []);
			expect(env.stderr).toEqual(exitCode === 0 ? ["the notice"] : ["the notice", "chromium text"]);
		}
	});

	test("forward for a session whose process ended prints the not-open text", async () => {
		const daemon = await startFakeDaemon("main");
		daemon.dispose();
		const env = clientEnv();
		expect(await forward(main, "run", ["snapshot"], env)).toBe(1);
		expect(env.stderr).toEqual([notOpenMessage("main")]);
	});

	test("runRemote prints the notice and the text", async () => {
		const daemon = await startFakeDaemon("main@0123abcd", {}, () => MOVED);
		const env = clientEnv();
		expect(await runRemote(daemon.record, ["goto", "http://127.0.0.1:1/"], env)).toBe(0);
		daemon.dispose();
		expect([env.stdout, env.stderr]).toEqual([["chromium text"], ["the notice"]]);
	});

	test("restoreState prints the notice and only the Loaded message", async () => {
		const daemon = await startFakeDaemon("main@0123abcd", { scratch: true }, () => ({ ...MOVED, text: "Loaded 2 cookies, 1 origins with localStorage." }));
		const env = clientEnv();
		expect(await restoreState(daemon.record, "login", env)).toBe(0);
		daemon.dispose();
		expect([env.stdout, env.stderr]).toEqual([["Loaded 2 cookies, 1 origins into session 'main'."], ["the notice"]]);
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
