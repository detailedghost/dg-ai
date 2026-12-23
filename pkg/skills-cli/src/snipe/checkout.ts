import type { Sleep } from "./driver";
import { type CheckoutTargets, plainWord } from "./recipe";
import { formatAmount, parseTotal } from "./total";

/** The controls that a Shopify checkout page draws on the shop itself. A page that only sends the tab on has none of them. */
export const CHECKOUT_FORM = '#checkout-pay-button, input[name="email"], input[type="radio"][name*="payment"]';

const METHOD_TARGETS = {
	card: 'iframe[name*="card-fields"]',
	"shop-pay": 'shop-pay-wallet-button, [id*="shop-pay" i], [aria-label*="Shop Pay" i]',
	paypal: '[id*="paypal" i], iframe[title*="PayPal" i], [aria-label*="PayPal" i]',
	"google-pay": '[id*="google-pay" i], iframe[title*="Google Pay" i], [aria-label*="Google Pay" i]',
	"apple-pay": 'apple-pay-button, [id*="apple-pay" i], [aria-label*="Apple Pay" i]',
} as const;

export type PaymentMethod = keyof typeof METHOD_TARGETS;
const METHODS = Object.keys(METHOD_TARGETS) as PaymentMethod[];

/** `null` means not known. A method that is not in `methods` is not known either: it can load late or be in a frame. */
export type ShopOrder = { item: string | null; quantity: number | null; total: string | null; totalFinal: boolean };
export type CheckoutReport = ShopOrder & { type: "shop-page" | "shop-pay"; methods: PaymentMethod[]; notKnown: PaymentMethod[]; fault: string | null };

export type CheckoutPage = { count(target: string): Promise<{ matches: number; label: string | undefined }>; now(): Date; sleep: Sleep };
export type OrderWant = { words: readonly string[]; maxMinor: number | undefined };
/** `known` is a total that an earlier check of the same page found final; one equal read is then enough. */
export type OrderWait = { ms: number; endOnPending?: boolean; known?: number };

export const SETTLE_MS = 1_500;
const POLL_MS = 250;

const all = async (page: CheckoutPage, targets: readonly string[]): Promise<number> => {
	let found = 0;
	for (const target of targets) found += (await page.count(target)).matches;
	return found;
};

async function readTotal(page: CheckoutPage, targets: CheckoutTargets): Promise<number | undefined> {
	const shown = await page.count(targets.total.target);
	return shown.matches === 1 && shown.label !== undefined ? parseTotal(shown.label, targets.total) : undefined;
}

/** Waits until the total stays the same for 1.5 s with no pending part. Without `pending` in the recipe, a total is never final. */
async function settledTotal(page: CheckoutPage, targets: CheckoutTargets, wait: OrderWait): Promise<{ minor: number | undefined; final: boolean }> {
	const deadline = page.now().getTime() + wait.ms;
	let last: number | undefined;
	let since = page.now().getTime();
	let wasPending = true;
	let steady = true;
	for (;;) {
		const pending = targets.pending === undefined || (await all(page, targets.pending)) > 0;
		const minor = await readTotal(page, targets);
		const now = page.now().getTime();
		if (minor !== last || pending || wasPending) since = now;
		last = minor;
		wasPending = pending;
		steady &&= !pending && minor === wait.known;
		if (minor !== undefined && !pending && (steady || now - since >= SETTLE_MS)) return { minor, final: true };
		if (now >= deadline || targets.pending === undefined || (pending && wait.endOnPending)) return { minor, final: false };
		await page.sleep(POLL_MS);
	}
}

async function readQuantity(page: CheckoutPage, target: string | undefined): Promise<number | null> {
	if (target === undefined) return null;
	const { matches, label } = await page.count(target);
	if (matches !== 1) return null;
	const digits = label?.match(/\d+/g) ?? [];
	return digits.length === 0 ? 1 : digits.length === 1 ? Number(digits[0]) : null;
}

/**
 * Reads the order on the checkout page of the shop and gives the first fault: the item, a quantity that is not 1, or a total that is not final or over the limit.
 * A payment step must call this just before its one click and must not click unless `fault` is null.
 */
export async function checkShopOrder(page: CheckoutPage, targets: CheckoutTargets, want: OrderWant, wait: OrderWait): Promise<{ order: ShopOrder; minor: number | undefined; fault: string | null }> {
	const settled = await settledTotal(page, targets, wait);
	const line = targets.item === undefined ? undefined : await page.count(targets.item.target);
	const item = line?.matches === 1 ? (line.label ?? null) : null;
	const quantity = await readQuantity(page, targets.quantity);
	const minor = await readTotal(page, targets);
	const totalFinal = settled.final && minor === settled.minor && targets.pending !== undefined && (await all(page, targets.pending)) === 0;
	const order: ShopOrder = { item, quantity, total: minor === undefined ? null : formatAmount(minor), totalFinal };

	const words = want.words.map(plainWord).filter((word) => word !== "");
	const shown = plainWord(item ?? "");
	const fault =
		words.length === 0 || !words.every((word) => shown.includes(word))
			? "item-not-confirmed"
			: quantity !== 1
				? "quantity-not-one"
				: minor === undefined
					? "total-unreadable"
					: !totalFinal
						? "total-not-final"
						: want.maxMinor === undefined
							? "no-max-total"
							: minor > want.maxMinor
								? "over-max-total"
								: null;
	return { order, minor, fault };
}

/** Looks for the payment methods until each one is found or the time is over. A found element says only that it is in the page. */
export async function readMethods(page: CheckoutPage, ms: number): Promise<Pick<CheckoutReport, "methods" | "notKnown">> {
	const deadline = page.now().getTime() + ms;
	const found = new Set<PaymentMethod>();
	for (;;) {
		for (const method of METHODS) if (!found.has(method) && (await page.count(METHOD_TARGETS[method])).matches > 0) found.add(method);
		if (found.size === METHODS.length || page.now().getTime() >= deadline) break;
		await page.sleep(POLL_MS);
	}
	return { methods: METHODS.filter((method) => found.has(method)), notKnown: METHODS.filter((method) => !found.has(method)) };
}
