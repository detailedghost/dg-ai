import type { Command } from "commander";
import type { FormatOptions } from "../format";

export function registerFormat(program: Command): void {
	program
		.command("format")
		.description("Format Markdown for the clipboard as Markdown, Teams rich text or Slack text")
		.argument("[file]", "Markdown file, or - for stdin (default: stdin)")
		.option("--markdown", "copy normalized Markdown as plain text (default)")
		.option("--teams", "copy rich HTML for Microsoft Teams")
		.option("--slack", "copy Slack mrkdwn text")
		.option("--print", "print to stdout and leave the clipboard alone")
		.action(async (file: string | undefined, options: FormatOptions) => {
			const { defaultDeps, runFormat } = await import("../format");
			await runFormat(file, options, defaultDeps());
		});
}
