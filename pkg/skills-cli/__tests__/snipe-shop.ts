export const SHOP_ORIGIN = "http://127.0.0.1:4173";
export const OTHER_ORIGIN = "https://other.example.test";

export type ShopState = {
	releaseAt: number;
	signedIn: boolean;
	cart: number;
	orders: number;
	total: string;
	soldOut: boolean;
	captchaOn: string | undefined;
	rateLimited: boolean;
	offSite: boolean;
	queueOn: string | undefined;
	offSiteOn: string | undefined;
	promptOn: string | undefined;
	payment: boolean;
	qty: number;
	disabledUntil: number;
	rateLimitAt: number;
	offSiteAt: number;
	listOffSite: boolean;
	selfUpdating: boolean;
	listSlash: boolean;
	listDecoy: boolean;
	buyDisabled: boolean;
	noConfirmation: boolean;
	confirmationOnReview: boolean;
	challengePath: string | undefined;
	variants: Array<{ id: number; available: boolean }>;
	variantsAt: number;
	productStatus: number;
	productNote: string;
	/** The web page that comes in place of the product file. */
	productPage: string | undefined;
	cartFile: number;
	checkoutTo: string;
	payTo: string;
	pay: Partial<PayPage>;
	/** The first part of each address of the shop, such as `/en-us`. */
	locale: string;
};

/** What the fake Shop Pay page shows. */
export type PayPage = { lines: string[]; quantity: number; total: string; card: boolean; button: boolean; extra: string };

export type ShopRequest = {
	method: "GET" | "POST";
	path: string;
	form?: Record<string, string>;
	now: number;
};

export type ShopResponse = { status: number; location?: string; html?: string; json?: string };

export function newShopState(overrides: Partial<ShopState> = {}): ShopState {
	return {
		releaseAt: 0,
		signedIn: true,
		cart: 0,
		orders: 0,
		total: "$123.45",
		soldOut: false,
		captchaOn: undefined,
		rateLimited: false,
		offSite: false,
		queueOn: undefined,
		offSiteOn: undefined,
		promptOn: undefined,
		payment: true,
		qty: 1,
		disabledUntil: 0,
		rateLimitAt: 0,
		offSiteAt: 0,
		listOffSite: false,
		selfUpdating: false,
		listSlash: false,
		listDecoy: false,
		buyDisabled: false,
		noConfirmation: false,
		confirmationOnReview: false,
		challengePath: undefined,
		variants: [{ id: 7, available: true }, { id: 1004522, available: true }],
		variantsAt: 0,
		productStatus: 200,
		productNote: "",
		productPage: undefined,
		cartFile: 200,
		checkoutTo: "https://shop.app/checkout/7/cn/example1",
		payTo: `${SHOP_ORIGIN}/checkouts/cn/example1/thank-you`,
		pay: {},
		locale: "",
		...overrides,
	};
}

const page = (title: string, body: string): ShopResponse => ({
	status: 200,
	html: `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`,
});
const redirect = (location: string): ShopResponse => ({ status: 302, location });
const form = (action: string, fields: string, button: string): string =>
	`<form method="post" action="${action}">${fields}${button}</form>`;

const PROMPT = '<div id="security-code">Enter the security code</div>';

function listPage(request: ShopRequest, state: ShopState): ShopResponse {
	const account = state.signedIn
		? '<a id="account-menu" href="/account">Account</a>'
		: '<a id="sign-in-link" href="/sign-in">Sign in</a>';
	const link = request.now >= state.releaseAt ? `<a href="${state.listOffSite ? `${OTHER_ORIGIN}/item` : "/item"}">Item A</a>` : "";
	return page("New arrivals", `<h1>New arrivals</h1>${account}${state.listDecoy && link ? '<a href="/wait">Item A Accessories</a>' : ""}${link}`);
}

