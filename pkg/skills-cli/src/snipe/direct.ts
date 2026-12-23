import type { Direct } from "./recipe";

export type ProductRead = { kind: "variant"; id: number } | { kind: "sold-out" } | { kind: "missing" } | { kind: "rate-limited" } | { kind: "unusable"; why: string } | { kind: "unreadable"; why: string };

type Variant = { id: number; available: boolean };

const PRODUCT_PATH = /\/products\/([A-Za-z0-9%_-]+)\/?$/;
const FETCH_STATUS = /^- .* → (\d{1,3}|failed|pending)$/;

/** The product handle in an item address, still URL-encoded. */
export function productHandle(url: string): string | undefined {
	const handle = PRODUCT_PATH.exec(new URL(url).pathname)?.[1];
	try {
		return handle === undefined || decodeURIComponent(handle) === "" ? undefined : handle;
	} catch {
		return undefined;
	}
}

const LIST_KEY = '"variants":[';

/** The characters outside of strings, and each opening quote, with the depth before the character. */
function* structure(text: string): Generator<{ index: number; char: string; depth: number }> {
	let depth = 0;
	let quoted = false;
	for (let index = 0; index < text.length; index++) {
		const char = text[index] as string;
		if (quoted) {
			if (char === "\\") index += 1;
			else if (char === '"') quoted = false;
			continue;
		}
		yield { index, char, depth };
		if (char === '"') quoted = true;
		else if (char === "[" || char === "{") depth += 1;
		else if (char === "]" || char === "}") depth -= 1;
	}
}

/** The index of a `"name":` key at the top level of an object, also when the object was cut later. */
function topLevelKey(text: string, key: string): number {
	if (text.startsWith("{")) for (const { index, depth } of structure(text)) if (depth === 1 && text.startsWith(key, index)) return index;
	return -1;
}

