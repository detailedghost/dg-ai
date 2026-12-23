import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DgCliError } from "@dg/common";
import { runSnipe } from "../src/snipe";
import { recipeHash } from "../src/snipe/recipe";
import { updateState } from "../src/snipe/store";
import { CARD_LIKE, FAKE_PASSWORD, type TempHome, tempHome, validRecipe } from "./snipe-fixtures";

let home: TempHome;
let written: string[];

beforeEach(() => {
	home = tempHome();
	written = [];
	logged = [];
});

afterEach(() => home.cleanup());

let logged: string[];
const deps = () => ({ env: home.env, paths: home.paths, write: (text: string) => void written.push(text), log: (line: string) => void logged.push(line) });
const printed = () => JSON.parse(written.join("")) as Record<string, any>;
const recipesDir = () => join(home.paths.dataDir, "snipe", "recipes");
const statePath = () => join(home.paths.stateDir, "snipe", "state.json");

function recipeFile(value: unknown = validRecipe()): string {
	const file = join(home.root, "recipe.json");
	writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
	return file;
}

async function save(value?: unknown) {
	written = [];
	await runSnipe("recipe-save", [recipeFile(value)], {}, deps());
	return printed();
}

async function refused(run: () => Promise<unknown>): Promise<string> {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(DgCliError);
		expect((error as DgCliError).exitCode).toBe(1);
		return (error as Error).message;
	}
	throw new Error("the command did not fail");
}

const savedFiles = () => (existsSync(recipesDir()) ? readdirSync(recipesDir()) : []);

describe("dg snipe recipe save", () => {
	test("prints exactly shop, hash, pages, steps and proven", async () => {
		const result = await save();

		expect(Object.keys(result).sort()).toEqual(["checkout", "hash", "pages", "proof", "proven", "shop", "steps"]);
		expect(result).toEqual({ shop: "fake-shop", hash: recipeHash(validRecipe()), pages: 3, steps: 5, proven: false, proof: null, checkout: [] });
	});

	test("stores the file with mode 0600 in a folder with mode 0700", async () => {
		await save();

		expect(statSync(join(recipesDir(), "fake-shop.json")).mode & 0o777).toBe(0o600);
		expect(statSync(recipesDir()).mode & 0o777).toBe(0o700);
	});

	test("replaces the file of a shop that exists", async () => {
		await save();
		const changed = validRecipe();
		changed.review.buy = "#place-order";
		const result = await save(changed);

		expect(result.hash).toBe(recipeHash(changed));
		expect(savedFiles()).toEqual(["fake-shop.json"]);
		expect(JSON.parse(readFileSync(join(recipesDir(), "fake-shop.json"), "utf8")).review.buy).toBe("#place-order");
	});

	test("exits 1, names the path and stores nothing for a password value", async () => {
		const recipe = validRecipe();
		recipe.pages[0]!.steps[0] = { name: "Password", verb: "fill", target: "#p", value: FAKE_PASSWORD };

		const message = await refused(() => save(recipe));

		expect(message).toContain("recipe.pages[0].steps[0]");
		expect(savedFiles()).toEqual([]);
	});

	test("refuses a card number and an unknown key", async () => {
		const card = validRecipe();
		card.pages[0]!.steps[0] = { name: "Quantity", verb: "fill", target: "#quantity", value: CARD_LIKE };
		expect(await refused(() => save(card))).toContain("recipe.pages[0].steps[0].value");
		expect(await refused(() => save({ ...validRecipe(), extra: true }))).toBe("recipe.extra is not a recipe key");
		expect(savedFiles()).toEqual([]);
	});

	test("refuses a step that acts on a bot check", async () => {
		const recipe = validRecipe();
		recipe.pages[0]!.steps[1] = { name: "Add to cart", verb: "click", target: "iframe[src*=recaptcha]" };

		expect(await refused(() => save(recipe))).toContain("acts on a bot check");
		expect(savedFiles()).toEqual([]);
	});

	test("refuses an origin that is in pw.phi_sites and writes no file", async () => {
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, '[pw]\nphi_sites = ["http://127.0.0.1:4173"]\n');

		expect(await refused(() => save())).toBe("http://127.0.0.1:4173 is in pw.phi_sites. dg snipe does not run on a PHI site.");
		expect(savedFiles()).toEqual([]);
	});

	test("refuses a file that is missing or is not JSON, with no path in the message", async () => {
		const missing = await refused(() => runSnipe("recipe-save", [join(home.root, "none.json")], {}, deps()));
		const notJson = await refused(() => save("{not json"));

		expect(missing).not.toContain(home.root);
		expect(notJson).not.toContain(home.root);
	});
});

