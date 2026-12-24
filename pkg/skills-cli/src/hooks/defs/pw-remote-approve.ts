import { createHash } from "node:crypto";
import { join } from "node:path";
import { writeFileAtomic } from "@dg/common/node";
import { askJson, bashCommand } from "../io";
import { simpleCommands } from "../pr-command";
import type { HookHandler } from "../types";

export type RemoteApproveOutput = "none" | "decision" | "permission";

export const EXACT_FORM_TEXT =
	"Run exactly: dg pw --ext remote-approve <site> <code>, with nothing else in the command.";
export const MARKER_PREFIX = "pw-remote-approve.";

const CODE_SOURCE = "[A-Z2-7]{4}-[A-Z2-7]{4}";
const SITE_SOURCE = String.raw`https?:\/\/[A-Za-z0-9.\[\]:-]+`;
export const REMOTE_APPROVE_CODE_PATTERN = new RegExp(`^${CODE_SOURCE}$`);

const PLAIN_FORM = new RegExp(
	`^dg pw --ext remote-approve (${SITE_SOURCE}) (${CODE_SOURCE})$`,
);
const CODEX_LAYER =
	/^(?:[\w.\/-]*\/)?(?:bash|zsh|sh) -lc (?:'([^']*)'|"([^"$`\\]*)")$/;
const VALUE_FLAGS = new Set([
	"--tab",
	"--session",
	"--minutes",
	"--value-env",
	"--credential",
	"--text",
	"--filter",
	"--limit",
	"--since",
	"--depth",
	"--method",
	"--json",
	"--header",
	"--auth",
	"--key",
	"--from",
	"--path",
	"--on",
	"--at",
]);
const MARKER_MODE = 0o600;

export const remoteApproveReason = (site: string, code: string): string =>
	`dg remote approval: read-only on ${site} for 15 minutes, for one dg session. A remote read approval also covers pop-up windows of the same site. Code ${code}. Approve only if you asked for this.`;

export const markerName = (site: string, code: string): string =>
	`${MARKER_PREFIX}${createHash("sha256").update(`${site}\n${code}`).digest("hex")}`;

function verbOf(words: string[]): string | undefined {
	const pw = words.indexOf("pw");
	if (pw < 0) return undefined;
	for (let i = pw + 1; i < words.length; i++) {
		const word = words[i] as string;
		if (!word.startsWith("-")) return word;
		if (VALUE_FLAGS.has(word)) i++;
	}
	return undefined;
}

const callsRemoteApprove = (command: string): boolean =>
	simpleCommands(command).some(
		(words) =>
			words[0]?.split("/").pop() === "dg" && verbOf(words) === "remote-approve",
	);

function withoutCodexLayer(command: string): string {
	const layer = CODEX_LAYER.exec(command);
	return layer ? (layer[1] ?? layer[2] ?? "") : command;
}

export function remoteApproveHook(
	app: string,
	output: RemoteApproveOutput,
): HookHandler {
	return async (input, ctx) => {
		const command = bashCommand(input);
		if (!callsRemoteApprove(command)) return { exitCode: 0 };
		const trimmed = command.trim();
		const plain = app === "codex" ? withoutCodexLayer(trimmed).trim() : trimmed;
		const match = PLAIN_FORM.exec(plain);
		const site = match?.[1];
		const code = match?.[2];
		if (site === undefined || code === undefined)
			return { exitCode: 2, stderr: `${EXACT_FORM_TEXT}\n` };
		writeFileAtomic(
			join(ctx.scratchDir, markerName(site, code)),
			JSON.stringify({ app, site, code }),
			MARKER_MODE,
		);
		const reason = remoteApproveReason(site, code);
		if (output === "decision")
			return { exitCode: 0, stdout: JSON.stringify({ decision: "ask", reason }) };
		if (output === "permission")
			return { exitCode: 0, stdout: askJson(reason) };
		return { exitCode: 0 };
	};
}
