export const SHOP_ORIGIN = "http://127.0.0.1:4173";
export const OTHER_ORIGIN = "https://other.example.test";

export const PAY_MODES = ["ok", "over-limit", "quantity", "wrong-item", "twin", "two-items", "code", "sold-out", "slow", "declined", "late"] as const;
export type PayMode = (typeof PAY_MODES)[number];

export type OwnCheckout = { item: string; quantity: number; early: string; total: string; settledAt: number; methods: string[]; methodsAt: number };
export const ownCheckout = (change: Partial<OwnCheckout> = {}): OwnCheckout => ({ item: "Item A Extra-Large", quantity: 1, early: "$123.45", total: "$131.20", settledAt: 0, methods: ["card", "paypal"], methodsAt: 0, ...change });
const METHOD_HTML: Record<string, string> = {
	card: '<iframe name="card-fields-number"></iframe>',
	paypal: '<div id="paypal-express"></div>',
	"shop-pay": "<shop-pay-wallet-button></shop-pay-wallet-button>",
};

export type ShopState = {
	own: OwnCheckout | undefined;
	pay: PayMode | undefined;
	payItem: string;
	payBlocker: string | undefined;
	payHome: string | undefined;
	shopUrl: string;
	releaseAt: number;
	signedIn: boolean;
	cart: number;
	checkoutTo: string | undefined;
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
	productLinks: boolean;
	variants: Array<{ id: number; available: boolean }>;
	productStatus: number;
	headStatus: number;
	drawer: boolean;
	api: "ok" | "limited" | "refused" | "errors" | "throttled" | "wrong-id" | "missing" | "more";
	apiReads: number;
	fileReads: number;
	linkVariant: number;
	listLimitAt: number;
	variantRedirect: string | undefined;
	productNote: string;
	variantsAt: number;
	cartFile: "ok" | "none" | "limited";
	hiddenUntilRelease: boolean;
	movedToOther: boolean;
};

export type ShopRequest = {
	method: "GET" | "POST";
	path: string;
	form?: Record<string, string>;
	now: number;
};

export type ShopResponse = { status: number; location?: string; html?: string; json?: string };

