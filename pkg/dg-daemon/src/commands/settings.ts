import { DgCliError } from "@dg/common/errors";
import type { Command } from "commander";

export function registerSettingsCommand(program: Command): void {
	program
		.command("settings")
		.description("print a one-time address of the settings page")
		.action(() => {
			throw new DgCliError("settings need the native daemon.");
		});
}
