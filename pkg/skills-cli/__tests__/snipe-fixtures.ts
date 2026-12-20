import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import type { Recipe } from "../src/snipe/recipe";
import { fenceEnv } from "./fence-env";

export const FAKE_ORIGIN = "http://127.0.0.1:4173";
export const FAKE_PASSWORD = "not-a-real-password";
export const CARD_LIKE = "4111 1111 1111 1111";
export const CARD_LIKE_DASHED = "4111-1111-1111-1111";
export const TOKEN_LIKE = "sk8Ab3xK9mQ2wZ7pL4nT";

export function validRecipe(): Recipe {
	return {
		version: 1,
		shop: "fake-shop",
		origins: [FAKE_ORIGIN],
		signedIn: "#account-menu",
		signIn: [
			{ name: "Email", verb: "fill", target: "#email", value: "buyer@example.test" },
			{ name: "Password", verb: "fill", target: "#sign-in-field", credential: "pw/shop.example.test/login" },
			{ name: "Sign in", verb: "click", target: "#sign-in" },
		],
		drop: { reload: true },
		pages: [
			{
				name: "item",
				steps: [
					{ name: "Quantity", verb: "fill", target: "#quantity", value: "2" },
					{ name: "Add to cart", verb: "click", target: "#add-to-cart" },
				],
			},
			{ name: "cart", steps: [{ name: "Checkout", verb: "click", target: "#checkout" }] },
			{
				name: "checkout",
				steps: [
					{ name: "Terms", verb: "check", target: "#terms" },
					{ name: "Continue", verb: "click", target: "#continue" },
				],
			},
		],
		stopIf: [{ name: "Security code prompt", target: "#security-code" }],
		review: {
			total: { target: "#order-total", currency: "$", decimal: "." },
			buy: "#buy",
			confirmation: "#confirmation",
		},
	};
}

export type TempHome = {
	root: string;
	env: Record<string, string>;
	paths: DgPaths;
	cleanup: () => void;
};

export function tempHome(): TempHome {
	const root = mkdtempSync(join(tmpdir(), "dg-snipe-"));
	const env = { DG_HOME: join(root, "dg"), ...fenceEnv() };
	return { root, env, paths: resolveDgPaths({ env }), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
