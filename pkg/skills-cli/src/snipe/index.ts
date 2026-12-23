import { readFileSync } from "node:fs";
import { DgCliError, isPhiSite } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import type { DesktopNotice, NoticeResult } from "@dg/common/node";
import { readDgToml } from "@dg/common/node/dg-toml";
import { assertExtensionInstalled } from "../utils/cli-only";
import type { ExtDeps, Sleep } from "./driver";
import { LOOPBACK_HOSTS, type Recipe, parseRecipe, plainWord, recipeHash } from "./recipe";
import { productHandle } from "./direct";
import { SHOP_PAY_ORIGIN, reviewsOnShopPay } from "./payment";
import { type SnipeState, listRecipes, checkoutFor, endedOnShopPage, orderKey, proofFor, readRecipe, readState, saveCheckout, saveOrder, saveProof, saveRecipe, standingOrder, withRunLock } from "./store";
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
	/** Stands in for the Shop Pay origin in tests. No flag, recipe or setting reaches it. */
	shopPay?: string;
};

const AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;
const MAX_AHEAD_MS = 23 * 60 * 60 * 1000;
const FIND_FORMAT = /^[A-Za-z0-9 .'-]{2,80}$/;
const EXIT = { "dry-run-passed": 0, "dry-run-failed": 3, "at-review": 0, bought: 0, unknown: 4, stopped: 3 } as const;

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
	if (at.getTime() - now.getTime() > MAX_AHEAD_MS) throw new DgCliError("--at is more than 23 hours away. Start the run later.");
	return at;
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
	const mode = options.dryRun === true ? "dry-run" : options.stopAtReview === true ? "stop-at-review" : "buy";
	const onShopPay = reviewsOnShopPay(recipe, deps.shopPay);
	if (onShopPay && options.dryRun !== true && !(recipe.review.ready && recipe.review.quantity && recipe.review.item))
		throw new DgCliError("A recipe that reviews the order on Shop Pay needs review.ready, review.quantity and review.item.");
	if (onShopPay && options.maxTotal !== undefined && ![options.find, ...(recipe.review.item?.words ?? [])].some((word) => typeof word === "string" && plainWord(word) !== ""))
		throw new DgCliError("A buy on Shop Pay needs --find or review.item.words, so that dg can check the item there.");
	if (mode === "buy" && options.maxTotal !== undefined && options.find !== undefined && productHandle(item.href) !== undefined && (!recipe.review.item || plainWord(options.find) === ""))
		throw new DgCliError("A buy with a product address and --find needs review.item in the recipe and a name with letters or digits, so that dg can check the name.");
	if (recipe.direct && !onShopPay && options.maxTotal !== undefined && options.stopAtReview !== true && options.dryRun !== true)
		throw new DgCliError("A recipe with direct never buys. Leave out --max-total and pay by hand on the review page.");
	const phiSites = readDgToml(env).pw.phi_sites;
	refusePhiOrigins(recipe, phiSites);
	const key = orderKey(recipe.shop, item);
	const allowRepeat = options.allowRepeat === true;

	const [{ createDriver, sleepFor }, { runRecipe }, alerts] = await Promise.all([import("./driver"), import("./run"), mode === "dry-run" ? undefined : import("./alert")]);
	const alertTo = alerts?.parseAlertTo(readDgToml(env).plugins.snipe?.settings.alert_to);
	const log = deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
	const sleep = deps.sleep ?? sleepFor;
	const driver = createDriver({
		ext: { phiSites: () => phiSites, ...deps.ext },
		sleep,
	});
	const alert = alerts
		? (text: string) => alerts.sendAlert(text, { alertTo, runPhone: deps.phone ?? alerts.defaultAlertDeps.runPhone, notice: deps.notice ?? alerts.defaultAlertDeps.notice })
		: undefined;
	return withRunLock(paths, async () => {
		let payByHand = false;
		if (mode === "buy" && options.maxTotal !== undefined) {
			const state = readState(paths);
			const times = at ? [now(), at] : [now()];
			const seen = checkoutFor(state, recipe, item.origin, times);
			if (onShopPay && !seen)
				throw new DgCliError(`The checkout of ${item.origin} is not proven for this time. Run dg snipe run ${recipe.shop} --item <url> --ext --stop-at-review first, on an item in stock at this shop. A test drive counts for 7 days.`);
			const proven = proofFor(state, recipe, times, deps.shopPay);
			if (!onShopPay && endedOnShopPage(seen, proven?.proof))
				throw new DgCliError(`The last test drive on ${item.origin} ended on the checkout page of the shop, and dg does not pay there. Run dg snipe run ${recipe.shop} --item <url> --ext without --max-total and pay by hand.`);
			payByHand = onShopPay && seen?.type === "shop-page";
			if (payByHand) log(`snipe: this shop keeps its own checkout page, so the run ends there and the human pays. Payment methods seen: ${seen?.methods.join(", ") || "none"}`);
			if (proven?.kind === "shop-pay") log(`snipe: the Shop Pay review was proven at ${proven.proof.provenAt} by run ${proven.proof.run}`);
			if (!proven && !payByHand)
				throw new DgCliError(`The ${recipe.shop} recipe is not proven for this time. Run dg snipe run ${recipe.shop} --item <url> --ext --stop-at-review on an item in stock at this shop first. A test drive counts for 7 days.`);
			const standing = (options.find !== undefined && productHandle(item.href) === undefined) || allowRepeat ? undefined : standingOrder(state, key);
			if (standing)
				throw new DgCliError(`An order record exists for this item (${standing.state}, ${standing.at.slice(0, 10)}). Check your orders in the shop. Pass --allow-repeat only when you want one more.`);
		}
		const result = await runRecipe(
			recipe,
			{ item: item.href, shown: `${item.origin}${item.pathname}`, mode, orderKey: key, allowRepeat, payByHand, ...(at ? { at, atText: options.at as string } : {}), ...(typeof options.find === "string" ? { find: options.find.trim() } : {}), ...(typeof options.maxTotal === "string" ? { maxTotal: options.maxTotal } : {}) },
			{
				driver,
				now,
				sleep,
				...(deps.random ? { random: deps.random } : {}),
				...(deps.shopPay === undefined ? {} : { shopPay: deps.shopPay }),
				log,
				...(alert ? { alert } : {}),
				saveOrder: (...records) => saveOrder(paths, ...records),
				standingOrder: (itemKey) => standingOrder(readState(paths), itemKey),
				saveCheckout: (origin, seen) => saveCheckout(paths, recipe, origin, seen),
				saveProof: (proof) => saveProof(paths, recipe, proof, deps.shopPay),
			},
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

	const proofOf = (state: SnipeState, recipe: Recipe) => {
		const times = [(deps.now ?? (() => new Date()))()];
		const found = proofFor(state, recipe, times, deps.shopPay);
		const shops = recipe.origins.filter((origin) => origin !== (deps.shopPay ?? SHOP_PAY_ORIGIN));
		const checkout = shops.flatMap((origin) => {
			const seen = checkoutFor(state, recipe, origin, times);
			return seen ? [{ origin, type: seen.type, methods: seen.methods, provenAt: seen.provenAt }] : [];
		});
		const payable = reviewsOnShopPay(recipe, deps.shopPay)
			? checkout.filter((entry) => entry.type === "shop-pay").length === shops.length
			: !checkout.some((entry) => endedOnShopPage(entry, found?.proof));
		const proven = found !== undefined && payable;
		return { hash: recipeHash(recipe), proven, proof: found?.kind ?? null, provenAt: found?.proof.provenAt ?? null, checkout };
	};

	if (sub === "run") return runShop(args[0], options, deps, env, paths, write);

	if (sub === "recipe-save") {
		const recipe = parseRecipe(readRecipeFile(args[0]));
		refusePhiOrigins(recipe, readDgToml(env).pw.phi_sites);
		const { hash, proven, proof, checkout } = proofOf(readState(paths), recipe);
		saveRecipe(paths, recipe);
		if (!recipe.review.ready) (deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`)))("no review.ready: payment and shipping are not checked");
		return print({ shop: recipe.shop, hash, pages: recipe.pages.length, steps: stepCount(recipe), proven, proof, checkout });
	}

	const state = readState(paths);

	const shop = args[0];
	if (shop === undefined)
		return print({
			recipes: listRecipes(paths).map((recipe) => ({
				shop: recipe.shop,
				origins: recipe.origins,
				pages: recipe.pages.length,
				steps: stepCount(recipe),
				...proofOf(state, recipe),
			})),
		});

	const recipe = readRecipe(paths, shop);
	if (!recipe) throw new DgCliError(`No recipe is saved for ${shop}.`);
	return print({ recipe, ...proofOf(state, recipe) });
}
