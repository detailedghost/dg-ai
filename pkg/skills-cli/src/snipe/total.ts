const AMOUNT = /^\d+(\.\d{1,2})?$/;

/** Reads an order total label as an integer count of minor units, or `undefined` when the label is not one clear amount. */
export function parseTotal(label: string, format: { currency: string; decimal: "." | "," }): number | undefined {
	if (!label.includes(format.currency) || label.endsWith("…")) return undefined;
	if ((label.match(/\d[\d.,]*/g) ?? []).length !== 1) return undefined;
	const kept = label.replace(/[^\d.,]/g, "");
	const plain = format.decimal === "." ? kept.replaceAll(",", "") : kept.replaceAll(".", "").replace(",", ".");
	return amountToMinor(plain);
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
