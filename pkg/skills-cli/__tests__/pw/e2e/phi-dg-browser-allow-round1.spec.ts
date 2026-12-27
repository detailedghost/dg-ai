import { Database } from "bun:sqlite";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { headlessShell, SECRET, startRig } from "./phi-allow-rig";

const executablePath = headlessShell();
type Rig = Awaited<ReturnType<typeof startRig>>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const html = (body: string, headers: [string, string][] = []) => {
	const reply = new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html" } });
	for (const [name, value] of headers) reply.headers.append(name, value);
	return reply;
};

const serve = (request: Request): Response | undefined => {
	const url = new URL(request.url);
	if (url.pathname === "/sso")
		return html("in", [
			["set-cookie", "sso=SHARED-TOKEN; Domain=.clinic.localhost; Path=/; HttpOnly"],
			["set-cookie", "sso2=READABLE-TOKEN; Domain=.clinic.localhost; Path=/"],
		]);
	if (url.pathname === "/fetchpage")
		return html(`<p>${SECRET}</p><script>fetch("/api",{method:"POST",headers:{authorization:"Bearer BEARER-VALUE"},body:"password=BODY-VALUE"}).catch(()=>{})</script>`);
	if (url.pathname === "/api") return new Response("{}", { headers: { "content-type": "application/json", "set-cookie": "resp=RESPONSE-COOKIE; Path=/; HttpOnly" } });
	return undefined;
};

const cookieRows = (profile: string): string[] => {
	const source = path.join(profile, "Default", "Network", "Cookies");
	if (!existsSync(source)) return [];
	const copy = `${source}.copy`;
	copyFileSync(source, copy);
	const db = new Database(copy, { readonly: true });
	try {
		return (db.query("select name, host_key from cookies").all() as { name: string; host_key: string }[]).map((row) => `${row.name}@${row.host_key}`);
	} finally {
		db.close();
	}
};

