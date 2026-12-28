import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "@dg/common/node";
import { askJson, bashCommand } from "../io";
import type { HookHandler } from "../types";

export type RemoteApproveOutput = "none" | "decision" | "permission";

export const EXACT_FORM_TEXT =
	"Run exactly: dg pw --ext remote-approve <site> <code>, with nothing else in the command.";
export const MARKER_PREFIX = "pw-remote-approve.";

const CODE_SOURCE = "[A-Z2-7]{4}-[A-Z2-7]{4}";
const SITE_SOURCE = String.raw`https?:\/\/[A-Za-z0-9.:-]+`;
export const REMOTE_APPROVE_CODE_PATTERN = new RegExp(`^${CODE_SOURCE}$`);

/** Other white space at an end is part of an argument for the shell. */
const SHELL_BLANKS = String.raw`[ \t\n]*`;
const PLAIN_FORM = new RegExp(
	`^${SHELL_BLANKS}dg pw --ext remote-approve (${SITE_SOURCE}) (${CODE_SOURCE})${SHELL_BLANKS}$`,
);
const MARKER_MODE = 0o600;
export const APP_PROMPT_MARKER_MAX_AGE_MS = 600000;

export const remoteApproveReason = (site: string, code: string): string =>
	`dg remote approval: read-only on ${site} for 15 minutes, for one dg session. A remote read approval also covers pop-up windows of the same site. Code ${code}. Approve only if you asked for this.`;

export const markerName = (site: string, code: string): string =>
	`${MARKER_PREFIX}${createHash("sha256").update(`${site}\n${code}`).digest("hex")}`;

const VERB = /(?<![A-Za-z0-9_-])remote-approve(?![A-Za-z0-9_-])/;

const holdsVerb = (command: string): boolean =>
	VERB.test(command.replace(/\\\r?\n/g, "").replace(/['"\\]/g, ""));

function removeExpiredMarkers(folder: string): void {
	try {
		for (const name of readdirSync(folder)) {
			const file = join(folder, name);
			if (name.startsWith(MARKER_PREFIX) && Date.now() - lstatSync(file).mtimeMs > APP_PROMPT_MARKER_MAX_AGE_MS)
				rmSync(file, { force: true });
		}
	} catch {
		return;
	}
}

export function remoteApproveHook(
	app: string,
	output: RemoteApproveOutput,
): HookHandler {
	return async (input, ctx) => {
		const command = bashCommand(input);
		if (!holdsVerb(command)) return { exitCode: 0 };
		const match = PLAIN_FORM.exec(command);
		const site = match?.[1];
		const code = match?.[2];
		if (site === undefined || code === undefined || !URL.canParse(site))
			return { exitCode: 2, stderr: `${EXACT_FORM_TEXT}\n` };
		removeExpiredMarkers(ctx.scratchDir);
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