describe("dg snipe recipe show", () => {
	test("prints an empty list when no recipe is saved", async () => {
		await runSnipe("recipe-show", [], {}, deps());

		expect(printed()).toEqual({ recipes: [] });
	});

	test("lists each recipe sorted by shop with the summary keys", async () => {
		await save({ ...validRecipe(), shop: "shop-b" });
		await save({ ...validRecipe(), shop: "shop-a" });
		written = [];
		await runSnipe("recipe-show", [], {}, deps());

		const { recipes } = printed();
		expect(recipes.map((item: { shop: string }) => item.shop)).toEqual(["shop-a", "shop-b"]);
		expect(Object.keys(recipes[0]).sort()).toEqual(["checkout", "hash", "origins", "pages", "proof", "proven", "provenAt", "shop", "steps"]);
		expect(recipes[0]).toMatchObject({ origins: ["http://127.0.0.1:4173"], pages: 3, steps: 5, proven: false, provenAt: null });
	});

	test("prints the recipe, its hash and its proof for one shop", async () => {
		await save();
		await updateState(home.paths, (state) => {
			state.proofs["fake-shop"] = { hash: recipeHash(validRecipe()), provenAt: "2027-01-01T00:00:00.000Z", run: "run-1" };
		});
		written = [];
		await runSnipe("recipe-show", ["fake-shop"], {}, { ...deps(), now: () => new Date("2027-01-02T00:00:00Z") });

		const result = printed();
		expect(Object.keys(result).sort()).toEqual(["checkout", "hash", "proof", "proven", "provenAt", "recipe"]);
		expect(result).toMatchObject({ recipe: validRecipe(), hash: recipeHash(validRecipe()), proven: true, provenAt: "2027-01-01T00:00:00.000Z" });
	});

	test("prints proven false for a changed recipe while the state holds the old proof", async () => {
		await save();
		await updateState(home.paths, (state) => {
			state.proofs["fake-shop"] = { hash: recipeHash(validRecipe()), provenAt: "2027-01-01T00:00:00.000Z", run: "run-1" };
		});
		const changed = validRecipe();
		changed.review.buy = "#place-order";
		const saved = await save(changed);
		written = [];
		await runSnipe("recipe-show", ["fake-shop"], {}, deps());

		expect(saved.proven).toBe(false);
		expect(printed()).toMatchObject({ hash: recipeHash(changed), proven: false });
	});

	test("fails for an unknown shop and for a name that is not a shop name", async () => {
		expect(await refused(() => runSnipe("recipe-show", ["nope"], {}, deps()))).toBe("No recipe is saved for nope.");
		expect(await refused(() => runSnipe("recipe-show", ["../state"], {}, deps()))).toContain("shop");
	});

	test("fails on a state file with another version and leaves its bytes alone", async () => {
		await save();
		mkdirSync(join(home.paths.stateDir, "snipe"), { recursive: true });
		const bytes = JSON.stringify({ version: 2, proofs: {}, orders: [] });
		writeFileSync(statePath(), bytes);

		const message = await refused(() => runSnipe("recipe-show", ["fake-shop"], {}, deps()));

		expect(message).toBe("The snipe state file has version 2. This dg reads version 1.");
		expect(readFileSync(statePath(), "utf8")).toBe(bytes);
	});

	test("fails on a state file that is not JSON and never replaces it", async () => {
		mkdirSync(join(home.paths.stateDir, "snipe"), { recursive: true });
		writeFileSync(statePath(), "{broken");

		await refused(() => runSnipe("recipe-show", [], {}, deps()));
		await refused(() => updateState(home.paths, () => {}));

		expect(readFileSync(statePath(), "utf8")).toBe("{broken");
	});
});

describe("the state file", () => {
	test("starts as version 1 with no proofs and no orders, with mode 0600", async () => {
		await updateState(home.paths, (state) => {
			state.proofs.a = { hash: "h", provenAt: "t", run: "r" };
		});
		await updateState(home.paths, (state) => void delete state.proofs.a);

		expect(JSON.parse(readFileSync(statePath(), "utf8"))).toEqual({ version: 1, proofs: {}, orders: [] });
		expect(statSync(statePath()).mode & 0o777).toBe(0o600);
		expect(statSync(join(home.paths.stateDir, "snipe")).mode & 0o777).toBe(0o700);
	});

	test("serializes two changes made at the same time", async () => {
		await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				updateState(home.paths, (state) => {
					state.proofs[`shop-${index}`] = { hash: "h", provenAt: "t", run: "r" };
				}),
			),
		);

		expect(Object.keys(JSON.parse(readFileSync(statePath(), "utf8")).proofs)).toHaveLength(8);
	});
});

describe("no path in any output", () => {
	test("no output and no error of a recipe verb holds the temp home path", async () => {
		await save();
		await runSnipe("recipe-show", [], {}, deps());
		await runSnipe("recipe-show", ["fake-shop"], {}, deps());
		const messages = [
			await refused(() => runSnipe("recipe-show", ["nope"], {}, deps())),
			await refused(() => save({ ...validRecipe(), extra: 1 })),
		];

		for (const text of [...written, ...messages]) expect(text).not.toContain(home.root);
	});
});

describe("dg snipe on the command line", () => {
	test("exits 1 and writes no file for a bad recipe", async () => {
		const file = recipeFile({ ...validRecipe(), version: 2 });
		const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "snipe", "recipe", "save", file], {
			stdout: "pipe",
			stderr: "pipe",
			stdin: "ignore",
			env: { ...process.env, ...home.env, HOME: home.root },
		});
		const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

		expect(code).toBe(1);
		expect(err).toContain("recipe.version must be 1");
		expect(savedFiles()).toEqual([]);
	});

	test("saves and lists a recipe", async () => {
		const run = async (...args: string[]) => {
			const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "snipe", ...args], {
				stdout: "pipe",
				stderr: "pipe",
				stdin: "ignore",
				env: { ...process.env, ...home.env, HOME: home.root },
			});
			const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
			return { out, code };
		};

		expect((await run("recipe", "save", recipeFile())).code).toBe(0);
		const shown = await run("recipe", "show");
		expect(shown.code).toBe(0);
		expect(JSON.parse(shown.out).recipes[0]).toMatchObject({ shop: "fake-shop", proven: false });
	});
});

describe("dg snipe recipe save review.ready notice", () => {
	test("a recipe with no review.ready prints the notice on stderr and still saves", async () => {
		await save();

		expect(logged).toEqual(["no review.ready: payment and shipping are not checked"]);
		expect(printed().shop).toBe("fake-shop");
	});

	test("a recipe with review.ready prints no notice", async () => {
		const recipe = validRecipe();
		recipe.review.ready = [{ name: "payment", target: "#payment-method" }];
		await save(recipe);

		expect(logged).toEqual([]);
	});
});
