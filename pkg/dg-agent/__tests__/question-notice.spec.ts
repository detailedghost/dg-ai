import { describe, expect, it } from "bun:test";
import type { CliClient, DesktopNotice, NoticeResult } from "@dg/common/node";
import { showQuestionNotice } from "../src/question-notice";

function client(answer: () => Promise<unknown>, frames: unknown[] = []): Pick<CliClient, "request" | "send"> {
	return {
		send: (frame) => void frames.push(frame),
		request: (async (_frame: unknown, accept: (value: unknown) => boolean) => {
			const value = await answer();
			if (!accept(value)) throw new Error("dg daemon did not answer the CLI request");
			return value;
		}) as CliClient["request"],
	};
}

async function noticesFor(answer: () => Promise<unknown>): Promise<DesktopNotice[]> {
	const sent: DesktopNotice[] = [];
	await showQuestionNotice(client(answer), {
		env: { DG_HOME: "/nonexistent-dg-home" },
		send: async (notice) => {
			sent.push(notice);
			return "sent";
		},
	});
	return sent;
}

describe("showQuestionNotice", () => {
	it("shows the fixed text when the daemon asks for a notice", async () => {
		expect(await noticesFor(async () => ({ type: "cli-notice-claim-result", notify: true }))).toEqual([
			{ title: "dg chat", body: "An agent waits for your answer in the chat page." },
		]);
	});

	it.each([
		["sent", []],
		["failed", [{ type: "cli-notice-release" }]],
		["off", [{ type: "cli-notice-release" }]],
	] as const)("gives the claim back only when no notice was shown: %s", async (result: NoticeResult, released) => {
		const frames: unknown[] = [];

		await showQuestionNotice(client(async () => ({ type: "cli-notice-claim-result", notify: true }), frames), {
			env: { DG_HOME: "/nonexistent-dg-home" },
			send: async () => result,
		});

		expect(frames).toEqual([...released]);
	});

	it.each([
		["sees a visible page", async () => ({ type: "cli-notice-claim-result", notify: false })],
		["is older and answers with an error", async () => ({ type: "error", message: "unknown frame" })],
		["gives a broken answer", async () => ({ type: "cli-notice-claim-result", notify: "yes" })],
		["does not answer", async () => Promise.reject(new Error("no answer"))],
	] as const)("shows nothing and does not fail when the daemon %s", async (_name, answer) => {
		expect(await noticesFor(answer)).toEqual([]);
	});
});
