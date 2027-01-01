import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { headlessShell, SECRET, startRig } from "./phi-allow-rig";
import { fullChromium } from "./phi-sites-fixture";

const shell = headlessShell();
const full = fullChromium();
type Rig = Awaited<ReturnType<typeof startRig>>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const page = (body: string, headers: [string, string][] = []) => {
	const reply = new Response(`<!doctype html><title>t</title>${body}`, { headers: { "content-type": "text/html" } });
	for (const [name, value] of headers) reply.headers.append(name, value);
	return reply;
};
const serve = (request: Request): Response | undefined => {
	const url = new URL(request.url);
	if (url.pathname === "/sso")
		return page("in", [
			["set-cookie", "sso=SHARED-TOKEN; Domain=.clinic.localhost; Path=/; HttpOnly"],
			["set-cookie", "sso2=READABLE-TOKEN; Domain=.clinic.localhost; Path=/"],
		]);
	if (url.pathname === "/rotate") return page("new", [["set-cookie", "sso=ROTATED; Path=/; HttpOnly"]]);
	if (url.pathname === "/logout") return page("out", [["set-cookie", "sso=; Path=/; Max-Age=0"]]);
	if (url.pathname === "/frames") return page(`<p>${SECRET}</p><iframe src="http://third.clinic.localhost:${url.port}/framed"></iframe><img src="http://clinic.localhost:${url.port}/pixel">`);
	if (url.pathname === "/download") return new Response("PATIENT-ROWS", { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=rows.csv" } });
	if (url.pathname === "/link") return page(`<p>${SECRET}</p><a id="get" href="/download">get</a>`);
	return undefined;
};
const HOLD = "() => new Promise((resolve) => setTimeout(() => resolve(document.body.innerText), 9000))";

describe.skipIf(shell === undefined)("round 2 of the security read (real Chromium, fake extension answer)", () => {
	let rig: Rig | undefined;
	afterEach(async () => {
		await rig?.stop();
		rig = undefined;
	});
	const start = async (executable = shell as string): Promise<Rig> => (rig = await startRig({ sites: "listed", serve }, executable));
	const site = (name: string) => `http://${name}:${(rig as Rig).port}`;
	const portal = () => site("portal.clinic.localhost");
	const third = () => site("third.clinic.localhost");
	const hits = (host: string) => (rig as Rig).detailed.filter((hit) => hit.host === host);

	const savedCookie = (name: string, value: string, domain: string) => ({ name, value, domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const });
	const seeded = async (): Promise<Rig> =>
		(rig = await startRig(
			{ sites: "listed", serve, savedState: { cookies: [savedCookie("sso", "SHARED-TOKEN", ".clinic.localhost"), savedCookie("open", "OPEN-TOKEN", "portal.clinic.localhost")], origins: [] } },
			shell as string,
		));

	test("a Yes gives the shared login of a saved state to that host only, and a sister host asks on its own", async () => {
		const r = await seeded();
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/a`);
		expect(r.calls().filter((call) => call.mode === "login")).toMatchObject([{ url: r.listed, site: portal() }]);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).toContain("sso=SHARED-TOKEN");
		expect(await r.pw("cookie-list")).not.toContain("SHARED-TOKEN");

		r.answer({ login: "deny", alive: "yes" });
		await r.pw("goto", `${third()}/b`);
		expect(r.calls().filter((call) => call.mode === "login").at(-1)).toMatchObject({ site: third() });
		expect(hits("third.clinic.localhost").at(-1)).toMatchObject({ path: "/b", cookie: "" });
		expect(hits("ehr.clinic.localhost")).toEqual([]);
	}, 120_000);

	test.each([
		["rotate", "sso=ROTATED"],
		["logout", ""],
	])("a Yes for a sister host leaves the login of the first host as its /%s left it, also after a relaunch", async (step, left) => {
		const r = await seeded();
		r.answer({ ask: "yes", login: "yes", alive: "yes" });
		const login = (cookie: string | undefined) => (cookie ?? "").split("; ").filter((part) => part.startsWith("sso=")).join();
		await r.pw("goto", `${portal()}/a`);
		expect(login(hits("portal.clinic.localhost").at(-1)?.cookie)).toBe("sso=SHARED-TOKEN");
		await r.pw("goto", `${portal()}/${step}`);
		await r.pw("goto", `${third()}/a`);
		expect(login(hits("third.clinic.localhost").at(-1)?.cookie)).toBe("sso=SHARED-TOKEN");
		await r.pw("goto", `${portal()}/b`);
		expect(login(hits("portal.clinic.localhost").findLast((hit) => hit.path === "/b")?.cookie)).toBe(left);
		await r.pw("goto", `${r.listed}/a`);
		await r.pw("goto", `${portal()}/c`);
		expect(login(hits("portal.clinic.localhost").findLast((hit) => hit.path === "/c")?.cookie)).toBe("");
	}, 120_000);

	test("a command right after a change of the list sends no login that the change ended", async () => {
		const r = await seeded();
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/a`);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).toContain("sso=SHARED-TOKEN");
		for (let round = 0; round < 5; round += 1) await r.pw("eval", "() => 1");
		r.configSites([r.listed]);
		await r.pw("eval", "() => fetch('/after').then(() => 1)");
		expect(hits("portal.clinic.localhost").findLast((hit) => hit.path === "/after")?.cookie).toBe("open=OPEN-TOKEN");
	}, 120_000);

	test.each(["never", "late"])("a delete of an ended login that ends %s lets no command run in that browser", async (end) => {
		const r = await seeded();
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/a`);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).toContain("sso=SHARED-TOKEN");
		r.answer({ alive: "yes", delete: end });
		r.configSites([r.listed]);
		await r.pw("eval", "() => fetch('/after').then(() => 1)");
		expect(hits("portal.clinic.localhost").filter((hit) => hit.path === "/after" && hit.cookie.includes("SHARED-TOKEN"))).toEqual([]);
		expect(await r.pw("eval", "() => location.href")).toContain("about:blank");
		r.answer({ login: "yes", alive: "yes", delete: end });
		await r.pw("goto", `${portal()}/b`);
		await wait(5_000);
		await r.pw("goto", `${portal()}/c`);
		for (const path of ["/b", "/c"]) expect(hits("portal.clinic.localhost").findLast((hit) => hit.path === path)?.cookie).toContain("sso=SHARED-TOKEN");
	}, 120_000);

	test("a No keeps the shared login of a saved state out of every request, also after a later Yes", async () => {
		const r = await seeded();
		r.answer({ login: "deny" });
		await r.pw("goto", `${portal()}/a`);
		expect(r.calls().filter((call) => call.mode === "login")).toHaveLength(1);
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/b`);
		expect(hits("portal.clinic.localhost").filter((hit) => hit.path !== "/favicon.ico").map(({ path, cookie }) => ({ path, cookie }))).toEqual([
			{ path: "/a", cookie: "open=OPEN-TOKEN" },
			{ path: "/b", cookie: "open=OPEN-TOKEN" },
		]);
	}, 120_000);

	test("an Allow keeps what the browser holds now and does not read the saved state again", async () => {
		const r = await seeded();
		rmSync(path.join(r.root, "state.json"));
		await r.pw("cookie-delete", "open");
		await r.pw("cookie-set", "later", "LATER-VALUE", "--domain", "portal.clinic.localhost");
		r.answer({ ask: "yes", alive: "yes" });
		expect(await r.pw("goto", `${r.listed}/a`)).not.toContain("### Error");
		expect(hits("ehr.clinic.localhost").some((hit) => hit.path === "/a")).toBe(true);
		const cookies = await r.pw("cookie-list");
		expect(cookies).toContain("LATER-VALUE");
		expect(cookies).not.toContain("OPEN-TOKEN");
	}, 120_000);

	test("a Stop while the browser opens again for an Allow loads no page of the site", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		const going = r.pw("goto", `${r.listed}/chart`);
		while (!r.calls().some(({ mode }) => mode === "alive")) await Bun.sleep(1);
		await Bun.sleep(20);
		r.answer({ ask: "yes", alive: "stopped" });
		expect(await going).not.toContain(SECRET);
		expect(r.detailed.filter((hit) => hit.path === "/chart")).toEqual([]);
	}, 120_000);

	test("a browser that does not close after a Stop keeps its record and runs no more commands", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/chart`);
		r.answer({ alive: "stopped", close: "fails" });
		const replies = await Promise.all([r.pw("eval", "() => 'RAN'"), r.pw("eval", "() => 'RAN'"), r.ping()].map((reply) => reply.catch(String)));
		expect(replies.join()).not.toContain("RAN");
		expect(replies.join()).not.toContain("ehr.clinic.localhost");
		expect(await r.exited()).toBe(1);
		expect(existsSync(r.record)).toBe(true);
		await Bun.sleep(1_000);
		expect(r.running()).toBe("");
	}, 120_000);

	test.each(["a profile", "a saved state"])("a new browser with %s that fails its start and does not close keeps the record", async (kind) => {
		const r = kind === "a profile" ? await start() : await seeded();
		r.answer({ ask: "yes", alive: "yes", start: "fails" });
		expect(await r.pw("goto", `${r.listed}/chart`).catch(String)).not.toContain(SECRET);
		expect(await r.exited()).toBe(1);
		expect(existsSync(r.record)).toBe(true);
		await Bun.sleep(1_000);
		expect(r.running()).toBe("");
	}, 120_000);

	test("a ping right after a Stop shows nothing of the page that was allowed", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/chart`);
		expect(await r.ping()).toContain("ehr.clinic.localhost");
		r.answer({ alive: "stopped" });
		expect(await r.ping()).not.toContain("ehr.clinic.localhost");
	}, 120_000);

	test("S1: a Stop of one session ends its login and leaves the login of the other session", async () => {
		const r = await start();
		await r.pw("goto", `${portal()}/sso`);
		await wait(1_500);
		r.answer({ login: "yes", alive: "yes" });
		await r.as("agent-1", "goto", `${portal()}/a`);
		await r.as("agent-2", "goto", `${third()}/a`);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).toContain("SHARED-TOKEN");
		expect(hits("third.clinic.localhost").at(-1)?.cookie).toContain("SHARED-TOKEN");
		r.answer({ login: "deny", alive: "yes", "alive:agent-1": "stopped" });
		await wait(12_000);
		await r.as("agent-1", "goto", `${portal()}/b`);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie ?? "").not.toContain("SHARED-TOKEN");
		await r.as("agent-2", "goto", `${third()}/b`);
		expect(hits("third.clinic.localhost").at(-1)?.cookie).toContain("SHARED-TOKEN");
		expect(await r.as("agent-1", "goto", `${third()}/c`)).toContain("not to this one");
		expect(hits("third.clinic.localhost").some((hit) => hit.path === "/c")).toBe(false);
		r.answer({});
		await wait(7_000);
		await r.as("agent-2", "goto", `${third()}/d`);
		expect(hits("third.clinic.localhost").at(-1)?.cookie ?? "").not.toContain("SHARED-TOKEN");
	}, 120_000);

	test("S3: while an entry is allowed no sister host loads, in a tab, a frame, a request or a socket, until its own Yes", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		expect(await r.pw("goto", `${r.listed}/frames`)).toContain(SECRET);
		await r.pw("eval", `() => { window.open("${third()}/popup"); const w = new Worker(URL.createObjectURL(new Blob(['fetch("${third()}/worker").catch(()=>{});new WebSocket("${third().replace("http", "ws")}/socket")']))); return 1; }`);
		await r.pw("eval", `() => fetch("${portal()}/fetch", { mode: "no-cors" }).then(() => "reached", () => "stopped")`);
		await wait(1_500);
		expect(await r.pw("goto", `${third()}/loop`)).toContain("can share a login with");
		expect(await r.pw("tab-new", `${site("clinic.localhost")}/`)).toContain("can share a login with");
		await r.pw("goto", `${r.listed}/sso`);
		await wait(1_500);
		for (const host of ["third.clinic.localhost", "portal.clinic.localhost", "clinic.localhost"]) expect(hits(host)).toEqual([]);
		await r.pw("goto", `${site("plain.other.localhost")}/`);
		expect(hits("plain.other.localhost")).toHaveLength(1);
		r.answer({ ask: "yes", alive: "yes", login: "yes" });
		await r.pw("goto", `${site("fourth.clinic.localhost")}/open`);
		expect(hits("fourth.clinic.localhost").at(-1)?.cookie).toContain("SHARED-TOKEN");
		expect(await r.pw("goto", `${r.listed}/read`)).toContain(SECRET);
		expect(hits("third.clinic.localhost")).toEqual([]);
	}, 120_000);

	test("S3: an agent route cannot answer for a closed sister site, so no page runs there", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		await r.pw("route", "**/fake", "--status=200", "--content-type=text/html", "--body=<script>opener.postMessage('RAN', '*')</script>");
		await r.pw("eval", `() => { window.addEventListener("message", (event) => { window.got = event.data; }); window.open("${third()}/fake"); return 1; }`);
		await wait(1_500);
		await r.pw("tab-select", "0");
		const seen = await r.pw("eval", "() => ({ got: window.got ?? 'nothing', at: location.pathname })");
		expect(seen).toContain("/link");
		expect(seen).toContain("nothing");
	}, 120_000);

	test("S3: a service worker that a sister site left in the profile cannot answer for it", async () => {
		const worker = 'self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", (event) => event.waitUntil(clients.claim())); self.addEventListener("fetch", (event) => event.respondWith(new Response("<script>opener.postMessage(\\"RAN\\", \\"*\\")</script>", { headers: { "content-type": "text/html" } })));';
		const r = await startRig(
			{
				sites: "listed",
				serve: (request) => {
					const { pathname } = new URL(request.url);
					if (pathname === "/sw.js") return new Response(worker, { headers: { "content-type": "text/javascript" } });
					if (pathname === "/register") return page('<script>navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => { document.title = "READY"; })</script>');
					return serve(request);
				},
			},
			full ?? (shell as string),
		);
		rig = r;
		await r.pw("goto", `${third()}/register`);
		await wait(1_000);
		expect(await r.pw("eval", "() => document.title")).toContain("READY");
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		await r.pw("eval", `() => { window.addEventListener("message", (event) => { window.got = event.data; }); window.open("${third()}/any"); return 1; }`);
		await wait(1_500);
		await r.pw("tab-select", "0");
		expect(await r.pw("eval", "() => ({ got: window.got ?? 'nothing', at: location.pathname })")).toContain("nothing");
	}, 120_000);

	test("S3: a page of a sister site that the profile stored before does not come back from the cache", async () => {
		const r = await startRig({ sites: "listed", serve: (request) => (new URL(request.url).pathname === "/stored" ? page("<p>STORED-PAGE</p>", [["cache-control", "max-age=86400"]]) : serve(request)) }, full ?? (shell as string));
		rig = r;
		await r.pw("goto", `${third()}/stored`);
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		await r.pw("eval", `() => { location.href = "${third()}/stored"; return 1; }`);
		await wait(1_500);
		expect(await r.pw("snapshot")).not.toContain("STORED-PAGE");
		expect(hits("third.clinic.localhost")).toHaveLength(1);
	}, 120_000);

	test("S5: a verb that Stop drops leaves no file, a download included, and an old file keeps its content", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		const out = path.join(r.root, "out");
		const old = path.join(out, "mine.txt");
		writeFileSync(old, "MY-NOTES");
		const before = readdirSync(out).sort();
		const chosen = path.join(r.root, "elsewhere", "page.txt");
		const running = r.pw("eval", HOLD, `--filename=${old}`);
		await wait(500);
		r.answer({ ask: "yes", alive: "stopped" });
		const reply = await running;
		expect(reply).not.toContain(SECRET);
		expect(readFileSync(old, "utf8")).toBe("MY-NOTES");
		expect(readdirSync(out).sort()).toEqual(before);
		for (const argv of [["snapshot"], ["snapshot", `--filename=${chosen}`], ["screenshot"], ["pdf"], ["eval", "() => document.body.innerText", `--filename=${chosen}`], ["click", "#get"]]) {
			let text = "";
			let kept: string[] = [];
			for (let tries = 0; tries < 4 && !text.includes("ended the access"); tries += 1) {
				r.answer({ ask: "yes", alive: "yes" });
				await r.pw("goto", `${r.listed}/link`);
				kept = readdirSync(out).sort();
				r.answer({ ask: "yes", alive: "stopped" });
				text = await r.pw(...argv);
			}
			await wait(700);
			expect(text).toContain("ended the access");
			expect(text).not.toContain("is new since this browser started");
			expect(readdirSync(out).sort()).toEqual(kept);
			expect(existsSync(chosen)).toBe(false);
		}
	}, 180_000);

	test("S5: a video that records at the Stop is deleted with its staging folder", async () => {
		const r = await start(full);
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		const out = path.join(r.root, "out");
		expect(await r.pw("video-start")).toContain("started");
		expect(readdirSync(out).some((name) => name.startsWith(".pw-"))).toBe(true);
		r.answer({});
		await wait(8_000);
		expect(readdirSync(out).filter((name) => name.startsWith(".pw-") || name.endsWith(".webm"))).toEqual([]);
	}, 120_000);

	test("S6: network shows no value of a header that is not on the short list", async () => {
		const r = await start();
		r.answer({ ask: "yes", alive: "yes" });
		await r.pw("goto", `${r.listed}/link`);
		await r.pw("eval", `() => fetch("/api", { headers: { "x-auth-token": "CUSTOM-TOKEN", "x-api-key": "API-KEY" } }).then(() => 1)`);
		const text = await r.pw("network", "--static", "--request-headers");
		expect(text).toContain("x-auth-token: (hidden");
		expect(text).toMatch(/user-agent: \S/);
		for (const value of ["CUSTOM-TOKEN", "API-KEY"]) expect(text).not.toContain(value);
	}, 120_000);

	test("N1: the pages of the browser itself stay closed while the only entry of the list is allowed", async () => {
		const r = await start(full);
		r.answer({ ask: "yes", alive: "yes" });
		expect(await r.pw("goto", `${r.listed}/link`)).toContain(SECRET);
		for (const address of ["chrome://version", "chrome://history", "chrome://settings/content/all", "chrome://net-export", "chrome://newtab", "devtools://devtools/bundled/inspector.html", "view-source:chrome://version"])
			for (const verb of ["goto", "tab-new"]) expect(await r.pw(verb, address)).toContain("Pages of the browser itself stay closed");
		expect(await r.pw("tab-list")).toContain("/link");
		expect(await r.pw("snapshot")).toContain(SECRET);
	}, 120_000);

	test.skipIf(full === undefined)("S2: a hard kill of full Chromium after the flush does not give the login to the next start", async () => {
		const r = await start(full);
		await r.pw("goto", `${portal()}/sso`);
		await wait(1_500);
		r.answer({ login: "yes", alive: "yes" });
		await r.pw("goto", `${portal()}/a`);
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).toContain("SHARED-TOKEN");
		await wait(33_000);
		await r.killHard();
		r.answer({ alive: "yes" });
		await r.startAgain();
		expect(await r.pw("cookie-list")).not.toContain("SHARED-TOKEN");
		await r.pw("goto", `${portal()}/again`);
		expect(hits("portal.clinic.localhost").at(-1)).toMatchObject({ path: "/again" });
		expect(hits("portal.clinic.localhost").at(-1)?.cookie).not.toContain("SHARED-TOKEN");
	}, 120_000);
});
