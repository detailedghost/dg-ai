import { readFileSync } from "node:fs";
import { DgCliError, isPhiSite } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { readDgToml } from "@dg/common/node/dg-toml";
import { assertExtensionInstalled } from "../utils/cli-only";
import type { ExtDeps, Sleep } from "./driver";
import { productHandle } from "./direct";
import { type AnyRecipe, LOOPBACK_HOSTS, isDirect, isShown, parseRecipe, recipeHash, sitesOf } from "./recipe";
import { type OrderRecord, type Proof, listRecipes, orderKey, readRecipe, readState, saveOrder, saveRecipe, standingOrder, standingProduct, updateState, withRunLock } from "./store";
import { useNotice } from "./terms";
import { amountToMinor } from "./total";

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
	phone?: (command: string[], input: string, timeoutMs: number) => Promise<number>;
	notice?: (notice: DesktopNotice) => Promise<NoticeResult>;
	random?: () => number;
};

const AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
const MAX_AHEAD_MS = 23 * 60 * 60 * 1000;
const FIND_FORMAT = /^[A-Za-z0-9 .'-]{2,80}$/;
const EXIT = { "dry-run-passed": 0, "dry-run-failed": 3, "at-review": 0, bought: 0, unknown: 4, stopped: 3 } as const;

const pagesOf = (recipe: AnyRecipe) => (isDirect(recipe) ? [] : recipe.pages);
const stepCount = (recipe: AnyRecipe) => pagesOf(recipe).reduce((sum, page) => sum + page.steps.length, 0);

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

function refusePhiOrigins(recipe: AnyRecipe, phiSites: string[]): void {
	const origin = sitesOf(recipe).find((item) => isPhiSite(item, phiSites));
	if (origin) throw new DgCliError(`${origin} is in pw.phi_sites. dg snipe does not run on a PHI site.`);
}

function itemUrl(text: unknown, recipe: AnyRecipe): URL {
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

/** The one variant that the item address of a direct run names, and the address with nothing else after `?`, because the browser can mask such a part. */
function namedVariant(item: URL): { variant: string; address: string } {
	const [variant = "", ...more] = item.searchParams.getAll("variant");
	if (productHandle(item.href) === undefined || !/^[1-9]\d*$/.test(variant) || more.length > 0) throw new DgCliError("A recipe with direct needs an --item such as https://<shop>/products/<name>?variant=<id>, with one variant.");
	const address = `${item.origin}${item.pathname}?variant=${variant}`;
	if (!isShown(address)) throw new DgCliError("The browser hides a part of this --item address, because it looks like a secret. dg cannot check the page. Buy this item by hand.");
	return { variant, address };
}

function startTime(text: unknown, now: Date): Date | undefined {
	if (text === undefined) return undefined;
	const at = typeof text === "string" && AT_FORMAT.test(text) ? new Date(text) : undefined;
	if (!at || Number.isNaN(at.getTime())) throw new DgCliError("--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00.");
	if (at.getTime() <= now.getTime()) throw new DgCliError("--at is in the past.");
	if (at.getTime() - now.getTime() > MAX_AHEAD_MS) throw new DgCliError("--at is more than 23 hours away. Start the run later.");
	return at;
}

function refuseRepeat(standing: OrderRecord): never {
	throw new DgCliError(`An order record exists for this item (${standing.state}, ${standing.at.slice(0, 10)}). Check your orders in the shop. Pass --allow-repeat only when you want one more.`);
}

async function runShop(shop: string | undefined, options: SnipeOptions, deps: SnipeDeps, env: Record<string, string | undefined>, paths: DgPaths, write: (text: string) => void): Promise<number> {
	const now = deps.now ?? (() => new Date());
	if (options.ext !== true) throw new DgCliError("dg snipe run drives your real browser. Pass --ext.");
	(deps.assertExtension ?? assertExtensionInstalled)("dg snipe run");
	if (options.dryRun === true && options.stopAtReview === true) throw new DgCliError("Use --dry-run or --stop-at-review, not both.");
	const at = options.at === undefined ? undefined : startTime(options.at, now());
	if (options.maxTotal !== undefined && !(typeof options.maxTotal === "string" && amountToMinor(options.maxTotal) !== undefined))
		throw new DgCliError("--max-total needs a plain amount such as 250 or 249.99.");
	if (options.find !== undefined && !(typeof options.find === "string" && FIND_FORMAT.test(options.find) && options.find.replace(/\s/g, "").length >= 2))
		throw new DgCliError("--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens.");
	const recipe = readRecipe(paths, shop ?? "");
	if (!recipe) throw new DgCliError(`No recipe is saved for ${shop}.`);
	const item = itemUrl(options.item, recipe);
	if (isDirect(recipe) && options.find !== undefined) throw new DgCliError("A recipe with direct takes no --find. Give the address of the product with ?variant=<id>.");
	const { variant, address } = isDirect(recipe) ? namedVariant(item) : { variant: "", address: item.href };
	const phiSites = readDgToml(env).pw.phi_sites;
	refusePhiOrigins(recipe, phiSites);
	const mode = options.dryRun === true ? "dry-run" : options.stopAtReview === true ? "stop-at-review" : "buy";
	const key = orderKey(recipe.shop, item);
	const allowRepeat = options.allowRepeat === true;

	const [{ DIRECT_VERBS, createDriver, sleepFor }, { runRecipe }, { runShopPay }, alerts] = await Promise.all([import("./driver"), import("./run"), import("./shop-pay"), mode === "dry-run" ? undefined : import("./alert")]);
	const alertTo = alerts?.parseAlertTo(readDgToml(env).plugins.snipe?.settings.alert_to);
	const log = deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
	const sleep = deps.sleep ?? sleepFor;
	const driverDeps = { ext: { phiSites: () => phiSites, ...deps.ext }, sleep };
	const alert = alerts
		? (text: string) => alerts.sendAlert(text, { alertTo, runPhone: deps.phone ?? alerts.defaultAlertDeps.runPhone, notice: deps.notice ?? alerts.defaultAlertDeps.notice })
		: undefined;
	const terms = useNotice(recipe);
	for (const line of terms) log(`snipe: notice: ${line}`);
	return withRunLock(paths, async () => {
		if (mode === "buy" && options.maxTotal !== undefined) {
			const state = readState(paths);
			if (state.proofs[recipe.shop]?.hash !== recipeHash(recipe))
				throw new DgCliError(`The ${recipe.shop} recipe is not proven. Run dg snipe run ${recipe.shop} --item <url> --ext --stop-at-review on a normal item first.`);
			const standing = options.find !== undefined || allowRepeat || isDirect(recipe) ? undefined : standingOrder(state, key);
			if (standing) refuseRepeat(standing);
		}
		if (isDirect(recipe) && mode !== "dry-run" && !allowRepeat) {
			const standing = standingProduct(readState(paths), key, variant);
			if (standing) refuseRepeat(standing);
		}
		const request = { item: address, shown: `${item.origin}${item.pathname}`, mode, orderKey: key, ...(at ? { at, atText: options.at as string } : {}), ...(typeof options.maxTotal === "string" ? { maxTotal: options.maxTotal } : {}) } as const;
		const shared = {
			now,
			sleep,
			...(deps.random ? { random: deps.random } : {}),
			log,
			...(alert ? { alert } : {}),
			saveOrder: (...records: OrderRecord[]) => saveOrder(paths, ...records),
			saveProof: (proof: Proof) =>
				updateState(paths, (state) => {
					state.proofs[recipe.shop] = proof;
				}),
		};
		const result = isDirect(recipe)
			? await runShopPay(recipe, { ...request, variant }, { ...shared, driver: createDriver({ ...driverDeps, verbs: DIRECT_VERBS, shop: item.origin }) })
			: await runRecipe(
					recipe,
					{ ...request, allowRepeat, ...(typeof options.find === "string" ? { find: options.find.trim() } : {}) },
					{ ...shared, driver: createDriver(driverDeps), standingOrder: (itemKey) => standingOrder(readState(paths), itemKey) },
				);
		write(`${JSON.stringify({ ...result, useNotice: terms })}\n`);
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
		if (!recipe.review.ready) (deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`)))("no review.ready: payment and shipping are not checked");
		return print({ shop: recipe.shop, hash, pages: pagesOf(recipe).length, steps: stepCount(recipe), proven });
	}

	const state = readState(paths);
	const proofOf = (recipe: AnyRecipe) => {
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
				pages: pagesOf(recipe).length,
				steps: stepCount(recipe),
				...proofOf(recipe),
			})),
		});

	const recipe = readRecipe(paths, shop);
	if (!recipe) throw new DgCliError(`No recipe is saved for ${shop}.`);
	return print({ recipe, ...proofOf(recipe), useNotice: useNotice(recipe) });
}
