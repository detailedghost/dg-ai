import type { Command } from "commander";
import { addExtOption } from "../utils/ext-flag";

/** Registers dg snipe, the saved-recipe shop runner behind /dg:snipe. */
export function registerSnipe(program: Command): void {
	const snipe = program.command("snipe").description("Save and run a shop recipe that buys one item in your real browser");
	const recipe = snipe.command("recipe").description("Save and show per-shop recipes");

	recipe
		.command("save")
		.description("Check a recipe file and store it for its shop")
		.argument("<file>", "recipe JSON file")
		.action(async (file: string) => {
			const { runSnipe } = await import("../snipe");
			process.exitCode = await runSnipe("recipe-save", [file], {});
		});
	recipe
		.command("show")
		.description("Print the saved recipes, or one recipe with its proof")
		.argument("[shop]", "shop name")
		.action(async (shop: string | undefined) => {
			const { runSnipe } = await import("../snipe");
			process.exitCode = await runSnipe("recipe-show", shop === undefined ? [] : [shop], {});
		});

	addExtOption(snipe.command("run"))
		.description("Run a saved recipe in your real browser: --dry-run checks it and changes nothing")
		.argument("<shop>", "shop name of a saved recipe")
		.requiredOption("--item <url>", "item page URL on a site of the recipe")
		.option("--at <time>", "start time with an offset, such as 2027-01-15T18:00:00-05:00")
		.option("--find <name>", "treat --item as a list page and click the link with this name when it shows")
		.option("--max-total <amount>", "highest order total, such as 250 or 249.99")
		.option("--allow-repeat", "skip the order record check and buy this item one more time")
		.option("--dry-run", "open the item page and check each step target; change nothing")
		.option("--stop-at-review", "run the whole flow and stop before the buy click")
		.action(async (shop: string, options: Record<string, unknown>) => {
			const { runSnipe } = await import("../snipe");
			process.exitCode = await runSnipe("run", [shop], options);
		});
}
