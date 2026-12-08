import type { Command } from "commander";

type Subcommand = "week" | "inspect" | "preview" | "apply" | "verify" | "submit";
type Options = Record<string, unknown>;

/** Registers dg clockout, the weekly Clockify timesheet guard behind /dg:clockout. */
export function registerClockout(program: Command): void {
	const clockout = program
		.command("clockout")
		.description("Plan, apply, verify and submit a weekly Clockify timesheet as JSON")
		.option("--time-zone <IANA>", "time zone override (default: plugins.clockout.settings.time_zone, then the system zone)");

	const run = (name: Subcommand) => async (options: Options) => {
		const { runClockout } = await import("../clockout");
		await runClockout(name, { ...options, timeZone: clockout.opts().timeZone });
	};

	clockout
		.command("week")
		.description("Print the last completed Monday-Friday week")
		.option("--today <YYYY-MM-DD>", "treat this date as today")
		.action(run("week"));
	clockout
		.command("inspect")
		.description("Print existing entries, relevant projects and history patterns")
		.option("--week <YYYY-MM-DD>", "Monday of the week (default: last completed week)")
		.option("--history-days <days>", "days of history before the week, 0-93 (default: 90)")
		.action(run("inspect"));
	clockout
		.command("preview")
		.description("Check a plan against live data without writing")
		.requiredOption("--plan <file>", "plan JSON file")
		.action(run("preview"));
	clockout
		.command("apply")
		.description("Write a plan to Clockify, then verify the week")
		.requiredOption("--plan <file>", "plan JSON file")
		.option("--confirm", "required to write")
		.action(run("apply"));
	clockout
		.command("verify")
		.description("Print the hours per weekday and whether each is exactly 8h")
		.requiredOption("--week <YYYY-MM-DD>", "Monday of the week")
		.action(run("verify"));
	clockout
		.command("submit")
		.description("Submit an exact week for approval")
		.requiredOption("--week <YYYY-MM-DD>", "Monday of the week")
		.option("--confirm", "required to submit")
		.action(run("submit"));
}
