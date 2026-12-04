import { copyToClipboard, type ClipboardPayload } from "@dg/common/node";
import { die } from "../utils/legacy-command";
import { toMarkdown } from "./markdown";
import { toSlack } from "./slack";
import { toTeamsHtml } from "./teams";

export type FormatTarget = "markdown" | "teams" | "slack";
export type FormatOptions = { markdown?: boolean; teams?: boolean; slack?: boolean; print?: boolean };

export type FormatDeps = {
	readStdin: () => Promise<string>;
	readFile: (path: string) => Promise<string>;
	stdinIsTTY: boolean;
	copy: (payload: ClipboardPayload) => Promise<{ tool: string }>;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
};

const TARGETS = ["markdown", "teams", "slack"] as const;
const LABELS: Record<FormatTarget, string> = { markdown: "Markdown", teams: "Teams rich text", slack: "Slack text" };

export function pickTarget(options: FormatOptions): FormatTarget {
	const chosen = TARGETS.filter((target) => options[target]);
	if (chosen.length > 1) die("pass only one of --markdown, --teams and --slack", 2);
	return chosen[0] ?? "markdown";
}

export function renderMessage(target: FormatTarget, source: string): ClipboardPayload {
	if (target === "slack") return { text: toSlack(source) };
	if (target === "teams") return { html: toTeamsHtml(source), text: toMarkdown(source) };
	return { text: toMarkdown(source) };
}

async function readSource(file: string | undefined, deps: FormatDeps): Promise<string> {
	if (file !== undefined && file !== "-") return deps.readFile(file);
	if (file === undefined && deps.stdinIsTTY) die("give a file, or pipe Markdown on stdin", 2);
	return deps.readStdin();
}

/** Formats Markdown for the chosen target, then copies it (default) or prints it (--print). */
export async function runFormat(file: string | undefined, options: FormatOptions, deps: FormatDeps): Promise<void> {
	const target = pickTarget(options);
	const source = await readSource(file, deps);
	if (!source.trim()) die("no Markdown to format", 2);
	const message = renderMessage(target, source);
	if (options.print) {
		deps.stdout(`${message.html ?? message.text.trimEnd()}\n`);
		return;
	}
	const { tool } = await deps.copy({ ...message, text: message.text.trimEnd() });
	deps.stdout(message.text);
	deps.stderr(`Copied ${LABELS[target]} to the clipboard (${tool}).\n`);
}

export const defaultDeps = (): FormatDeps => ({
	readStdin: () => Bun.stdin.text(),
	readFile: (path) => Bun.file(path).text(),
	stdinIsTTY: process.stdin.isTTY === true,
	copy: (payload) => copyToClipboard(payload),
	stdout: (text) => void process.stdout.write(text),
	stderr: (text) => void process.stderr.write(text),
});
