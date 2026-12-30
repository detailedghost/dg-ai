import { type AnyRecipe, sitesOf } from "./recipe";

const RESPONSIBILITY =
	"You use dg snipe at your own discretion and on your own responsibility. dg is not liable for what comes from it, for example when a run breaks the terms of service of a site.";

function siteLine(recipe: AnyRecipe, site: string): string {
	const found = (recipe.terms ?? []).filter((entry) => entry.site === site);
	const list = (entries: typeof found) => entries.map(({ source, date }) => `${source} (read ${date})`).join(", ");
	const refusals = found.filter(({ bots }) => bots === "not-allowed");
	if (refusals.length > 0) return `${site} states that bots or automated tools are not allowed: ${list(refusals)}.`;
	if (found.length > 0) return `${site}: no statement about bots was found in ${list(found)}. This does not mean that the site allows them.`;
	return `${site}: the rules on bots and automated tools were not checked.`;
}

/** The notice of each run: whose responsibility the use is, and what the recipe knows about the rules of each site. */
export function useNotice(recipe: AnyRecipe): string[] {
	return [RESPONSIBILITY, ...sitesOf(recipe).map((site) => siteLine(recipe, site))];
}
