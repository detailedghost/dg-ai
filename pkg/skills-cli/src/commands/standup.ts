import type { Command } from "commander";

export function registerStandup(program: Command): void {
	program
		.command("standup")
		.description("Print the standup date, title and previous workday as JSON")
		.option("--date <YYYY-MM-DD>", "standup date (default: today)")
		.action(async (options: { date?: string }) => {
			const { standupDates } = await import("../standup");
			process.stdout.write(`${JSON.stringify(standupDates(new Date(), options.date))}\n`);
		});
}