describe.skipIf(executablePath === undefined)("round 1 of the security read (real Chromium, fake extension answer)", () => {
	let rig: Rig | undefined;
	afterEach(async () => {
		await rig?.stop();
		rig = undefined;
	});
	const start = async (): Promise<Rig> => (rig = await startRig({ sites: "listed", serve }, executablePath as string));
	const portal = () => `http://portal.clinic.localhost:${(rig as Rig).port}`;
	const third = () => `http://third.clinic.localhost:${(rig as Rig).port}`;
	const lastHit = (host: string, route: string) => (rig as Rig).detailed.filter((hit) => hit.host === host && hit.path === route).at(-1);

	test("F1: no verb gives a cookie, an authorization header or a body while an entry is allowed", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/sso`);
		await r.pw("route", "**/nomatch", "--status=200");
		await r.pw("goto", `${r.listed}/fetchpage`);
		await wait(1_500);
		const seen = [
			await r.pw("network", "--static", "--request-headers"),
			await r.pw("network", "--request-headers"),
			await r.pw("network", "--static"),
			await r.pw("route-list"),
			await r.pw("console"),
			await r.pw("cookie-list"),
			await r.pw("eval", "() => document.cookie"),
		].join("\n");
		for (const value of ["SHARED-TOKEN", "READABLE-TOKEN", "BEARER-VALUE", "BODY-VALUE", "RESPONSE-COOKIE"]) expect(seen).not.toContain(value);
		expect(await r.pw("network", "--request-body")).toContain("--request-body is refused");
		expect(r.detailed.some((hit) => hit.path === "/api")).toBe(true);
	}, 120_000);

	test("the sign-in on the allowed entry works there, is host-only, and shows no value", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/sso`);
		await wait(1_500);
		await r.pw("goto", `${r.listed}/read`);
		expect(lastHit("ehr.clinic.localhost", "/read")?.cookie).toContain("SHARED-TOKEN");
		expect(lastHit("ehr.clinic.localhost", "/read")?.cookie).not.toContain("READABLE-TOKEN");
		await r.pw("goto", `${portal()}/read`);
		expect(lastHit("portal.clinic.localhost", "/read")?.cookie ?? "").not.toContain("SHARED-TOKEN");
		expect(r.calls().filter((c) => c.mode === "login").map((c) => c.site)).toContain(portal());
		expect(await r.pw("cookie-list")).not.toContain("SHARED-TOKEN");
		expect(await r.pw("eval", "() => document.cookie")).not.toContain("READABLE-TOKEN");
	}, 120_000);

	test("F4: a Yes for one site sends the login to that site only, and the next sister site is asked on its own", async () => {
		const r = await start();
		await r.pw("goto", `${portal()}/sso`);
		await wait(1_500);
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/read`);
		expect(lastHit("portal.clinic.localhost", "/read")?.cookie).toContain("SHARED-TOKEN");
		const before = r.calls().filter((c) => c.mode === "login").length;
		r.answer({ login: "deny", alive: "yes" });
		await r.pw("goto", `${third()}/read`);
		expect(r.calls().filter((c) => c.mode === "login").length).toBe(before + 1);
		expect(r.calls().filter((c) => c.mode === "login").at(-1)?.site).toBe(third());
		expect(lastHit("third.clinic.localhost", "/read")?.cookie ?? "").not.toContain("SHARED-TOKEN");
		expect(await r.pw("cookie-list")).not.toContain("SHARED-TOKEN");
	}, 120_000);

	test("L1 and L3: the login ends with the launch, leaves no row in the profile, and a relaunch asks again", async () => {
		const r = await start();
		await r.pw("goto", `${portal()}/sso`);
		await wait(1_500);
		r.answer({ login: "yes", alive: "yes", ask: "yes" });
		await r.pw("goto", `${portal()}/read`);
		expect(lastHit("portal.clinic.localhost", "/read")?.cookie).toContain("SHARED-TOKEN");
		await r.pw("goto", `${r.listed}/`);
		const asked = r.calls().filter((c) => c.mode === "login").length;
		await r.pw("goto", `${portal()}/read`);
		expect(r.calls().filter((c) => c.mode === "login").length).toBe(asked + 1);
		await r.closeBrowser();
		expect(cookieRows(r.profile).filter((row) => row.startsWith("sso@"))).toEqual([]);
	}, 120_000);

	test("L1: a killed browser leaves no readable login for the next start", async () => {
		const r = await start();
		await r.pw("goto", `${portal()}/sso`);
		await wait(1_500);
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/read`);
		await wait(33_000);
		expect(cookieRows(r.profile).filter((row) => row.startsWith("sso@"))).toEqual([]);
		const found = Bun.spawnSync(["pgrep", "-f", "--", `user-data-dir=${r.profile}`]).stdout.toString().split("\n").filter(Boolean);
		expect(found.length).toBeGreaterThan(0);
		for (const pid of [...found, String(r.daemonPid)]) Bun.spawnSync(["kill", "-9", pid]);
		await wait(1_000);
		const context = await chromium.launchPersistentContext(r.profile, { executablePath: executablePath as string, headless: true });
		try {
			expect((await context.cookies()).filter((cookie) => cookie.name === "sso")).toEqual([]);
		} finally {
			await context.close();
		}
		expect(cookieRows(r.profile).filter((row) => row.startsWith("sso@"))).toEqual([]);
	}, 120_000);

	test("F3: Stop ends a running verb at once and its reply holds no page data", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/read`);
		const startedAt = Date.now();
		const running = r.pw("eval", "() => new Promise((resolve) => setTimeout(() => resolve(document.body.innerText), 20000))");
		await wait(700);
		r.answer({ ask: "yes", alive: "stopped" });
		const reply = await running;
		expect(reply).not.toContain(SECRET);
		expect(Date.now() - startedAt).toBeLessThan(15_000);
		r.answer({});
		expect(await r.pw("goto", `${r.listed}/read`)).toContain("did not allow");
	}, 120_000);

	test("F3: a goto that waits behind a long verb does not apply an Allow after Stop", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/read`);
		const long = r.pw("eval", "() => new Promise((resolve) => setTimeout(() => resolve('done'), 6000))");
		await wait(500);
		r.answer({ ask: "yes", alive: "yes" });
		const waiting = r.pw("goto", `${r.listed}/read`);
		await wait(1_500);
		r.answer({ ask: "yes", alive: "stopped" });
		await long;
		const reply = await waiting;
		expect(reply).not.toContain(SECRET);
		expect(r.detailed.filter((hit) => hit.host === "ehr.clinic.localhost")).toEqual([]);
	}, 120_000);

	test("a rewrite of config.toml ends the allowance even when the same entry is back at the next poll", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		expect(await r.pw("goto", `${r.listed}/read`)).toContain(SECRET);
		await wait(50);
		r.configSites([r.listed]);
		await wait(2_500);
		r.answer({ alive: "yes" });
		const reply = await r.pw("goto", `${r.listed}/read`);
		expect(reply).toContain("did not allow");
		expect(reply).not.toContain(SECRET);
	}, 120_000);
});
