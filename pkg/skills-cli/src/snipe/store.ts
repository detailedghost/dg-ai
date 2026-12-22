import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { ensurePrivateDir, withFileLock, writeFileAtomic } from "@dg/common/node";
import type { DgPaths } from "@dg/common/node/dg-paths";
import { SHOP_PAY_ORIGIN, reviewsOnShopPay } from "./payment";
import { type Recipe, SHOP_NAME, parseRecipe, recipeHash, shopPayHash } from "./recipe";

export type Proof = { hash: string; provenAt: string; run: string };
export type OrderState = "buy-sent" | "bought" | "unknown" | "not-sent";
export type OrderRecord = { key: string; run: string; state: OrderState; at: string };
export type SnipeState = { version: 1; proofs: Record<string, Proof>; shopPayProofs?: Record<string, Proof>; orders: OrderRecord[] };
export type ProofKind = "recipe" | "shop-pay";

const PRIVATE_FILE = 0o600;
const MAX_ORDERS = 200;
export const SHOP_PAY_PROOF_MS = 24 * 60 * 60 * 1000;

const snipeDir = (paths: DgPaths) => join(paths.dataDir, "snipe");
const recipesDir = (paths: DgPaths) => join(snipeDir(paths), "recipes");
const recipeFile = (paths: DgPaths, shop: string) => join(recipesDir(paths), `${shop}.json`);
const stateDir = (paths: DgPaths) => join(paths.stateDir, "snipe");
const stateFile = (paths: DgPaths) => join(stateDir(paths), "state.json");

export function saveRecipe(paths: DgPaths, recipe: Recipe): void {
	ensurePrivateDir(snipeDir(paths));
	ensurePrivateDir(recipesDir(paths));
	writeFileAtomic(recipeFile(paths, recipe.shop), `${JSON.stringify(recipe, null, 2)}\n`, PRIVATE_FILE);
}

export function readRecipe(paths: DgPaths, shop: string): Recipe | undefined {
	if (!SHOP_NAME.test(shop)) throw new DgCliError(`${shop} is not a shop name. A shop name has lowercase letters, digits and hyphens.`);
	const file = recipeFile(paths, shop);
	if (!existsSync(file)) return undefined;
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		throw new DgCliError(`The saved recipe for ${shop} is not JSON. Save it again.`);
	}
	return parseRecipe(value);
}

export function listRecipes(paths: DgPaths): Recipe[] {
	const dir = recipesDir(paths);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => name.slice(0, -".json".length))
		.sort()
		.flatMap((shop) => readRecipe(paths, shop) ?? []);
}

function parseState(raw: string): SnipeState {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new DgCliError("The snipe state file is not JSON. Fix it or delete it.");
	}
	const state = value as Partial<SnipeState> | null;
	if (typeof state !== "object" || state === null) throw new DgCliError("The snipe state file is not valid. Fix it or delete it.");
	if (state.version !== 1) throw new DgCliError(`The snipe state file has version ${String(state.version)}. This dg reads version 1.`);
	if (typeof state.proofs !== "object" || state.proofs === null || Array.isArray(state.proofs) || !Array.isArray(state.orders))
		throw new DgCliError("The snipe state file is not valid. Fix it or delete it.");
	const shared = state.shopPayProofs;
	if (shared !== undefined && (typeof shared !== "object" || shared === null || Array.isArray(shared))) throw new DgCliError("The snipe state file is not valid. Fix it or delete it.");
	return state as SnipeState;
}

export function readState(paths: DgPaths): SnipeState {
	const file = stateFile(paths);
	return existsSync(file) ? parseState(readFileSync(file, "utf8")) : { version: 1, proofs: {}, orders: [] };
}

/** Runs `change` on the state inside the state lock and writes the result; a bad state file is never replaced. */
export async function updateState(paths: DgPaths, change: (state: SnipeState) => void): Promise<void> {
	ensurePrivateDir(stateDir(paths));
	const file = stateFile(paths);
	await withFileLock(file, () => {
		const state = readState(paths);
		change(state);
		writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, PRIVATE_FILE);
	});
}

const isFresh = (proof: Proof, at: Date): boolean => {
	const age = at.getTime() - Date.parse(proof.provenAt);
	return age >= 0 && age < SHOP_PAY_PROOF_MS;
};

/** The proof that counts for a recipe: its own, or one of the same Shop Pay review from any shop that is fresh at each of the times. */
export function proofFor(state: SnipeState, recipe: Recipe, times: readonly Date[], shopPay: string = SHOP_PAY_ORIGIN): { kind: ProofKind; proof: Proof } | undefined {
	const own = state.proofs[recipe.shop];
	if (own?.hash === recipeHash(recipe)) return { kind: "recipe", proof: own };
	if (!reviewsOnShopPay(recipe, shopPay)) return undefined;
	const hash = shopPayHash(recipe, shopPay);
	const shared = state.shopPayProofs?.[hash];
	return shared?.hash === hash && times.every((at) => isFresh(shared, at)) ? { kind: "shop-pay", proof: shared } : undefined;
}

/** Saves the proof of a recipe and, when its review page is Shop Pay, the shared proof of that review. */
export function saveProof(paths: DgPaths, recipe: Recipe, proof: Proof, shopPay: string = SHOP_PAY_ORIGIN): Promise<void> {
	return updateState(paths, (state) => {
		state.proofs[recipe.shop] = proof;
		if (!reviewsOnShopPay(recipe, shopPay)) return;
		const hash = shopPayHash(recipe, shopPay);
		const fresh = Object.entries(state.shopPayProofs ?? {}).filter(([, old]) => isFresh(old, new Date(proof.provenAt)));
		state.shopPayProofs = { ...Object.fromEntries(fresh), [hash]: { ...proof, hash } };
	});
}

export const orderKey = (shop: string, item: URL): string => `${shop}|${item.origin}${item.pathname}`;

/** The newest order record of the item that blocks a new buy: `buy-sent`, `bought` or `unknown`. */
export const standingOrder = (state: SnipeState, key: string): OrderRecord | undefined =>
	state.orders.findLast((order) => order.key === key && order.state !== "not-sent");

/** Adds the records in one write, or replaces the record of the same run and item, and keeps the last 200. */
export function saveOrder(paths: DgPaths, ...records: OrderRecord[]): Promise<void> {
	return updateState(paths, (state) => {
		for (const record of records) {
			const index = state.orders.findIndex((order) => order.run === record.run && order.key === record.key);
			if (index >= 0) state.orders[index] = record;
			else state.orders.push(record);
		}
		state.orders = state.orders.slice(-MAX_ORDERS);
	});
}

/** Runs `fn` under the one-run lock; a lock that another run holds is a refusal with exit code 2, and an error of `fn` is not. */
export async function withRunLock<T>(paths: DgPaths, fn: () => Promise<T>): Promise<T> {
	ensurePrivateDir(stateDir(paths));
	let started = false;
	try {
		return await withFileLock(join(stateDir(paths), "run"), () => {
			started = true;
			return fn();
		});
	} catch (error) {
		if (!started && error instanceof Error && error.message.includes(" is held; remove it")) throw new DgCliError("Another dg snipe run is active.", 2);
		throw error;
	}
}
