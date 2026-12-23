import { parseArgs } from "node:util";
import { OWN_CHECKOUT, PAY_REVIEW, validRecipe } from "../pkg/skills-cli/__tests__/snipe-fixtures";
import { PAY_MODES, type ShopState, newShopState, ownCheckout, payFetch, shopFetch } from "../pkg/skills-cli/__tests__/snipe-shop";
import type { Recipe } from "../pkg/skills-cli/src/snipe/recipe";

export const HOST = "127.0.0.1";
const DEFAULT_PORT = 4173;

/** The payment page uses the next port, so that it is another origin. */
export const payOrigin = (port: number): string => `http://${HOST}:${port + 1}`;

export function recipeFor(port: number, direct = false, pay = false): Recipe {
	const recipe = validRecipe();
	if (pay) return { ...recipe, origins: [`http://${HOST}:${port}`, payOrigin(port)], direct: "shopify-cart-link", checkout: OWN_CHECKOUT, review: PAY_REVIEW };
	return {
		...recipe,
		origins: [`http://${HOST}:${port}`],
		...(direct ? { direct: "shopify-cart-link" as const } : {}),
		review: {
			...recipe.review,
			ready: [
				{ name: "payment", target: "#payment-method" },
				{ name: "shipping", target: "#ship-to" },
			],
			quantity: ".qty-one",
		},
	};
}

/** Answers one request of the fake shop; GET /__state prints the counts for a human check. */
export async function handle(request: Request, state: ShopState, answer = shopFetch): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname === "/__state") return Response.json({ orders: state.orders, cart: state.cart, signedIn: state.signedIn });
	const method = request.method === "POST" ? "POST" : "GET";
	const fields = method === "POST" ? await request.formData().catch(() => new FormData()) : undefined;
	const form = fields && Object.fromEntries([...fields.entries()].map(([key, value]) => [key, String(value)]));
	const response = answer({ method, path: url.pathname, ...(form ? { form } : {}), now: Date.now() }, state);
	if (response.location) return new Response(null, { status: response.status, headers: { location: response.location } });
	if (response.json !== undefined) return new Response(response.json, { status: response.status, headers: { "content-type": url.pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/json" } });
	return new Response(response.html ?? "", { status: response.status, headers: { "content-type": "text/html; charset=utf-8" } });
}

/** Serves the shop; `delay` holds back each page load, but not the state, a script file or a form post. */
export function serveShop(port: number, state: ShopState, delay = 0, answer = shopFetch): ReturnType<typeof Bun.serve> {
	return Bun.serve({
		hostname: HOST,
		port,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			if (delay > 0 && request.method === "GET" && pathname !== "/__state" && !pathname.endsWith(".js")) await Bun.sleep(delay);
			return handle(request, state, answer);
		},
	});
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			port: { type: "string", default: String(DEFAULT_PORT) },
			recipe: { type: "boolean" },
			"release-in": { type: "string" },
			list: { type: "boolean" },
			direct: { type: "boolean" },
			delay: { type: "string" },
			drawer: { type: "boolean" },
			"long-note": { type: "boolean" },
			"no-payment": { type: "boolean" },
			qty: { type: "string" },
			"no-confirmation": { type: "boolean" },
			pay: { type: "string" },
			"own-checkout": { type: "boolean" },
		},
		strict: true,
	});
	const port = Number(values.port);
	if (!Number.isInteger(port) || port < 1 || port > 65_534) throw new Error("--port needs a port from 1 to 65534.");
	const pay = PAY_MODES.find((mode) => mode === values.pay);
	if (values.pay !== undefined && pay === undefined) throw new Error(`--pay needs one of ${PAY_MODES.join(", ")}.`);
	if (values.recipe) {
		process.stdout.write(`${JSON.stringify(recipeFor(port, values.direct === true, pay !== undefined), null, 2)}\n`);
	} else {
		const seconds = values["release-in"] === undefined ? 0 : Number(values["release-in"]);
		if (!Number.isFinite(seconds) || seconds < 0) throw new Error("--release-in needs a number of seconds, 0 or more.");
		const delay = values.delay === undefined ? 0 : Number(values.delay);
		if (!Number.isInteger(delay) || delay < 0 || delay > 60_000) throw new Error("--delay needs a whole number of milliseconds from 0 to 60000.");
		const qty = values.qty === undefined ? 1 : Number(values.qty);
		if (!Number.isInteger(qty) || qty < 1) throw new Error("--qty needs a whole number, 1 or more.");
		const release = Date.now() + seconds * 1000;
		const timing = values.list ? { releaseAt: release } : { releaseAt: 0, disabledUntil: release };
		const state = newShopState({ ...timing, ...(pay ? { pay, checkoutTo: `${payOrigin(port)}/checkout/example`, shopUrl: `http://${HOST}:${port}` } : {}), payment: values["no-payment"] !== true, qty, noConfirmation: values["no-confirmation"] === true, productLinks: values.direct === true || pay !== undefined, drawer: values.drawer === true, productNote: values["long-note"] === true ? "Long text. ".repeat(12_000) : "" });
		if (values["own-checkout"]) Object.assign(state, { own: ownCheckout(), checkoutTo: "/checkouts/cn/example" });
		const server = serveShop(port, state, delay);
		if (pay) serveShop(port + 1, state, delay, payFetch);
		process.stderr.write(`fake shop on http://${HOST}:${server.port}\n`);
	}
}
