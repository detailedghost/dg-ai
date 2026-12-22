/** The exact origins where a shop hands over to a payment page. dg reads only the tab address there. */
const PAYMENT_ORIGINS: ReadonlySet<string> = new Set(["https://shop.app", "https://www.paypal.com"]);

export const isPaymentOrigin = (origin: string): boolean => PAYMENT_ORIGINS.has(origin);

const SELECTED = /^- \[selected\] \d+: (?:.* — )?(https?:\/\/\S+)$/;

/** The address of the selected tab in a `tabs` reply; undefined when it is not a web page. */
export function selectedAddress(text: string): string | undefined {
	const lines = text.split("\n");
	if (lines[0] !== "### Tabs") return undefined;
	const found = lines.flatMap((line) => SELECTED.exec(line)?.[1] ?? []);
	return found.length === 1 && URL.canParse(found[0] as string) ? found[0] : undefined;
}
