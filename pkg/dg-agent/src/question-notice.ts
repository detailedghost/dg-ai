import { type CliNoticeClaimResult, isRecord } from "@dg/common";
import type { CliClient, DesktopNotice } from "@dg/common/node";
import type { AutomaticNoticeSeams } from "@dg/common/node/notice-switch";

const CLAIM_TIMEOUT_MS = 2_000;

const QUESTION: DesktopNotice = { title: "dg chat", body: "An agent waits for your answer in the chat page." };

type ClaimAnswer = CliNoticeClaimResult | { type: "error" };

function isClaimAnswer(value: unknown): value is ClaimAnswer {
	if (!isRecord(value)) return false;
	return value.type === "error" || (value.type === "cli-notice-claim-result" && typeof value.notify === "boolean");
}

/** Shows one notice for the question of this session when the daemon sees no visible chat page. Never fails the command. */
export async function showQuestionNotice(
	client: Pick<CliClient, "request" | "send">,
	seams: AutomaticNoticeSeams = {},
): Promise<void> {
	try {
		const answer = await client.request({ type: "cli-notice-claim" }, isClaimAnswer, CLAIM_TIMEOUT_MS);
		if (answer.type === "error" || !answer.notify) return;
		const { sendAutomaticNotice } = await import("@dg/common/node/notice-switch");
		if ((await sendAutomaticNotice(QUESTION, seams)) !== "sent") client.send({ type: "cli-notice-release" });
	} catch {
		return;
	}
}
