import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import type { PwExtCliCancel, PwExtCliRequest, PwExtRequest } from "@dg/common";
import { type DgPaths, resolveDgPaths } from "@dg/common/node/dg-paths";
import type { ExtClient, ExtDeps } from "../src/pw/ext";
import { DIRECT_VERBS, DRIVER_VERBS } from "../src/snipe/driver";
import type { DirectRecipe, Recipe } from "../src/snipe/recipe";
import { TAB_CHECK_MS } from "../src/snipe/shop-pay";
import { fenceEnv } from "./fence-env";
import { SHOP_ORIGIN, type ShopState, payFetch, shopFetch } from "./snipe-shop";

export const FAKE_ORIGIN = "http://127.0.0.1:4173";
export const PAY_ORIGIN = "https://shop.app";
export const DIRECT_ITEM = `${FAKE_ORIGIN}/products/item-a?variant=1004522`;
export const PAY_PAGE = `${PAY_ORIGIN}/checkout/7/cn/example1`;

export function directRecipe(change: Partial<DirectRecipe> = {}, review: Partial<DirectRecipe["review"]> = {}): DirectRecipe {
	return {
		version: 1,
		shop: "fake-shop",
		origins: [FAKE_ORIGIN],
		direct: "shopify-cart-link",
		stopIf: [{ name: "Security code prompt", target: "#security-code" }],
		review: {
			total: { target: "#pay-total", currency: "$", decimal: "." },
			ready: [
				{ name: "card", target: "#pay-card" },
				{ name: "address", target: "#pay-address" },
			],
			quantity: '.pay-qty[data-count="1"]',
			item: { target: ".pay-line", text: "Item A Extra Large" },
			confirmation: "#confirmation",
			...review,
		},
		...change,
	};
}
export const FAKE_PASSWORD = "not-a-real-password";
export const FAKE_PROFILE_VALUE = "Example Profile Text";
export const CARD_LIKE = "4111 1111 1111 1111";
export const CARD_LIKE_DASHED = "4111-1111-1111-1111";
export const TOKEN_LIKE = ["sk8Ab3xK9m", "Q2wZ7pL4nT"].join("");

export function validRecipe(): Recipe {
	return {
		version: 1,
		shop: "fake-shop",
		origins: [FAKE_ORIGIN],
		signedIn: "#account-menu",
		signIn: [
			{ name: "Email", verb: "fill", target: "#email", value: "buyer@example.test" },
			{ name: "Password", verb: "fill", target: "#sign-in-field", credential: "pw/shop.example.test/login" },
			{ name: "Sign in", verb: "click", target: "#sign-in" },
		],
		drop: { reload: true },
		pages: [
			{
				name: "item",
				steps: [
					{ name: "Quantity", verb: "fill", target: "#quantity", value: "2" },
					{ name: "Add to cart", verb: "click", target: "#add-to-cart" },
				],
			},
			{ name: "cart", steps: [{ name: "Checkout", verb: "click", target: "#checkout" }] },
			{
				name: "checkout",
				steps: [
					{ name: "Terms", verb: "check", target: "#terms" },
					{ name: "Continue", verb: "click", target: "#continue" },
				],
			},
		],
		stopIf: [{ name: "Security code prompt", target: "#security-code" }],
		review: {
			total: { target: "#order-total", currency: "$", decimal: "." },
			buy: "#buy",
			confirmation: "#confirmation",
		},
	};
}

export type TempHome = {
	root: string;
	env: Record<string, string>;
	paths: DgPaths;
	cleanup: () => void;
};

