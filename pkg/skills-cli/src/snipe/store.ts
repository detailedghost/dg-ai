import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { ensurePrivateDir, withFileLock, writeFileAtomic } from "@dg/common/node";
import type { DgPaths } from "@dg/common/node/dg-paths";
import { type Recipe, SHOP_NAME, parseRecipe } from "./recipe";

export type Proof = { hash: string; provenAt: string; run: string };
export type OrderRecord = { key: string; run: string; state: "buy-sent" | "bought" | "unknown"; at: string };
export type SnipeState = { version: 1; proofs: Record<string, Proof>; orders: OrderRecord[] };

const PRIVATE_FILE = 0o600;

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
