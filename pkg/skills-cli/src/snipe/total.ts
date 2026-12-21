const AMOUNT = /^\d+(\.\d{1,2})?$/;

const CODES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Reads an order total label as an integer count of minor units, or `undefined` when the label is not one clear amount. */
export function parseTotal(label: string, format: { currency: string; decimal: "." | "," }): number | undefined {
	const group = format.decimal === "." ? "," : ".";
	const amount = `(\\d{1,3}(?:[${group}]\\d{3})+|\\d+)(?:[${format.decimal}](\\d{1,2}))?`;
	const currency = escaped(format.currency);
	const words = "[^\\d.,()\\-\u2212]*?";
	const match =
		new RegExp(`^${words}${currency}\\s*${amount}(?:\\s*([A-Z]{3}))?$`).exec(label.trim()) ??
		new RegExp(`^(?:${words}\\s)?${amount}\\s*${currency}(?:\\s*([A-Z]{3}))?$`).exec(label.trim());
	if (!match || (match[3] !== undefined && !CODES.has(match[3]))) return undefined;
	return amountToMinor(`${(match[1] as string).replaceAll(group, "")}${match[2] === undefined ? "" : `.${match[2]}`}`);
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