/** The variant list at the top level of a product object, also when the object was cut after that list. */
function topLevelList(text: string): string | undefined {
	const start = topLevelKey(text, LIST_KEY) + LIST_KEY.length - 1;
	if (start < LIST_KEY.length - 1) return undefined;
	for (const { index, char, depth } of structure(text)) if (index > start && char === "]" && depth === 2) return text.slice(start, index + 1);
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

/** The one path of the Shopify Storefront API that dg reads. It needs no token. */
export const STOREFRONT_PATH = "/api/2026-10/graphql.json";
const STOREFRONT_QUERY = "query($handle: String!) { product(handle: $handle) { variants(first: 20) { nodes { id availableForSale } pageInfo { hasNextPage } } } }";
const VARIANT_ID = /^gid:\/\/shopify\/ProductVariant\/(\d+)$/;

/** The request body for the variants of one product. */
export const storefrontBody = (handle: string): string => JSON.stringify({ query: STOREFRONT_QUERY, variables: { handle } });

/** Picks the named variant when it is available, or the only available one. It never takes another variant than the named one. */
function choose(variants: Variant[], addresses: readonly string[], complete: boolean): ProductRead {
	const named = [...new Set(addresses.flatMap((address) => new URL(address).searchParams.getAll("variant")))];
	const open = variants.filter((variant) => variant.available);
	if (named.length > 1) return { kind: "unusable", why: "the item address names more than one variant" };
	if (named.length === 1) {
		const wanted = variants.find((variant) => String(variant.id) === named[0]);
		if (wanted?.available) return { kind: "variant", id: wanted.id };
		if (wanted && open.length === 0 && complete) return { kind: "sold-out" };
		return { kind: "unusable", why: "the variant in the item address is not available" };
	}
	if (!complete) return { kind: "unusable", why: "the product has too many variants" };
	if (open.length === 0) return { kind: "sold-out" };
	if (open.length > 1) return { kind: "unusable", why: `${open.length} variants are available` };
	return { kind: "variant", id: (open[0] as Variant).id };
}

function bodyOf(text: string): string | undefined {
	const lines = text.split("\n");
	const label = lines.findIndex((line, index) => index > lines.indexOf("### Fetch") && line.startsWith("  response body"));
	return label < 0 ? undefined : (lines[label + 1] ?? "").trim();
}

function statusRead(text: string): ProductRead | undefined {
	const status = fetchStatus(text);
	if (status === undefined) return { kind: "unusable", why: "the reply cannot be read" };
	if (status === "429" || status === "430") return { kind: "rate-limited" };
	if (status === "404") return { kind: "missing" };
	return status === "200" ? undefined : { kind: "unusable", why: `the shop answered ${status}` };
}

const UNREADABLE: ProductRead = { kind: "unreadable", why: "the variant list cannot be read" };

type StorefrontReply = {
	errors?: Array<{ extensions?: { code?: unknown } }>;
	data?: { product?: { variants?: { nodes?: unknown; pageInfo?: { hasNextPage?: unknown } } } | null };
};

/** Reads a `fetch --values` reply of the Storefront API. */
export function parseStorefront(text: string, addresses: readonly string[]): ProductRead {
	const bad = statusRead(text);
	if (bad) return bad;
	let reply: StorefrontReply | null;
	try {
		reply = JSON.parse(bodyOf(text) ?? "") as StorefrontReply | null;
	} catch {
		return UNREADABLE;
	}
	if (reply?.errors !== undefined) {
		const limited = Array.isArray(reply.errors) && reply.errors.some((error) => error?.extensions?.code === "THROTTLED");
		return limited ? { kind: "rate-limited" } : UNREADABLE;
	}
	const list = reply?.data?.product?.variants;
	const more = list?.pageInfo?.hasNextPage;
	if (!Array.isArray(list?.nodes) || list.nodes.length === 0 || typeof more !== "boolean") return UNREADABLE;
	const variants = list.nodes.map((node: { id?: unknown; availableForSale?: unknown } | null) => ({
		id: Number(typeof node?.id === "string" ? VARIANT_ID.exec(node.id)?.[1] : undefined),
		available: node?.availableForSale,
	}));
	return variants.every(isVariant) ? choose(variants, addresses, !more) : UNREADABLE;
}

/** The cart address that dg reads before a run. */
export const CART_PATH = "/cart.js";
const COUNT_KEY = '"item_count":';

export type CartRead = { kind: "count"; items: number } | { kind: "rate-limited" } | { kind: "not-known" };

/** Reads the number of items in a `fetch --values` reply of the cart. The text of the items is not used. */
export function parseCart(text: string): CartRead {
	const bad = statusRead(text);
	if (bad) return { kind: bad.kind === "rate-limited" ? "rate-limited" : "not-known" };
	const body = bodyOf(text) ?? "";
	const key = topLevelKey(body, COUNT_KEY);
	const found = key < 0 ? undefined : /^(\d+)[,}]/.exec(body.slice(key + COUNT_KEY.length))?.[1];
	return found === undefined ? { kind: "not-known" } : { kind: "count", items: Number(found) };
}

/** Reads a `fetch --values` reply for a product address. A body that was cut still counts when its whole variant list is there. */
export function parseProduct(text: string, addresses: readonly string[] = []): ProductRead {
	const bad = statusRead(text);
	if (bad) return bad;
	const variants = variantsOf(bodyOf(text) ?? "");
	if (!Array.isArray(variants) || variants.length === 0 || !variants.every(isVariant)) return UNREADABLE;
	return choose(variants, addresses, true);
}

export const checkoutLink = (kind: Direct, origin: string, variant: number): string => `${origin}/cart/${variant}:1${kind === "shopify-cart-link" ? "?payment=shop_pay" : ""}`;

const CHECKOUT_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?checkouts?\/./i;

/** True for a Shopify checkout page on the shop itself. */
export const isCheckoutPage = (url: string): boolean => CHECKOUT_PATH.test(new URL(url).pathname);
