import { checkoutId } from "./direct";

/** Where the run is: on the item, between the checkout link and Shop Pay, or on Shop Pay. */
export type Stage = "item" | "link" | "pay";
export type Field = "shop" | "item" | "checkout";

/** The one record of what a run opens. The tab is the one that the run reads now. The checkout is set one time and never follows the page. */
export type Identity = {
	readonly item: string;
	readonly variant: string;
	readonly payOrigin: string;
	tab?: string | undefined;
	checkout?: string;
};

const same = (one: readonly string[], two: readonly string[]): boolean => one.length === two.length && one.every((value, index) => value === two[index]);

/** True for the same path with the same list of values for each named query parameter. The page may add other names. */
function sameItem(item: string, address: string): boolean {
	const [asked, shown] = [new URL(item), new URL(address)];
	return asked.pathname === shown.pathname && [...new Set(asked.searchParams.keys())].every((name) => same(asked.searchParams.getAll(name), shown.searchParams.getAll(name)));
}

/** The first part of an address that does not belong to the run. No other code decides that. */
export function strangeField({ item, payOrigin, checkout }: Identity, stage: Stage, address: string | undefined): Field | undefined {
	if (address === undefined || !URL.canParse(address)) return "shop";
	const { origin } = new URL(address);
	const inShop = origin === new URL(item).origin;
	if (stage === "item") return !inShop ? "shop" : sameItem(item, address) ? undefined : "item";
	if (stage === "pay" ? origin !== payOrigin : !inShop && origin !== payOrigin) return "shop";
	const id = checkoutId(address);
	if (stage === "link") return checkout !== undefined && id !== undefined && id !== checkout ? "checkout" : undefined;
	return id !== undefined && id === checkout ? undefined : "checkout";
}
