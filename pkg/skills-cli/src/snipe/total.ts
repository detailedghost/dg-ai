const AMOUNT = /^\d+(\.\d{1,2})?$/;

const CODES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));
const SYMBOL_CODE: Readonly<Record<string, string>> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when the words around the amount name another currency than the one of the recipe. */
function otherCurrency(words: string, currency: string): boolean {
	const own = SYMBOL_CODE[currency] ?? currency;
	return /\p{Sc}/u.test(words) || (words.match(/[A-Za-z]+/g) ?? []).map((word) => word.toUpperCase()).some((word) => CODES.has(word) && word !== own);
}

/** Reads an order total label as an integer count of minor units, or `undefined` when the label is not one clear amount in the currency of the recipe. */
export function parseTotal(label: string, format: { currency: string; decimal: "." | "," }): number | undefined {
	const group = format.decimal === "." ? "," : ".";
	const amount = `(\\d{1,3}(?:[${group}]\\d{3})+|\\d+)(?:[${format.decimal}](\\d{1,2}))?`;
	const currency = escaped(format.currency);
	const words = "[^\\p{N}.,()\\-\u2212]*?";
	const code = "(?:\\s*([A-Za-z]{3}))?";
	const match =
		new RegExp(`^(${words})(?<![A-Za-z])${currency}\\s*${amount}${code}$`, "u").exec(label.trim()) ??
		new RegExp(`^((?:${words}\\s)?)${amount}\\s*${currency}${code}$`, "u").exec(label.trim());
	if (!match) return undefined;
	const [, before = "", whole = "", cents, after] = match;
	if ((after !== undefined && !CODES.has(after.toUpperCase())) || otherCurrency(`${before} ${after ?? ""}`, format.currency)) return undefined;
	return amountToMinor(`${whole.replaceAll(group, "")}${cents === undefined ? "" : `.${cents}`}`);
}

/** Reads a plain amount such as `250` or `249.99` as an integer count of minor units. */
export function amountToMinor(plain: string): number | undefined {
	if (!AMOUNT.test(plain)) return undefined;
	const [whole = "", cents = ""] = plain.split(".");
	const minor = Number(whole) * 100 + Number(cents.padEnd(2, "0"));
	return Number.isSafeInteger(minor) ? minor : undefined;
}

export function formatAmount(minor: number): string {
	return `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}
