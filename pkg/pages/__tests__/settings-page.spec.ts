import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { buildPages } from "../build";
import { renderSettingsPage } from "../src/settings/main";

const ORIGIN = "http://127.0.0.1:47823";
const CODE = "fixture-code-AbC_123-xyz";
const TOKEN = "fixture-page-token-9c41e7";
const SITE = "https://chart.phi.test";
const ADDED = "https://records.phi.test";
const windows: Window[] = [];

afterEach(async () => {
	await Promise.all(windows.splice(0).map((win) => win.happyDOM.close()));
});

type Call = { url: string; init: RequestInit };
type Reply = (call: Call) => Response | undefined;

function open(reply: Reply = () => undefined, hash = `#code=${CODE}`) {
	const win = new Window({ url: `${ORIGIN}/settings${hash}` });
	windows.push(win);
	const app = win.document.createElement("div");
	app.id = "app";
	win.document.body.append(app);
	const calls: Call[] = [];
	const sites = [SITE];
	const fetchFn = (async (url: string, init: RequestInit = {}) => {
		const call = { url, init };
		calls.push(call);
		const scripted = reply(call);
		if (scripted) return scripted;
		if (url.endsWith("/settings/session")) return Response.json({ token: TOKEN });
		if (url.endsWith("/settings/data")) return Response.json({ sites });
		sites.push(JSON.parse(String(init.body)).site);
		return new Response(null, { status: 204 });
	}) as unknown as typeof fetch;
	return {
		win,
		calls,
		document: win.document,
		render: () => renderSettingsPage(win as unknown as globalThis.Window, fetchFn),
		text: () => win.document.body.textContent ?? "",
		items: () => [...win.document.querySelectorAll("li")].map((item) => item.textContent),
		alert: () => win.document.querySelector('[role="alert"]')?.textContent,
		buttons: () => [...win.document.querySelectorAll("button")].map((button) => button.textContent),
		async retry() {
			const button = [...win.document.querySelectorAll("button")].find((item) => item.textContent === "Try again");
			button?.click();
			for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5));
		},
		async add(value: string) {
			const input = win.document.querySelector("input") as unknown as HTMLInputElement;
			input.value = value;
			win.document.querySelector("form")?.dispatchEvent(new win.Event("submit", { cancelable: true }));
			for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5));
			return input;
		},
	};
}

