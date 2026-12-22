import type { Direct } from "./recipe";

export type ProductRead = { kind: "variant"; id: number } | { kind: "sold-out" } | { kind: "rate-limited" } | { kind: "unusable"; why: string };

type Variant = { id: number; available: boolean };

const PRODUCT_PATH = /\/products\/([A-Za-z0-9%_-]+)\/?$/;
const FETCH_STATUS = /^- .* → (\d{1,3}|failed|pending)$/;

/** The product handle in an item address, still URL-encoded. */
export function productHandle(url: string): string | undefined {
	return PRODUCT_PATH.exec(new URL(url).pathname)?.[1];
}

const LIST_KEY = '"variants":[';

/** The variant list at the top level of a product object, also when the object was cut after that list. */
function topLevelList(text: string): string | undefined {
	if (!text.startsWith("{")) return undefined;
	let depth = 0;
	let quoted = false;
	let start = -1;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (quoted) {
			if (char === "\\") index += 1;
			else if (char === '"') quoted = false;
			continue;
		}
		if (start < 0 && depth === 1 && text.startsWith(LIST_KEY, index)) {
			start = index + LIST_KEY.length - 1;
			index = start;
			depth = 2;
			continue;
		}
		if (char === '"') quoted = true;
		else if (char === "[" || char === "{") depth += 1;
		else if (char === "]" || char === "}") {
			depth -= 1;
			if (start >= 0 && depth === 1) return text.slice(start, index + 1);
		}
	}
	return undefined;
}

function variantsOf(body: string): unknown {
	try {
		return (JSON.parse(body) as { variants?: unknown } | null)?.variants;
	} catch {}
	try {
		return JSON.parse(topLevelList(body) ?? "");
	} catch {
		return undefined;
	}
}

const isVariant = (value: unknown): value is Variant => {
	const { id, available } = (value ?? {}) as Partial<Variant>;
	return Number.isSafeInteger(id) && (id as number) > 0 && typeof available === "boolean";
};

/** True unless the address names another variant. */
export function fitsVariant(url: string, id: number): boolean {
	return new URL(url).searchParams.getAll("variant").every((named) => named === String(id));
}

/** The HTTP status in a `fetch` reply. */
export function fetchStatus(text: string): string | undefined {
	const lines = text.split("\n");
	const head = lines.indexOf("### Fetch");
	return head < 0 ? undefined : lines.slice(head + 1).map((line) => FETCH_STATUS.exec(line)?.[1]).find((found) => found !== undefined);
}

/** Reads a `fetch --values` reply for a product address. A body that was cut still counts when its whole variant list is there. */
export function parseProduct(text: string): ProductRead {
	const lines = text.split("\n");
	const head = lines.indexOf("### Fetch");
	const status = fetchStatus(text);
	if (status === undefined) return { kind: "unusable", why: "the reply cannot be read" };
	if (status === "429") return { kind: "rate-limited" };
	if (status !== "200") return { kind: "unusable", why: `the shop answered ${status}` };
	const label = lines.findIndex((line, index) => index > head && line.startsWith("  response body"));
	const variants = label < 0 ? undefined : variantsOf((lines[label + 1] ?? "").trim());
	if (!Array.isArray(variants) || variants.length === 0 || !variants.every(isVariant)) return { kind: "unusable", why: "the variant list cannot be read" };
	const open = variants.filter((variant) => variant.available);
	if (open.length === 0) return { kind: "sold-out" };
	if (open.length > 1) return { kind: "unusable", why: `${open.length} variants are available` };
	return { kind: "variant", id: (open[0] as Variant).id };
}

export const checkoutLink = (kind: Direct, origin: string, variant: number): string => `${origin}/cart/${variant}:1${kind === "shopify-cart-link" ? "?payment=shop_pay" : ""}`;

const CHECKOUT_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?checkouts?\/./i;

/** True for a Shopify checkout page on the shop itself. */
export const isCheckoutPage = (url: string): boolean => CHECKOUT_PATH.test(new URL(url).pathname);