function itemPage(request: ShopRequest, state: ShopState): ShopResponse {
	if (state.offSite || (state.offSiteAt > 0 && request.now >= state.offSiteAt)) return redirect(`${OTHER_ORIGIN}/item`);
	if (state.captchaOn === "item") return redirect("/captcha");
	if (state.rateLimited || (state.rateLimitAt > 0 && request.now >= state.rateLimitAt)) return { ...page("Too many requests", "<p>Slow down.</p>"), status: 429 };
	const account = state.signedIn
		? '<a id="account-menu" href="/account">Account</a>'
		: '<a id="sign-in-link" href="/sign-in">Sign in</a>';
	const live = request.now >= state.releaseAt;
	const buyable = live && !state.soldOut;
	const locked = live && request.now < state.disabledUntil;
	const controls = locked
		? '<button id="add-to-cart" type="button" disabled>Add to cart</button>'
		: buyable
		? form(
				"/add",
				'<input id="quantity" name="quantity" type="number" value="1">',
				'<button id="add-to-cart" type="submit">Add to cart</button>',
			)
		: `<p>${live ? "Sold out" : "Not released"}</p>`;
	return page("Item A", `<h1>Item A</h1>${account}<a href="/item?product=2">Item B</a>${controls}${state.promptOn === "item" ? PROMPT : ""}`);
}

function guarded(name: string, state: ShopState, render: () => ShopResponse): ShopResponse {
	if (state.captchaOn === name) return redirect(state.challengePath ?? "/captcha");
	if (state.queueOn === name) return redirect("/wait");
	if (state.offSiteOn === name) return redirect(`${OTHER_ORIGIN}/${name}`);
	if (!state.signedIn) return redirect("/sign-in");
	const response = render();
	return state.promptOn === name && response.html ? { ...response, html: response.html.replace("</body>", `${PROMPT}</body>`) } : response;
}

function reviewBody(state: ShopState): string {
	const payment = state.payment ? '<p id="payment-method">Saved payment method</p>' : "";
	const quantity = state.qty === 1 ? '<span class="qty-one">1 item</span>' : `<span class="qty-many">${state.qty} items</span>`;
	return `<p id="order-total">${state.total}</p>${payment}<p id="ship-to">Saved shipping address</p><p id="ship-method">Standard shipping</p>${quantity}${state.confirmationOnReview ? '<p id="confirmation">Order placed</p>' : ""}${form("/buy", "", `<button id="buy" type="submit"${state.buyDisabled ? " disabled" : ""}>Buy</button>`)}`;
}

/** The fake Shop Pay page on its own origin. */
export function payFetch({ method, path }: ShopRequest, state: ShopState): ShopResponse {
	if (method === "POST" && path === "/pay") {
		state.orders += 1;
		return redirect(state.payTo);
	}
	if (path === "/") return page("Shop", "<h1>Shop</h1>");
	if (path !== "/checkout/7/cn/example1") return page("Checkout", '<p id="confirmation">Order placed</p>');
	const { lines, quantity, total, card, button, extra } = { lines: ["Item A Extra-Large"], quantity: 1, total: "$123.45", card: true, button: true, extra: "", ...state.pay };
	return page(
		"Pay",
		`${lines.map((line) => `<p class="pay-line">${line}</p>`).join("")}<span class="pay-qty" data-count="${quantity}">${quantity}</span><p id="pay-total">${total}</p>${card ? '<p id="pay-card">Saved card</p>' : ""}<p id="pay-address">Saved address</p>${extra}${button ? form("/pay", "", '<button id="pay-now" type="submit">Pay now</button>') : ""}`,
	);
}

