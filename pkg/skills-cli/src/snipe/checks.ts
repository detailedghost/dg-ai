import type { CartState, VariantState } from "./direct";
import type { Field } from "./identity";
import { fitsText } from "./recipe";

type Check<F> = { name: string; reason: string; holds: (facts: F) => boolean };
export type Fault = { name: string; reason: string };

export const faultOf = <F>(checks: readonly Check<F>[], facts: F): Fault | undefined => checks.find((check) => !check.holds(facts));

/** What shows just before the checkout link opens. `undefined` means not known, and no check holds then. */
export type LinkFacts = { strange: Field | null | undefined; steady: boolean | undefined; cart: CartState | undefined; variant: VariantState | undefined };

/** Everything that must be true before the checkout link opens. A product file that is too long to read does not stop it, because Shop Pay shows if the item can be bought. */
export const LINK_CHECKS: readonly Check<LinkFacts>[] = [
	{ name: "rate limit", reason: "challenge", holds: ({ cart, variant }) => cart !== "limited" && variant !== "limited" },
	{ name: "identity", reason: "page-changed", holds: ({ strange }) => strange === null },
	{ name: "page", reason: "page-changed", holds: ({ steady }) => steady === true },
	{ name: "cart", reason: "cart-not-empty", holds: ({ cart }) => cart !== "full" },
	{ name: "cart read", reason: "cart-not-known", holds: ({ cart }) => cart === "empty" },
	{ name: "variant", reason: "variant-not-listed", holds: ({ variant }) => variant !== "not-listed" },
	{ name: "product", reason: "product-not-known", holds: ({ variant }) => variant !== undefined && variant !== "no-answer" },
	{ name: "stock", reason: "not-available", holds: ({ variant }) => variant === "available" || variant === "unreadable" },
];

/** The order from one read of the Shop Pay page. */
export type OrderFacts = {
	missing: readonly string[] | undefined;
	/** The text of each `review.ready` target. */
	ready: readonly (string | undefined)[];
	item: string | undefined;
	quantity: number | undefined;
	total: number | undefined;
	wanted: string;
};

/** True for `1`, alone or as in `Quantity: 1`, `Qty 1`, `x1` and `1 item`. Each other word or sign can give the 1 another meaning. */
export const isOneUnit = (shown: string): boolean => /^(?:(?:quantity|qty\.?)\s*:?\s*)?[x×]?\s*1(?:\s*[x×]|\s+item)?$/i.test(shown.trim());

/** What the Shop Pay page must show in each run, also in a test drive. */
export const ORDER_CHECKS: readonly Check<OrderFacts>[] = [
	{ name: "ready", reason: "checkout-not-ready", holds: ({ missing }) => missing?.length === 0 },
	{ name: "item", reason: "item-not-confirmed", holds: ({ item, wanted }) => fitsText(item, wanted) },
	{ name: "quantity", reason: "quantity-not-one", holds: ({ quantity }) => quantity === 1 },
	{ name: "total", reason: "total-unreadable", holds: ({ total }) => total !== undefined },
];
