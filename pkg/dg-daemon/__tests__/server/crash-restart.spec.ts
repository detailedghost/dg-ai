import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDgPaths } from "@dg/common/node";
import {
	allocatePort,
	cliInvocation,
	cleanupDgHome,
	freshDgHome,
	killDaemonByPidFile,
	runDaemonCommand,
	spawnServe,
	waitForHealth,
	waitForPidFile,
	waitForValue,
} from "../utils/daemon-harness";
import { fakeNoticeTool } from "../utils/fake-notice-tool";

const QUIET_MS = 700;
let dgHome = "";

afterEach(() => {
	killDaemonByPidFile(dgHome);
	cleanupDgHome(dgHome);
});

async function start(port: number, env: Record<string, string>) {
	const proc = spawnServe(dgHome, port, env);
	await waitForHealth(port, 10_000);
	await waitForPidFile(dgHome);
	return proc;
}

test("a start after SIGKILL shows one notice, and a start after a stop shows none", async () => {
	dgHome = freshDgHome();
	const port = allocatePort();
	const tool = fakeNoticeTool(dgHome);

	const first = await start(port, tool.env);
	first.kill("SIGKILL");
	await first.exited;
	const second = await start(port, tool.env);
	await waitForValue(() => (tool.count() > 0 ? true : undefined), 8_000, "the crash notice");
	second.kill("SIGTERM");
	await second.exited;
	await start(port, tool.env);
	await Bun.sleep(QUIET_MS);

	expect(tool.count()).toBe(1);
}, 40_000);

test("the command of the login unit shows one notice when the daemon does not start again", async () => {
	dgHome = freshDgHome();
	const tool = fakeNoticeTool(dgHome);
	const { argv, env } = cliInvocation(dgHome, ["__crash-notice", "gave-up"], 0, tool.env);

	for (let run = 0; run < 2; run++) expect(await Bun.spawn(argv, { env, stdout: "ignore", stderr: "ignore" }).exited).toBe(0);

	expect(tool.count()).toBe(1);
}, 40_000);

test.each(["the same port", "another port"])("a second daemon on %s that gives up is not a crash of the first", async (where) => {
	dgHome = freshDgHome();
	const port = allocatePort();
	const tool = fakeNoticeTool(dgHome);

	const first = await start(port, tool.env);
	const second = spawnServe(dgHome, where === "the same port" ? port : allocatePort(), tool.env);
	await Promise.race([second.exited, Bun.sleep(5_000)]);
	second.kill("SIGTERM");
	await second.exited;
	first.kill("SIGTERM");
	await first.exited;
	await start(port, tool.env);
	await Bun.sleep(QUIET_MS);

	expect(tool.count()).toBe(0);
}, 40_000);

test("dg daemon stop --force is not a crash", async () => {
	dgHome = freshDgHome();
	const port = allocatePort();
	const tool = fakeNoticeTool(dgHome);

	const first = await start(port, tool.env);
	expect((await runDaemonCommand(dgHome, "stop", "--force")).exitCode).toBe(0);
	await first.exited;
	await start(port, tool.env);
	await Bun.sleep(QUIET_MS);

	expect(tool.count()).toBe(0);
}, 40_000);

test("the off switch hides the crash notice", async () => {
	dgHome = freshDgHome();
	const port = allocatePort();
	const tool = fakeNoticeTool(dgHome);
	const { configTomlPath } = resolveDgPaths({ env: { DG_HOME: dgHome } });
	mkdirSync(dirname(configTomlPath), { recursive: true });
	writeFileSync(configTomlPath, "[plugins.notify.settings]\nenabled = false\n");

	const first = await start(port, tool.env);
	first.kill("SIGKILL");
	await first.exited;
	await start(port, tool.env);
	await Bun.sleep(QUIET_MS);

	expect(tool.count()).toBe(0);
}, 40_000);