/** One fake shop: the specs call it in process and scripts/snipe-fake-shop.ts serves the same function over HTTP. */
export function shopFetch(request: ShopRequest, state: ShopState): ShopResponse {
	const { method } = request;
	const local = request.path.startsWith(`${state.locale}/`);
	if (!local && /^\/(?:cart|products)\b/.test(request.path)) return { ...page("Not found", "<p>Not found.</p>"), status: 404 };
	const path = local ? request.path.slice(state.locale.length) : request.path;
	if (method === "GET") {
		const link = /^\/cart\/(\d+):1$/.exec(path);
		if (link) {
			const open = state.variants.some(({ id, available }) => id === Number(link[1]) && available && request.now >= state.variantsAt);
			if (open) state.cart = 1;
			return redirect(open ? state.checkoutTo : "/cart");
		}
		if (path === "/cart.js") return { status: state.cartFile, json: JSON.stringify({ token: "example", item_count: state.cart, items: [] }) };
		if (path === "/products/item-a.js" && state.productPage !== undefined) return { status: state.productStatus, html: state.productPage };
		if (path === "/products/item-a.js")
			return {
				status: request.now < state.releaseAt ? 404 : state.productStatus,
				json: JSON.stringify({ id: 3, description: state.productNote, available: true, variants: state.variants.map(({ id, available }) => ({ id, title: "One", featured_image: { id: 5 }, available: available && request.now >= state.variantsAt })) }),
			};
		if (path === "/products/item-a") return itemPage(request, state);
		if (path === "/checkouts/cn/example1") return page("Checkout", "<h1>Checkout</h1>");
		if (path.endsWith("/thank-you")) return page("Thank you", '<p id="confirmation">Order placed</p>');
		switch (path) {
			case "/item":
				return itemPage(request, state);
			case "/new":
				return state.listSlash ? redirect("/new/") : listPage(request, state);
			case "/old-item":
				return redirect("/item");
			case "/moved":
				return redirect("/new/");
			case "/new/":
				return listPage(request, state);
			case "/cart":
				return guarded("cart", state, () =>
					page("Cart", form("/to-checkout", "", '<button id="checkout" type="submit">Checkout</button>')),
				);
			case "/sign-in":
				return page(
					"Sign in",
					form(
						"/sign-in",
						'<input id="email" name="email" type="email"><input id="sign-in-field" name="sign-in-field" type="password">',
						'<button id="sign-in" type="submit">Sign in</button>',
					),
				);
			case "/checkout":
				return guarded("checkout", state, () =>
					page(
						"Checkout",
						form(
							"/continue",
							'<label><input id="terms" name="terms" type="checkbox"> Terms</label>',
							'<button id="continue" type="submit">Continue</button>',
						),
					),
				);
			case "/review":
				return guarded("review", state, () =>
					page("Review", reviewBody(state)),
				);
			case "/review-two":
				return page("Review", `${reviewBody(state)}<p id="order-total">$999.00</p>`);
			case "/confirmation":
				return page("Order placed", '<p id="confirmation">Order placed</p><p id="order-number">Order number 1004522</p><p id="order-ref">Order A1B2C3D4E5</p>');
			case "/processing":
				return page("Processing", "<p>Your order is being processed.</p>");
			case "/checkpoint":
				return page("Continue", "<p>One moment.</p>");
			case "/sitekey":
				return page("Continue", '<div data-sitekey="not-a-key"></div>');
			case "/turnstile":
				return page("Continue", '<div class="cf-turnstile"></div>');
			case "/captcha":
				return page("Are you human?", '<form id="challenge-form"><p>Verify you are human.</p></form>');
			case "/embedded-check":
				return page("Item A", '<div id="challenge-form"></div>');
			case "/wait":
				return page("Waiting room", "<p>You are in the waiting room.</p>");
			default:
				return { ...page("Not found", "<p>Not found.</p>"), status: 404 };
		}
	}
	switch (path) {
		case "/add":
			state.cart += 1;
			return redirect("/cart");
		case "/to-checkout":
			return redirect("/checkout");
		case "/sign-in":
			if (!request.form?.["sign-in-field"]) return redirect("/sign-in");
			state.signedIn = true;
			return redirect("/item");
		case "/continue":
			return redirect("/review");
		case "/buy":
			state.orders += 1;
			return redirect(state.captchaOn === "buy" ? "/captcha" : state.noConfirmation ? "/processing" : "/confirmation");
		default:
			return { ...page("Not found", "<p>Not found.</p>"), status: 404 };
	}
}