export function newShopState(overrides: Partial<ShopState> = {}): ShopState {
	return {
		own: undefined,
		pay: undefined,
		payItem: "Item A Extra-Large",
		payHome: undefined,
		payBlocker: undefined,
		shopUrl: SHOP_ORIGIN,
		releaseAt: 0,
		signedIn: true,
		cart: 0,
		checkoutTo: undefined,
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
		productLinks: false,
		variants: [{ id: 1004522, available: true }],
		productStatus: 200,
		headStatus: 200,
		drawer: false,
		api: "ok",
		apiReads: 0,
		fileReads: 0,
		linkVariant: 0,
		listLimitAt: 0,
		variantRedirect: undefined,
		productNote: "",
		variantsAt: 0,
		cartFile: "ok",
		hiddenUntilRelease: false,
		movedToOther: false,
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
	if (state.listLimitAt > 0 && request.now >= state.listLimitAt) return { ...page("Too many requests", "<p>Slow down.</p>"), status: 429 };
	const account = state.signedIn
		? '<a id="account-menu" href="/account">Account</a>'
		: '<a id="sign-in-link" href="/sign-in">Sign in</a>';
	const link = request.now >= state.releaseAt ? `<a href="${state.listOffSite ? `${OTHER_ORIGIN}/item` : state.productLinks ? `/products/item-a${state.linkVariant ? `?variant=${state.linkVariant}` : ""}` : "/item"}">Item A</a>` : "";
	return page("New arrivals", `<h1>New arrivals</h1>${account}${state.listDecoy && link ? '<a href="/wait">Item A Accessories</a>' : ""}${state.pay === "twin" ? link.replace("Item A", "Item A Small") + link.replace("Item A", "Item A Extra Large") : link}`);
}

const DRAWER = `<template id="drawer">${form("/to-checkout", "", '<button id="checkout" type="submit">Checkout</button>')}</template>`;
const DRAWER_ADD = "fetch('/add',{method:'POST',redirect:'manual'}).then(()=>document.body.append(document.getElementById('drawer').content.cloneNode(true)))";
const DRAWER_ITEM = `<input id="quantity" name="quantity" type="number" value="1"><button id="add-to-cart" type="button" data-drawer onclick="${DRAWER_ADD}">Add to cart</button>${DRAWER}`;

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
		: buyable && state.drawer
		? DRAWER_ITEM
		: buyable
		? form(
				"/add",
				'<input id="quantity" name="quantity" type="number" value="1">',
				'<button id="add-to-cart" type="submit">Add to cart</button>',
			)
		: `<p>${live ? "Sold out" : "Not released"}</p>`;
	return page("Item A", `<h1>Item A</h1>${account}<a href="/item?product=2">Item B</a>${controls}${state.promptOn === "item" ? PROMPT : ""}${state.promptOn === "item-captcha" ? '<div class="g-recaptcha"></div>' : ""}`);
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

const variantsNow = (request: ShopRequest, state: ShopState) => state.variants.map((variant) => ({ ...variant, available: variant.available && request.now >= state.variantsAt }));

function apiReply(request: ShopRequest, state: ShopState): ShopResponse {
	state.apiReads += 1;
	const send = (body: unknown, status = 200): ShopResponse => ({ status, json: JSON.stringify(body) });
	switch (state.api) {
		case "limited":
			return send({}, 429);
		case "refused":
			return send({}, 430);
		case "errors":
			return send({ errors: [{ message: "No such field" }] });
		case "throttled":
			return send({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] });
		case "missing":
			return send({ data: { product: null } });
		default:
			return send({
				data: {
					product: {
						variants: {
							nodes: variantsNow(request, state).map(({ id, available }) => ({ id: `gid://shopify/${state.api === "wrong-id" ? "Product" : "ProductVariant"}/${id}`, availableForSale: available })),
							pageInfo: { hasNextPage: state.api === "more" },
						},
					},
				},
			});
	}
}

/** A checkout page that stays on the shop: the tax and the shipping come at `settledAt` and the payment methods at `methodsAt`. */
function ownPage(own: OwnCheckout, now: number): ShopResponse {
	const settled = now >= own.settledAt;
	const methods = now >= own.methodsAt ? own.methods.map((method) => METHOD_HTML[method] ?? "").join("") : "";
	return page(
		"Checkout",
		`<h1>Checkout</h1><input name="email" type="email"><input type="radio" name="payment-method" checked><p class="own-line">${own.item}</p><span class="own-qty">${own.quantity}</span>${settled ? "" : '<p class="own-pending">Enter shipping address</p>'}<p id="own-total">${settled ? own.total : own.early}</p>${methods}${form("/buy", "", '<button id="checkout-pay-button" type="submit">Pay now</button>')}`,
	);
}

/** The fake payment page on its own origin: the specs call it for the Shop Pay origin and scripts/snipe-fake-shop.ts serves it on a second port. */
export function payFetch(request: ShopRequest, state: ShopState): ShopResponse {
	const { method, path } = request;
	const mode = state.pay ?? "ok";
	if (method === "POST" && path === "/pay") {
		if (mode === "declined") return redirect("/declined");
		state.orders += 1;
		return redirect(mode === "slow" ? "/working" : `${state.shopUrl}/confirmation`);
	}
	if (path === "/") return state.payHome ? redirect(state.payHome) : page("Pay", "<h1>Pay</h1>");
	if (path === "/working") return page("Working", `<meta http-equiv="refresh" content="6;url=${state.shopUrl}/confirmation"><p>One moment.</p>`);
	if (path === "/declined") return page("Pay", "<p>The payment did not go through.</p>");
	if (path === "/challenge/x") return page("Continue", "<p>One moment.</p>");
	if (path !== "/checkout/example") return { ...page("Not found", "<p>Not found.</p>"), status: 404 };
	if (mode === "sold-out") return page("Pay", "<p>This item is sold out.</p>");
	const line = (name: string) => `<p class="pay-line">${name}</p>`;
	const shown = mode === "wrong-item" ? "Item B Extra-Large" : mode === "twin" ? "Item A Small" : state.payItem;
	const count = mode === "quantity" ? 3 : 1;
	const code = mode === "code" ? '<label>Code <input id="code" autocomplete="one-time-code"></label>' : state.payBlocker ? `<input id="${state.payBlocker}">` : "";
	const total = mode === "over-limit" ? "$999.00" : "$123.45";
	return page(
		"Pay",
		`${code}${line(shown)}${mode === "two-items" ? line("Item A Lid") : ""}<span class="pay-qty" data-count="${count}">${count}</span><p id="pay-total">${total}</p><p id="pay-card">Saved card</p><p id="pay-address">Saved address</p>${mode === "late" ? "" : form("/pay", "", '<button id="pay-now" type="submit">Pay now</button>')}`,
	);
}

