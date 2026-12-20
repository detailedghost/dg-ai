import type { Command } from "commander";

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
			await runSnipe("recipe-save", [file], {});
		});
	recipe
		.command("show")
		.description("Print the saved recipes, or one recipe with its proof")
		.argument("[shop]", "shop name")
		.action(async (shop: string | undefined) => {
			const { runSnipe } = await import("../snipe");
			await runSnipe("recipe-show", shop === undefined ? [] : [shop], {});
		});
}
