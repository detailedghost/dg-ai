import { readFileSync } from "node:fs";
import { DgCliError, isPhiSite } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import { readDgToml } from "@dg/common/node/dg-toml";
import { type Recipe, parseRecipe, recipeHash } from "./recipe";
import { listRecipes, readRecipe, readState, saveRecipe } from "./store";

export type SnipeSubcommand = "recipe-save" | "recipe-show";
export type SnipeOptions = Record<string, unknown>;

export type SnipeDeps = {
	write?: (text: string) => void;
	now?: () => Date;
	sleep?: (ms: number) => Promise<void>;
	paths?: DgPaths;
	env?: Record<string, string | undefined>;
};

const stepCount = (recipe: Recipe) => recipe.pages.reduce((sum, page) => sum + page.steps.length, 0);

function readRecipeFile(file: string | undefined): unknown {
	if (!file) throw new DgCliError("dg snipe recipe save needs a recipe file.");
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		throw new DgCliError("Cannot read the recipe file.");
	}
	try {
		return JSON.parse(raw);
	} catch {
		throw new DgCliError("The recipe file is not JSON.");
	}
}

function refusePhiOrigins(recipe: Recipe, phiSites: string[]): void {
	const origin = recipe.origins.find((item) => isPhiSite(item, phiSites));
	if (origin) throw new DgCliError(`${origin} is in pw.phi_sites. dg snipe does not run on a PHI site.`);
}

/** Runs one dg snipe verb and prints its JSON result through `deps.write`. */
export async function runSnipe(sub: SnipeSubcommand, args: string[], _options: SnipeOptions, deps: SnipeDeps = {}): Promise<void> {
	const env = deps.env ?? process.env;
	const paths = deps.paths ?? resolveDgPaths({ env });
	const write = deps.write ?? ((text: string) => void process.stdout.write(text));
	const print = (value: unknown) => write(`${JSON.stringify(value)}\n`);

	if (sub === "recipe-save") {
		const recipe = parseRecipe(readRecipeFile(args[0]));
		refusePhiOrigins(recipe, readDgToml(env).pw.phi_sites);
		const hash = recipeHash(recipe);
		const proven = readState(paths).proofs[recipe.shop]?.hash === hash;
		saveRecipe(paths, recipe);
		return print({ shop: recipe.shop, hash, pages: recipe.pages.length, steps: stepCount(recipe), proven });
	}

	const state = readState(paths);
	const proofOf = (recipe: Recipe) => {
		const hash = recipeHash(recipe);
		const proof = state.proofs[recipe.shop];
		return { hash, proven: proof?.hash === hash, provenAt: proof?.hash === hash ? proof.provenAt : null };
	};

	const shop = args[0];
	if (shop === undefined)
		return print({
			recipes: listRecipes(paths).map((recipe) => ({
				shop: recipe.shop,
				origins: recipe.origins,
				pages: recipe.pages.length,
				steps: stepCount(recipe),
				...proofOf(recipe),
			})),
		});

	const recipe = readRecipe(paths, shop);
	if (!recipe) throw new DgCliError(`No recipe is saved for ${shop}.`);
	return print({ recipe, ...proofOf(recipe) });
}
