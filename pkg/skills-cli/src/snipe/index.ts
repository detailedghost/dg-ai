import { readFileSync } from "node:fs";
import { DgCliError, isPhiSite } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import { readDgToml } from "@dg/common/node/dg-toml";
import { assertExtensionInstalled } from "../utils/cli-only";
import type { ExtDeps, Sleep } from "./driver";
import { LOOPBACK_HOSTS, type Recipe, parseRecipe, recipeHash } from "./recipe";
import { listRecipes, readRecipe, readState, saveRecipe, withRunLock } from "./store";

export type SnipeSubcommand = "recipe-save" | "recipe-show" | "run";
export type SnipeOptions = Record<string, unknown>;

export type SnipeDeps = {
	write?: (text: string) => void;
	log?: (line: string) => void;
	now?: () => Date;
	sleep?: Sleep;
	paths?: DgPaths;
	env?: Record<string, string | undefined>;
	assertExtension?: (subject: string) => void;
	ext?: Partial<ExtDeps>;
};

const AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
const AMOUNT_FORMAT = /^\d+(\.\d{1,2})?$/;
const EXIT = { "dry-run-passed": 0, "dry-run-failed": 3 } as const;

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

function itemUrl(text: unknown, recipe: Recipe): URL {
	const refusal = new DgCliError(`--item is not on a site of the ${recipe.shop} recipe.`);
	if (typeof text !== "string") throw new DgCliError("--item is required.");
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		throw refusal;
	}
	const scheme = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
	if (!scheme || url.username !== "" || url.password !== "" || !recipe.origins.includes(url.origin)) throw refusal;
	return url;
}

function startTime(text: unknown, now: Date): Date | undefined {
	if (text === undefined) return undefined;
	const at = typeof text === "string" && AT_FORMAT.test(text) ? new Date(text) : undefined;
	if (!at || Number.isNaN(at.getTime())) throw new DgCliError("--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00.");
	if (at.getTime() <= now.getTime()) throw new DgCliError("--at is in the past.");
	return at;
}

async function runShop(shop: string | undefined, options: SnipeOptions, deps: SnipeDeps, env: Record<string, string | undefined>, paths: DgPaths, write: (text: string) => void): Promise<number> {
	const now = deps.now ?? (() => new Date());
	if (options.ext !== true) throw new DgCliError("dg snipe run drives your real browser. Pass --ext.");
	(deps.assertExtension ?? assertExtensionInstalled)("dg snipe run");
	if (options.dryRun === true && options.stopAtReview === true) throw new DgCliError("Use --dry-run or --stop-at-review, not both.");
	const at = options.at === undefined ? undefined : startTime(options.at, now());
	if (options.maxTotal !== undefined && !(typeof options.maxTotal === "string" && AMOUNT_FORMAT.test(options.maxTotal)))
		throw new DgCliError("--max-total needs a plain amount such as 250 or 249.99.");
	const recipe = readRecipe(paths, shop ?? "");
	if (!recipe) throw new DgCliError(`No recipe is saved for ${shop}.`);
	const item = itemUrl(options.item, recipe);
	const phiSites = readDgToml(env).pw.phi_sites;
	refusePhiOrigins(recipe, phiSites);
	if (options.dryRun !== true) throw new DgCliError("Only --dry-run works in this build.");

	const [{ createDriver, sleepFor }, { runRecipe }] = await Promise.all([import("./driver"), import("./run")]);
	const log = deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
	const driver = createDriver({
		ext: { phiSites: () => phiSites, ...deps.ext },
		sleep: deps.sleep ?? sleepFor,
	});
	return withRunLock(paths, async () => {
		const result = await runRecipe(
			recipe,
			{ item: item.href, shown: `${item.origin}${item.pathname}`, mode: "dry-run", ...(at ? { at } : {}), ...(typeof options.maxTotal === "string" ? { maxTotal: options.maxTotal } : {}) },
			{ driver, now, log },
		);
		write(`${JSON.stringify(result)}\n`);
		return EXIT[result.status];
	});
}

/** Runs one dg snipe verb and prints its JSON result through `deps.write`; returns the exit code. */
export async function runSnipe(sub: SnipeSubcommand, args: string[], options: SnipeOptions, deps: SnipeDeps = {}): Promise<number> {
	const env = deps.env ?? process.env;
	const paths = deps.paths ?? resolveDgPaths({ env });
	const write = deps.write ?? ((text: string) => void process.stdout.write(text));
	const print = (value: unknown): number => {
		write(`${JSON.stringify(value)}\n`);
		return 0;
	};

	if (sub === "run") return runShop(args[0], options, deps, env, paths, write);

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