describe("settings page", () => {
	test("trades the code for a token, strips it from the address and lists the sites", async () => {
		const page = open();
		await page.render();

		expect(page.calls.map(({ url }) => url)).toEqual([`${ORIGIN}/settings/session`, `${ORIGIN}/settings/data`]);
		expect(JSON.parse(String(page.calls[0]?.init.body))).toEqual({ code: CODE });
		expect(new Headers(page.calls[1]?.init.headers).get("Authorization")).toBe(`Bearer ${TOKEN}`);
		expect(page.win.location.href).toBe(`${ORIGIN}/settings`);
		expect(page.items()).toEqual([SITE]);
		expect(page.document.documentElement.outerHTML).not.toContain(TOKEN);
	});

	test("keeps neither the code nor the token in browser storage", async () => {
		const page = open();
		await page.render();

		expect(page.win.localStorage.length + page.win.sessionStorage.length).toBe(0);
	});

	test("adds a site, clears the field and shows the new list", async () => {
		const page = open();
		await page.render();
		const input = await page.add(`  ${ADDED} `);

		const post = page.calls.find(({ url }) => url.endsWith("/settings/sites"));
		expect(post?.init.method).toBe("POST");
		expect(JSON.parse(String(post?.init.body))).toEqual({ site: ADDED });
		expect(page.items()).toEqual([SITE, ADDED]);
		expect(input.value).toBe("");
		expect(page.text()).toContain(`Added ${ADDED}.`);
	});

	test("locks the field through the save and the new list, and unlocks it after", async () => {
		const input = () => page.win.document.querySelector("input");
		const locked: (boolean | undefined)[] = [];
		const page = open(() => {
			locked.push(input()?.readOnly);
			return undefined;
		});
		await page.render();
		await page.add(ADDED);

		expect(locked.slice(-2)).toEqual([true, true]);
		expect(input()?.readOnly).toBe(false);
	});

	test("shows the validator text of a refused site and keeps the field and the list", async () => {
		const error = 'pw.phi_sites.1 must be a site key such as "https://example.org" <b>x</b>';
		const page = open(({ url }) => (url.endsWith("/settings/sites") ? Response.json({ error }, { status: 400 }) : undefined));
		await page.render();
		const input = await page.add("nope");

		expect(page.alert()).toBe(error);
		expect(page.document.querySelector("b")).toBeNull();
		expect(input.value).toBe("nope");
		expect(page.items()).toEqual([SITE]);
	});

	test("confirms the save and the restart also when the new list cannot be read", async () => {
		let lists = 0;
		const page = open(({ url }) =>
			url.endsWith("/settings/data") && ++lists === 2 ? Response.json({ error: "refused" }, { status: 401 }) : undefined,
		);
		await page.render();
		await page.add(ADDED);

		expect(page.alert()).toContain(`Added ${ADDED}. Restart each pw session`);
		expect(page.alert()).toContain("dg daemon settings");
	});

	test("does not call a link expired when the daemon limits requests", async () => {
		const page = open(({ url }) => (url.endsWith("/settings/session") ? Response.json({ error: "too many requests" }, { status: 429 }) : undefined));
		await page.render();

		expect(page.alert()).toBe("too many requests");
	});

	test("says how to get a new link when the page session ended", async () => {
		const page = open(({ url }) => (url.endsWith("/settings/sites") ? Response.json({ error: "refused" }, { status: 401 }) : undefined));
		await page.render();
		await page.add(ADDED);

		expect(page.text()).toContain("dg daemon settings");
		expect(page.document.querySelector("form")).toBeNull();
	});

	test.each([
		["no code", "", 200],
		["a used code", `#code=${CODE}`, 404],
	])("shows no form and says how to get a new link with %s", async (_name, hash, status) => {
		const page = open(({ url }) => (url.endsWith("/settings/session") ? Response.json({ error: "no such code" }, { status }) : undefined), hash);
		await page.render();

		expect(page.text()).toContain("dg daemon settings");
		expect(page.document.querySelector("form")).toBeNull();
	});

	test("shows the daemon text and no empty list when the config cannot be read", async () => {
		const error = "config.toml cannot be read.";
		const page = open(({ url }) => (url.endsWith("/settings/data") ? Response.json({ error }, { status: 500 }) : undefined));
		await page.render();

		expect(page.alert()).toBe(error);
		expect(page.text()).not.toContain("No site is listed");
		expect(page.document.querySelector("form")).toBeNull();
	});

	test("reads the list again with the same token after a passing error", async () => {
		let lists = 0;
		const page = open(({ url }) =>
			url.endsWith("/settings/data") && ++lists < 3 ? Response.json({ error: "busy" }, { status: 500 }) : undefined,
		);
		await page.render();
		await page.retry();
		expect(page.alert()).toBe("busy");
		await page.retry();

		expect(page.items()).toEqual([SITE]);
		expect(page.text()).not.toContain("busy");
		expect(page.buttons()).toEqual(["Add"]);
		expect(page.calls.filter(({ url }) => url.endsWith("/settings/session"))).toHaveLength(1);
		await page.add(ADDED);
		expect(page.items()).toEqual([SITE, ADDED]);
	});

	test("keeps the restart reminder through failed and good retries", async () => {
		let lists = 0;
		const page = open(({ url }) =>
			url.endsWith("/settings/data") && [2, 3].includes(++lists) ? Response.json({ error: "busy" }, { status: 500 }) : undefined,
		);
		await page.render();
		await page.add(ADDED);
		await page.retry();
		expect(page.alert()).toBe(`Added ${ADDED}. Restart each pw session that is open now. busy`);
		await page.retry();

		expect(page.items()).toEqual([SITE, ADDED]);
		expect(page.document.querySelector('[role="status"]')?.textContent).toBe(`Added ${ADDED}. Restart each pw session that is open now.`);
	});

	test("offers no retry when the page session ended", async () => {
		const page = open(({ url }) => (url.endsWith("/settings/data") ? Response.json({ error: "refused" }, { status: 401 }) : undefined));
		await page.render();

		expect(page.buttons()).toEqual([]);
		expect(page.text()).toContain("dg daemon settings");
	});

	test("says so when no site is listed", async () => {
		const page = open(({ url }) => (url.endsWith("/settings/data") ? Response.json({ sites: [] }) : undefined));
		await page.render();

		expect(page.text()).toContain("No site is listed");
	});

	test("offers no control that removes a site", async () => {
		const page = open();
		await page.render();

		expect([...page.document.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Add"]);
		expect(page.text()).toContain("To remove a site, edit config.toml.");
	});

	test("says so when the daemon does not answer", async () => {
		const page = open(({ url }) => {
			if (url.endsWith("/settings/sites")) throw new TypeError("network");
			return undefined;
		});
		await page.render();
		await page.add(ADDED);

		expect(page.alert()).toContain("Could not reach the daemon");
	});
});

describe("settings bundle", () => {
	beforeAll(buildPages);

	test("is its own script and page and stays small", () => {
		const size = (name: string) => statSync(join(import.meta.dir, "../dist", name)).size;
		expect(size("settings.js")).toBeGreaterThan(0);
		expect(size("settings.js") + size("settings.html")).toBeLessThan(12 * 1024);
	});
});
