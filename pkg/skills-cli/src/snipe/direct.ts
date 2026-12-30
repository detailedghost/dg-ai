const LOCALE = "/[a-z]{2,3}(?:-[a-z0-9]{2,4})?";
const PRODUCT_PATH = new RegExp(`^(${LOCALE})?(?:/collections/[^/]+)?/products/([A-Za-z0-9%_-]+)/?$`, "i");
const CHECKOUT_ID = new RegExp(`^(?:${LOCALE})?/checkouts?(?:/\\d+)?(/cn/[A-Za-z0-9_-]{8,})(?:/|$)`, "i");
const FILE_TYPE = /json|javascript/i;
const PAGE_TYPE = /html/i;
const FETCH_STATUS = /^- .* → (\d{1,3}|failed|pending)$/;

export const SHOP_PAY_ORIGIN = "https://shop.app";

/** The product name in an address, still URL-encoded. */
export const productHandle = (url: string): string | undefined => PRODUCT_PATH.exec(new URL(url).pathname)?.[2];

/** The part for the language and country before the path of a product, such as `/en-us`, or nothing. */
export const shopRoot = (url: string): string => PRODUCT_PATH.exec(new URL(url).pathname)?.[1] ?? "";

/** A part of an address without URL encoding, or as it is when the encoding is not valid. */
export function decoded(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/** The product name in one form for each way to write it. */
export const plainHandle = (handle: string): string => decoded(handle).normalize("NFC").toLowerCase();

/** The part of a checkout address that names one checkout. */
export const checkoutId = (url: string): string | undefined => CHECKOUT_ID.exec(new URL(url).pathname)?.[1];

export const checkoutLink = (item: string, variant: string): string => `${new URL(item).origin}${shopRoot(item)}/cart/${variant}:1?payment=shop_pay`;

/** `unreadable`: a product file that was cut and does not show if it has the variant. */
export type VariantState = "available" | "unavailable" | "not-listed" | "unreadable" | "limited" | "no-answer";
export type CartState = "empty" | "full" | "limited" | "unknown";

function reply(text: string): { status: string | undefined; type: string; body: string } {
	const lines = text.split("\n");
	const rest = lines.slice(lines.indexOf("### Fetch") + 1);
	const label = rest.findIndex((line) => line.startsWith("  response body: "));
	return { status: rest.map((line) => FETCH_STATUS.exec(line)?.[1]).find((found) => found !== undefined), type: rest[label] ?? "", body: label < 0 ? "" : (rest[label + 1] ?? "").trim() };
}

const parse = (body: string): Record<string, unknown> | undefined => {
	try {
		const value: unknown = JSON.parse(body);
		return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
};

/** True when the shop refuses the request, or gives a web page in place of the file. A 404 page only says that there is no file. */
const isLimited = ({ status, type }: ReturnType<typeof reply>): boolean => ["403", "429", "430"].includes(status ?? "") || (status !== "404" && PAGE_TYPE.test(type));

const isListed = (value: unknown): value is { id: number; available: boolean } =>
	typeof value === "object" && value !== null && "id" in value && typeof value.id === "number" && "available" in value && typeof value.available === "boolean";

/** The whole entries of the `variants` list at the top of a product file that was cut, and if the list has its end. */
function cutList(body: string): { entries: unknown[]; ended: boolean } {
	const entries: unknown[] = [];
	const open = { entries, ended: false };
	let [depth, list, entry] = [0, false, 0];
	for (let at = 0; at < body.length; at++) {
		const sign = body[at] as string;
		if (sign === '"') {
			const text = /"(?:[^"\\]|\\.)*"/y;
			text.lastIndex = at;
			const [found] = text.exec(body) ?? [];
			if (found === undefined) return open;
			at += found.length - 1;
			if (depth === 1 && !list && found === '"variants"' && /^\s*:\s*\[/.test(body.slice(at + 1, at + 100))) list = true;
		} else if ("{[".includes(sign)) {
			depth += 1;
			if (list && depth === 3) entry = at;
		} else if ("}]".includes(sign)) {
			depth -= 1;
			if (list && depth === 2) {
				const whole = parse(body.slice(entry, at + 1));
				if (whole === undefined) return open;
				entries.push(whole);
			}
			if (list && depth === 1) return { entries, ended: true };
		}
	}
	return open;
}

/** Reads one variant in a `fetch --values` reply of the product file. */
export function readVariant(text: string, variant: string): VariantState {
	const file = reply(text);
	const { status, type, body } = file;
	if (isLimited(file)) return "limited";
	if (status === "404") return "unavailable";
	if (status !== "200" || !FILE_TYPE.test(type)) return "no-answer";
	const cut = body.endsWith("…");
	const list = parse(body)?.variants;
	const { entries, ended } = cut ? cutList(body) : { entries: Array.isArray(list) ? list : [], ended: true };
	const whole = ended && entries.length > 0 && entries.every(isListed);
	if (!cut && !whole) return "no-answer";
	const available = entries.filter(isListed).find(({ id }) => String(id) === variant)?.available;
	return available === undefined ? (whole ? "not-listed" : "unreadable") : available ? "available" : "unavailable";
}

/** Reads a `fetch --values` reply of the cart. */
export function readCart(text: string): CartState {
	const file = reply(text);
	const { status, body } = file;
	if (isLimited(file)) return "limited";
	const items = status === "200" ? parse(body)?.item_count : undefined;
	return typeof items === "number" ? (items === 0 ? "empty" : "full") : "unknown";
}