/** One fake shop: the specs call it in process and scripts/snipe-fake-shop.ts serves the same function over HTTP. */
export function shopFetch(request: ShopRequest, state: ShopState): ShopResponse {
	const { method, path } = request;
	if (method === "GET") {
		if (state.hiddenUntilRelease && request.now < state.releaseAt && path.startsWith("/products/")) return { ...page("Not found", `<a id="account-menu" href="/account">Account</a><p>Not found.</p>`), status: 404 };
		const link = /^\/cart\/(\d+):(\d+)$/.exec(path);
		if (link) {
			const wanted = state.variants.find((variant) => variant.id === Number(link[1]) && variant.available);
			if (!wanted) return redirect("/cart");
			state.cart = Number(link[2]);
			return guarded("cart-link", state, () => redirect(state.checkoutTo ?? "/review"));
		}
		switch (path) {
			case "/products/item-a": {
				const target = state.variantRedirect;
				state.variantRedirect = undefined;
				return target ? redirect(target) : itemPage(request, state);
			}
			case "/cart.js":
				return state.cartFile === "ok"
					? { status: 200, json: JSON.stringify({ token: "example", note: '"item_count":0', attributes: {}, total_price: 0, item_count: state.cart, items: state.cart > 0 ? [{ id: 1, title: "Old item" }] : [] }) }
					: { ...page("Cart", "<p>No data.</p>"), status: state.cartFile === "limited" ? 429 : 404 };
			case "/products/item-a.js":
				state.fileReads += 1;
				return {
					status: state.productStatus,
					json: JSON.stringify({ id: 7, title: "Item A", description: state.productNote, variants: variantsNow(request, state) }),
				};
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
			case "/checkouts/cn/example":
				if (state.promptOn === "own-bare") return page("Checkout", '<h1>Checkout</h1><p id="order-total">$131.20</p>');
				if (state.promptOn === "own-done") return page("Thank you", '<p id="confirmation">Order placed</p>');
				if (state.own) {
					const own = ownPage(state.own, request.now);
					if (state.promptOn === "own-ordered") return { ...own, html: own.html?.replace("</body>", '<p id="confirmation">Order placed</p></body>') };
					return state.promptOn === "own-captcha" ? { ...own, html: own.html?.replace("</body>", '<div class="g-recaptcha"></div></body>') } : own;
				}
				return page("Checkout", `<h1>Checkout</h1><button>PayPal</button>${state.promptOn === "checkouts" ? PROMPT : ""}`);
			case "/slow-checkout":
				return page("Checkout", "<p>One moment.</p>");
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
		case "/api/2026-10/graphql.json":
			return apiReply(request, state);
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
			return redirect(state.checkoutTo ?? "/review");
		case "/buy":
			state.orders += 1;
			return redirect(state.captchaOn === "buy" ? "/captcha" : state.noConfirmation ? "/processing" : "/confirmation");
		default:
			return { ...page("Not found", "<p>Not found.</p>"), status: 404 };
	}
}