export function tempHome(): TempHome {
	const root = mkdtempSync(join(tmpdir(), "dg-snipe-"));
	const env = { DG_HOME: join(root, "dg"), ...fenceEnv() };
	return { root, env, paths: resolveDgPaths({ env }), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export type FakeClock = {
	now(): Date;
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
	elapsed(): number;
	skip(ms: number): void;
};

/** A virtual clock: a timer fires only when the event loop is idle, earliest first, and a canceled timer never moves time. */
export function fakeClock(start = "2027-01-15T12:00:00Z"): FakeClock {
	const origin = Date.parse(start);
	let time = origin;
	let nextId = 0;
	let scheduled = false;
	const timers = new Map<number, { at: number; resolve: () => void }>();
	const pump = () => {
		scheduled = false;
		const due = [...timers.entries()].sort(([a, x], [b, y]) => x.at - y.at || a - b)[0];
		if (!due) return;
		timers.delete(due[0]);
		time = Math.max(time, due[1].at);
		due[1].resolve();
		if (timers.size > 0) schedule();
	};
	const schedule = () => {
		if (scheduled) return;
		scheduled = true;
		setImmediate(pump);
	};
	return {
		now: () => new Date(time),
		elapsed: () => time - origin,
		skip(ms) {
			time += ms;
		},
		sleep: (ms, signal) =>
			new Promise<void>((resolve) => {
				const id = nextId++;
				timers.set(id, { at: time + ms, resolve });
				signal?.addEventListener(
					"abort",
					() => {
						timers.delete(id);
						resolve();
					},
					{ once: true },
				);
				schedule();
			}),
	};
}

export const REQUEST_MS = 50;
export const STOPPED_TEXT =
	"The person clicked Stop in the browser. This dg session no longer controls the browser; start a new dg session to drive it again.";
export const LAST_TAB_TEXT =
	"The last tab of this agent's group was closed in the browser. This dg session no longer controls the browser; start a new dg session to drive it again.";
export const BLOCKED_TEXT = "pw --ext does not read or change browser settings pages, extension pages, or other non-web pages. Switch to a web page tab and retry.";
export const DENIED_TEXT = `The user clicked Deny in the browser; the agent may not use 127.0.0.1:4173. Nothing ran.`;
export const PHI_TEXT =
	"127.0.0.1:4173 is flagged as PHI for this session; page data verbs (snapshot, screenshot, selection, console, count, network, storage, fetch, call, tools, eval, dialog) are refused there.";
const SECRET_FIRST =
	"pw --ext fills a password or secret field only during an unmask grant. Run pw --ext unmask; the user approves it in the browser.";

export type RecordedRequest = { at: number; verb: string; request: PwExtRequest };

export type FakeExt = {
	state: ShopState;
	deps: Pick<ExtDeps, "connect" | "cliOnly" | "phiSites">;
	requests(): RecordedRequest[];
	verbs(): string[];
	buyPosts(): number;
	cancels(): number;
	url(): string;
	tabUrls(): string[];
	show(tabId: number | undefined): void;
	slowTabs(ms: number, part?: string): void;
	failNext(verb: string, text: string, skip?: number): void;
	swallowNext(verb: string): void;
	lagNext(replies: number): void;
	lagOpen(replies: number): void;
	leave(target: string): void;
	loseTab(): void;
	movePath(address: string): void;
	redraw(target: string, text: string): void;
	titleNext(verb: string, title: string, target?: string): void;
	text(target: string): string;
	swap(target: string, html: string): void;
	add(html: string): void;
	otherTab(): void;
	stop(): void;
	denySite(): void;
	phi(): void;
	dispose(): void;
};

const squash = (value: string, max = 80): string => {
	const text = value.replace(/\s+/g, " ").trim();
	return text.length > max ? `${text.slice(0, max)}…` : text;
};

function opaqueId(value: string): boolean {
	if (/^\d{5,}$/.test(value)) return true;
	if (/\s/.test(value)) return false;
	if (value.length >= 12 && /[%=+/]/.test(value)) return true;
	if (value.length < 16) return false;
	if (/\d/.test(value) && /[A-Za-z]/.test(value)) return true;
	const letters = value.replace(/[^A-Za-z]/g, "");
	const upper = value.replace(/[^A-Z]/g, "").length;
	return value.length >= 20 && /[a-z]/.test(value) && upper >= letters.length * 0.3;
}

const ROLES: Record<string, string> = { button: "button", textarea: "textbox", select: "combobox", p: "", h1: "heading", form: "form" };

function roleOf(el: Element): string {
	const tag = el.tagName.toLowerCase();
	if (tag === "input") {
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		if (type === "checkbox") return "checkbox";
		if (["button", "submit", "reset"].includes(type)) return "button";
		return "textbox";
	}
	if (tag === "a") return el.hasAttribute("href") ? "link" : tag;
	return ROLES[tag] || tag;
}

const SECRET_PART = /pass|secret|token|otp|cvv|cvc|ssn|pin\b|api[-_]?key/i;

/** The text of an element as the extension gives it: a part with a name that looks like a secret is left out. */
function safeText(el: Element): string {
	const isLeftOut = (part: Element): boolean =>
		["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].includes(part.tagName) || SECRET_PART.test(`${part.getAttribute("name") ?? ""} ${part.id}`) || /password|one-time-code|cc-|csc/i.test(part.getAttribute("autocomplete") ?? "");
	const visit = (node: Node): string[] =>
		node.nodeType === 3 ? [node.nodeValue ?? ""] : node.nodeType !== 1 || isLeftOut(node as Element) ? [] : Array.from(node.childNodes).flatMap(visit);
	return visit(el).join(" ");
}

function nameOf(el: Element, role: string, doc: Document): string {
	const id = el.getAttribute("id");
	const label = id ? doc.querySelector(`label[for="${id}"]`) : null;
	const wrapped = el.closest("label");
	const named =
		el.getAttribute("aria-label") ??
		label?.textContent ??
		el.getAttribute("alt") ??
		el.getAttribute("title") ??
		el.getAttribute("placeholder") ??
		(wrapped ? wrapped.textContent : "") ??
		"";
	if (named.trim()) return squash(named);
	if (["textbox", "checkbox", "combobox"].includes(role)) return "";
	return squash(safeText(el));
}

function describe(el: Element, doc: Document): string {
	const role = roleOf(el);
	const name = nameOf(el, role, doc);
	return name ? `${role} "${name}"` : role;
}

function tagOf(el: Element): string {
	const attrs = ["type", "id", "name"].flatMap((attr) => {
		const value = el.getAttribute(attr);
		if (value === null) return [];
		return [` ${attr}="${attr !== "type" && opaqueId(value) ? "[redacted]" : squash(value)}"`];
	});
	return `<${el.tagName.toLowerCase()}${attrs.join("")}>`;
}

const isSecret = (el: Element): boolean =>
	el.tagName === "INPUT" && (el.getAttribute("type") ?? "").toLowerCase() === "password";

/** A fake `ExtClient` for `ExtDeps.connect`. Its reply formats are copied from pkg/extension/lib/features/pw-ext-page.ts and background/pw-ext.ts. */
export function fakeExt(state: ShopState, options: { clock: FakeClock }): FakeExt {
	const { clock } = options;
	const window = new Window({
		settings: {
			disableJavaScriptEvaluation: true,
			disableJavaScriptFileLoading: true,
			disableCSSFileLoading: true,
			disableIframePageLoading: true,
			navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true, disableFallbackToSetURL: true },
		},
	});
	const recorded: RecordedRequest[] = [];
	const cancelFrames: PwExtCliCancel[] = [];
	const failures = new Map<string, Array<{ text: string; skip: number }>>();
	const swallowed = new Set<string>();
	let url = "about:blank";
	let doc: Document = new window.DOMParser().parseFromString("<!doctype html><title></title>", "text/html") as unknown as Document;
	let buys = 0;
	let stopped = false;
	let denied = false;
	let phiFlagged = false;
	let lagReplies = 0;
	let titled: { verb: string; title: string; target: string | undefined } | undefined;
	let lagOpens = 0;
	let stale: { url: string; title: string; left: number } | undefined;
	const grants = new Set<string>();

	const parse = (html: string): Document => new window.DOMParser().parseFromString(html, "text/html") as unknown as Document;

	function navigate(target: string, method: "GET" | "POST" = "GET", form?: Record<string, string>): void {
		let location = new URL(target, url === "about:blank" ? SHOP_ORIGIN : url).href;
		let verb = method;
		let fields = form;
		for (let hops = 0; hops < 10; hops++) {
			const next = new URL(location);
			const paying = next.origin === PAY_ORIGIN;
			if (next.origin !== SHOP_ORIGIN && !paying) {
				url = location;
				doc = parse('<!doctype html><title>Elsewhere</title><input id="other-field" type="text">');
				return;
			}
			if (verb === "POST" && next.pathname === (paying ? "/pay" : "/buy")) buys += 1;
			const response = (paying ? payFetch : shopFetch)({ method: verb, path: next.pathname, ...(fields ? { form: fields } : {}), now: clock.now().getTime() }, state);
			if (response.location) {
				location = new URL(response.location, location).href;
				verb = "GET";
				fields = undefined;
				continue;
			}
			url = location;
			doc = parse(response.html ?? "");
			return;
		}
		throw new Error("The fake shop redirected too many times.");
	}

	let tab = 1;
	let gone = false;
	let elsewhere = false;
	let slow = { ms: 0, part: "" };
	let loading: { tab: number; url: string; until: number } | undefined;
	const isLoading = (): boolean => loading !== undefined && loading.tab === tab && clock.elapsed() < loading.until;
	const others = new Map<number, { url: string; doc: Document }>();
	const leaveTab = (): void => void (!gone && url !== "about:blank" && others.set(tab, { url, doc }));
	const show = (id: number | undefined): void => {
		const other = id === undefined || id === tab ? undefined : others.get(id);
		if (id === undefined || !other) return;
		leaveTab();
		others.delete(id);
		gone = false;
		tab = id;
		({ url, doc } = other);
	};

	const pageLines = (): string[] => [
		"### Page",
		`- Page URL: ${stale && stale.left > 0 ? stale.url : url}`,
		...((stale && stale.left > 0 ? stale.title : doc.title) ? [`- Page Title: ${stale && stale.left > 0 ? stale.title : doc.title}`] : []),
	];

	type Reply = { ok: true; text: string } | { ok: false; error: string };
	const good = (text: string): Reply => ({ ok: true, text });
	const bad = (error: string): Reply => ({ ok: false, error });

	const LINK_LOCATOR = /^getByRole\('link', \{ name: '((?:\\.|[^'\\])*)'(, exact: true)? \}\)(\.first\(\))?$/;

	function candidates(target: string): Element[] | string {
		const link = LINK_LOCATOR.exec(target);
		if (link) {
			const wanted = (link[1] as string).replace(/\\(.)/g, "$1").toLowerCase();
			const found = Array.from(doc.querySelectorAll("a[href]")).filter((el) => {
				const name = nameOf(el, "link", doc).toLowerCase();
				return link[2] ? name === wanted : name.includes(wanted);
			});
			return link[3] ? found.slice(0, 1) : found;
		}
		if (target.startsWith("getBy")) return `${target} is not a supported getBy locator in the fake shop. Use a CSS selector.`;
		try {
			const found = Array.from(doc.querySelectorAll(target));
			return target.endsWith(",label *)") ? found.filter((el) => !el.closest("label")) : found;
		} catch {
			return `${target} is not a valid CSS selector or ref.`;
		}
	}

	function resolve(target: string): Element | string {
		const found = candidates(target);
		if (typeof found === "string") return found;
		if (found.length === 0) return `No element matches ${target}.`;
		if (found.length > 1) return `${target} matches ${found.length} elements; use a ref from snapshot or a narrower selector.`;
		return found[0] as Element;
	}

	function count(target: string): Reply {
		const found = candidates(target);
		if (typeof found === "string") return bad(found);
		const listed = found.slice(0, 20).map((el, index) => {
			const label = isSecret(el) ? "[redacted]" : describe(el, doc);
			return `${index + 1}. ${tagOf(el)}${label === el.tagName.toLowerCase() ? "" : ` ${label}`}`;
		});
		const more = found.length - listed.length;
		return good(
			[
				"### Result",
				`${target} matches ${found.length} element${found.length === 1 ? "" : "s"}`,
				...listed,
				...(more > 0 ? [`… ${more} more`] : []),
				...pageLines(),
			].join("\n"),
		);
	}

	function click(target: string): Reply {
		const el = resolve(target);
		if (typeof el === "string") return bad(el);
		if ((el as HTMLButtonElement).disabled) return bad(`${describe(el, doc)} is disabled.`);
		const label = describe(el, doc);
		const link = el.closest("a[href]");
		const form = el.closest("form");
		const submits = el.tagName === "BUTTON" || (el.tagName === "INPUT" && ["submit", "image"].includes((el.getAttribute("type") ?? "").toLowerCase()));
		if (link) {
			const before = { url, title: doc.title };
			navigate(link.getAttribute("href") as string);
			if (lagReplies > 0) stale = { ...before, left: lagReplies };
			lagReplies = 0;
		}
		else if (form && submits) {
			const fields: Record<string, string> = {};
			for (const field of Array.from(form.querySelectorAll("input[name],select[name],textarea[name]")) as HTMLInputElement[]) {
				const type = (field.getAttribute("type") ?? "").toLowerCase();
				if ((type === "checkbox" || type === "radio") && !field.checked) continue;
				fields[field.getAttribute("name") as string] = field.value;
			}
			const method = (form.getAttribute("method") ?? "get").toUpperCase() === "POST" ? "POST" : "GET";
			navigate(form.getAttribute("action") ?? new URL(url).pathname, method, method === "POST" ? fields : undefined);
		}
		return good(["### Result", `clicked ${label}`, ...pageLines()].join("\n"));
	}

	function fill(request: PwExtRequest): Reply {
		const el = resolve(request.target as string);
		if (typeof el === "string") return bad(el);
		const input = el as HTMLInputElement;
		if ((isSecret(el) || request.credential !== undefined) && !grants.has(new URL(url).origin)) return bad(SECRET_FIRST);
		if (input.disabled || input.readOnly || !["INPUT", "TEXTAREA"].includes(el.tagName)) return bad(`${describe(el, doc)} cannot be filled.`);
		input.value = request.credential === undefined ? (request.value as string) : isSecret(el) ? FAKE_PASSWORD : FAKE_PROFILE_VALUE;
		return good(["### Result", `filled ${describe(el, doc)}`, ...pageLines()].join("\n"));
	}

	function check(target: string): Reply {
		const el = resolve(target);
		if (typeof el === "string") return bad(el);
		const input = el as HTMLInputElement;
		if ((el.getAttribute("type") ?? "").toLowerCase() !== "checkbox") return bad(`${describe(el, doc)} is not a checkbox or radio button.`);
		if (input.checked) return good(`### Result\n${describe(el, doc)} was already checked`);
		input.checked = true;
		return good(`### Result\nchecked ${describe(el, doc)}`);
	}

	function answer(request: PwExtRequest): Reply {
		if (request.verb === "new" && (gone || url !== "about:blank")) {
			leaveTab();
			gone = false;
			stale = undefined;
			tab = Math.max(tab, ...others.keys()) + 1;
		}
		show(request.tabId);
		if (request.tabId !== undefined && isLoading()) return bad(BLOCKED_TEXT);
		if (request.tabId !== undefined && (gone || request.tabId !== tab)) return bad(`pw --ext: tab ${request.tabId} is not in this agent's tab group; run pw --ext tabs to list them.`);
		if (elsewhere && request.tabId === undefined && !["tabs", "new"].includes(request.verb)) throw new Error(`A ${request.verb} went to the selected tab.`);
		switch (request.verb) {
			case "open": {
				const before = stale && stale.left > 0 ? stale : { url, title: doc.title };
				navigate(request.url as string);
				if (lagOpens > 0) stale = { ...before, left: lagOpens };
				return good(`### Result\nOpened ${request.url} in tab ${tab}`);
			}
			case "new":
				navigate(request.url as string);
				if (request.url?.includes(slow.part)) loading = { tab, url: request.url, until: clock.elapsed() + slow.ms };
				return good(`### Result\nOpened ${request.url} in tab ${tab}`);
			case "tabs":
				return good(["### Tabs", `- ${elsewhere ? "[selected] " : ""}9: Notes — https://notes.example.test/`, ...[...others].map(([id, page]) => `- ${id}: ${page.doc.title} — ${page.url}`), ...(gone ? [] : [`- ${elsewhere ? "" : "[selected] "}${tab}: ${isLoading() ? loading?.url : `${doc.title} — ${url}`}`])].join("\n"));
			case "fetch": {
				const target = new URL(request.url as string, url);
				if (target.origin !== new URL(url).origin) return bad(`pw --ext fetch sends requests only to the tab's own origin, ${new URL(url).origin}; nothing was sent.`);
				const response = shopFetch({ method: "GET", path: target.pathname, now: clock.now().getTime() }, state);
				const text = response.json ?? response.html ?? "";
				const body = text.length > 8000 ? `${text.slice(0, 8000).replace(/\S+$/, "")}[redacted]…` : text;
				return good([...pageLines(), "### Fetch", `- 12:00:00 fetch GET ${target.href} → ${response.status}`, `  response body: ${response.json === undefined ? "text/html" : "application/json"}, ${text.length} bytes`, `    ${body}`].join("\n"));
			}
			case "reload":
				navigate(url);
				return good("### Result\nReloaded tab 1");
			case "current": {
				const text = phiFlagged ? `### Page\n- Page URL: ${new URL(url).origin}\n- Page Title: (hidden: PHI site)` : pageLines().join("\n");
				if (stale && stale.left > 0) stale.left -= 1;
				return good(text);
			}
			case "selection":
				if (phiFlagged) return bad(PHI_TEXT);
				return good([...pageLines(), "### Selection", ""].join("\n"));
			case "count":
				if (state.selfUpdating && url !== "about:blank") navigate(url);
				return count(request.target as string);
			case "click":
				return click(request.target as string);
			case "fill":
				return fill(request);
			case "check":
				return check(request.target as string);
			case "unmask":
				if (request.off === true) grants.clear();
				else grants.add(new URL(url).origin);
				return good(
					request.off
						? `### Result\nEnded the unmask on ${new URL(url).origin}, including any iframe grants of this tab group.`
						: `### Result\nUnmasked on ${new URL(url).origin} until 12:05, approved in the browser.`,
				);
			default:
				return bad(`The fake extension does not answer ${request.verb}.`);
		}
	}

	const makeClient = (): ExtClient => {
		const pending: Array<(error: Error) => void> = [];
		let closed = false;
		return {
		async request(frame, accept) {
			if (closed) throw new Error("The fake client is closed.");
			const { requestId, request } = frame as PwExtCliRequest;
			recorded.push({ at: clock.elapsed(), verb: request.verb, request });
			await clock.sleep(REQUEST_MS);
			const head = failures.get(request.verb)?.[0];
			const skipped = head !== undefined && head.skip > 0;
			if (head && skipped) head.skip -= 1;
			const queued = head && !skipped ? failures.get(request.verb)?.shift()?.text : undefined;
			let reply: Reply;
			if (stopped) reply = bad(STOPPED_TEXT);
			else if (denied) reply = bad(DENIED_TEXT);
			else if (queued !== undefined) reply = bad(queued);
			else if (titled?.verb === request.verb && titled.target === request.target) {
				const before = doc.title;
				doc.title = titled.title;
				titled = undefined;
				reply = answer(request);
				doc.title = before;
			} else reply = answer(request);
			if (swallowed.delete(request.verb))
				return new Promise((_, reject) => {
					pending.push(reject);
				});
			const frameOut = {
				type: "cli-pw-ext-result",
				sessionId: "s1",
				requestId,
				ok: reply.ok,
				...(reply.ok ? { data: { text: reply.text } } : { error: reply.error }),
			};
			if (!accept(frameOut)) throw new Error("reply not accepted");
			return frameOut;
		},
		send(frame) {
			cancelFrames.push(frame);
		},
		async postAsset() {
			throw new Error("The fake extension takes no files.");
		},
		close() {
			closed = true;
			for (const reject of pending.splice(0)) reject(new Error("The fake client closed."));
		},
		};
	};

	return {
		state,
		deps: { connect: async () => makeClient(), cliOnly: () => false, phiSites: () => [] },
		requests: () => [...recorded],
		verbs: () => recorded.map((entry) => entry.verb),
		buyPosts: () => buys,
		cancels: () => cancelFrames.length,
		url: () => url,
		show,
		slowTabs(ms, part = "") {
			slow = { ms, part };
		},
		tabUrls: () => [...[...others.values()].map((page) => page.url), ...(gone ? [] : [url])],
		failNext(verb, text, skip = 0) {
			failures.set(verb, [...(failures.get(verb) ?? []), { text, skip }]);
		},
		lagNext(replies) {
			lagReplies = replies;
		},
		lagOpen(replies) {
			lagOpens = replies;
		},
		leave(target) {
			navigate(target);
		},
		text: (target) => doc.querySelector(target)?.textContent ?? "",
		titleNext(verb, title, target) {
			titled = { verb, title, target };
		},
		redraw(target, text) {
			for (const el of Array.from(doc.querySelectorAll(target))) el.textContent = text;
		},
		add(html) {
			doc.body.insertAdjacentHTML("beforeend", html);
		},
		swap(target, html) {
			const el = doc.querySelector(target);
			el?.removeAttribute("id");
			el?.insertAdjacentHTML("afterend", html);
		},
		movePath(address) {
			url = address;
		},
		loseTab() {
			gone = true;
		},
		otherTab() {
			elsewhere = true;
		},
		swallowNext(verb) {
			swallowed.add(verb);
		},
		stop() {
			stopped = true;
		},
		denySite() {
			denied = true;
		},
		phi() {
			phiFlagged = true;
		},
		dispose() {
			void window.happyDOM.close();
		},
	};
}

/** Fails a flow spec when a run sent a verb outside the driver list or posted a buy more than once. */
export function checkFlow(fake: FakeExt): void {
	const outside = fake.verbs().filter((verb) => !(DRIVER_VERBS as readonly string[]).includes(verb));
	if (outside.length > 0) throw new Error(`A run sent a verb outside the driver list: ${outside.join(", ")}`);
	if (fake.buyPosts() > 1) throw new Error(`A run posted ${fake.buyPosts()} buys.`);
}

/** Fails when a direct run sent a verb that can press something, opened more than one checkout, ordered, or read a page with no look at the tab list just before it. */
export function checkDirect(fake: FakeExt): void {
	const outside = fake.verbs().filter((verb) => !(DIRECT_VERBS as readonly string[]).includes(verb));
	if (outside.length > 0) throw new Error(`A direct run sent ${outside.join(", ")}.`);
	if (fake.buyPosts() > 0 || fake.state.orders > 0) throw new Error("A direct run placed an order.");
	const links = fake.requests().filter(({ request }) => String(request.url).includes("/cart/"));
	if (links.length > 1) throw new Error(`A direct run opened ${links.length} checkouts.`);
	let action = Number.NEGATIVE_INFINITY;
	const looks: number[] = [];
	for (const { at, verb, request } of fake.requests()) {
		if (verb === "tabs") {
			looks.push(at);
			continue;
		}
		if (verb !== "new" && request.tabId === undefined) throw new Error(`A ${verb} at ${at} ms named no tab.`);
		if (verb === "new") action = at;
		else if (!looks.some((look) => look >= action && look + REQUEST_MS <= at && at - look - REQUEST_MS <= TAB_CHECK_MS)) throw new Error(`A ${verb} at ${at} ms had no look at the tab just before it.`);
	}
}
