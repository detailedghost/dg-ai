import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CHAT_PROTOCOL_VERSION, validateChatFrame } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import {
	startWithSession as bootDaemonSession,
	cleanupDgHome,
	killDaemonByPidFile,
	sendConnectHandshake,
	waitForOpen,
	wsExtensionSocket,
} from "@dg/dg-daemon/test-harness";
import { fakeNoticeTool } from "../../dg-daemon/__tests__/utils/fake-notice-tool";
import { nextFrameOfType, nextParsedMessage, runCli } from "./cli-wire";

let dgHome: string;

afterEach(() => {
	killDaemonByPidFile(dgHome);
	cleanupDgHome(dgHome);
});

async function startWithSession() {
	const started = await bootDaemonSession();
	dgHome = started.dgHome;
	return started;
}

describe("dg daemon send", () => {
	it("delivers an agent-message frame that validateChatFrame accepts, to a listening page", async () => {
		const { port, bootstrap } = await startWithSession();
		const page = wsExtensionSocket(port);
		await waitForOpen(page);
		sendConnectHandshake(page, bootstrap, CHAT_PROTOCOL_VERSION);
		await nextParsedMessage(page);

		const cliDone = runCli(dgHome, port, [
			"send",
			"--session",
			bootstrap.sessionId,
			"the agent's whole reply",
		]);
		const frame = await nextFrameOfType(page, "agent-message");
		await cliDone;
		page.close();

		const validated = validateChatFrame(frame);
		expect(validated.type).toBe("agent-message");
		expect((validated as { body: string }).body).toBe(
			"the agent's whole reply",
		);
		expect(validated.sessionId).toBe(bootstrap.sessionId);
	});
});

describe("dg daemon progress", () => {
	it("delivers a progress frame carrying the explicit state, accepted by validateChatFrame", async () => {
		const { port, bootstrap } = await startWithSession();
		const page = wsExtensionSocket(port);
		await waitForOpen(page);
		sendConnectHandshake(page, bootstrap, CHAT_PROTOCOL_VERSION);
		await nextParsedMessage(page);

		const cliDone = runCli(dgHome, port, [
			"progress",
			"--session",
			bootstrap.sessionId,
			"--state",
			"awaiting-input",
		]);
		const frame = await nextFrameOfType(page, "progress");
		await cliDone;
		page.close();

		const validated = validateChatFrame(frame);
		expect(validated.type).toBe("progress");
		expect((validated as { state: string }).state).toBe("awaiting-input");
	});

	const progress = (state: string, bootstrap: { sessionId: string }, port: number, env: Record<string, string>) =>
		runCli(dgHome, port, ["progress", "--session", bootstrap.sessionId, "--state", state], env);

	it("shows one fixed notice for a question that no chat page shows, and none for a repeat", async () => {
		const { port, bootstrap } = await startWithSession();
		const tool = fakeNoticeTool(dgHome);
		await runCli(dgHome, port, ["send", "--session", bootstrap.sessionId, "the private question"], tool.env);

		await progress("running", bootstrap, port, tool.env);
		expect(tool.count()).toBe(0);
		const first = await progress("awaiting-input", bootstrap, port, tool.env);
		const again = await progress("awaiting-input", bootstrap, port, tool.env);

		expect([first.exitCode, again.exitCode]).toEqual([0, 0]);
		expect(first.stdout).toBe("");
		expect(tool.count()).toBe(1);
		expect(tool.text()).not.toContain("private question");
		expect(tool.text()).not.toContain(bootstrap.token);
	});

	it("shows no notice while the off switch is set", async () => {
		const { port, bootstrap } = await startWithSession();
		const tool = fakeNoticeTool(dgHome);
		const { configTomlPath } = resolveDgPaths({ env: { DG_HOME: dgHome } });
		mkdirSync(dirname(configTomlPath), { recursive: true });
		writeFileSync(configTomlPath, "[plugins.notify.settings]\nenabled = false\n");

		const result = await progress("awaiting-input", bootstrap, port, tool.env);

		expect(result.exitCode).toBe(0);
		expect(tool.count()).toBe(0);
	});

	it("rejects an unrecognized --state value before ever reaching the daemon", async () => {
		const { port, bootstrap } = await startWithSession();

		const result = await runCli(dgHome, port, [
			"progress",
			"--session",
			bootstrap.sessionId,
			"--state",
			"not-a-real-state",
		]);

		expect(result.exitCode).not.toBe(0);
	});
});
