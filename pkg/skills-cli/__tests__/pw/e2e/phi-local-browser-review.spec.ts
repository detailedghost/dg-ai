import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { COMMANDS } from "../../../src/pw/commands/index";
import { normalize, parse } from "../../../src/pw/core/args";
import type { LaunchSpec } from "../../../src/pw/core/browser";
import { dispatch } from "../../../src/pw/core/dispatch";
import { fakePhiList } from "../../../src/pw/test-support";
import { openSession, prepareVerb, type Session } from "../../../src/pw/core/session";
import { fullChromium, headlessShell, SECRET, type Sites, startSites } from "./phi-sites-fixture";

const executablePath = headlessShell();

type Rig = {
	session: Session;
	run(...argv: string[]): Promise<string>;
	set(next: string[]): void;
	out: string;
	files(): string[];
	close(): Promise<void>;
};

describe.skipIf(executablePath === undefined)("the security review of the PHI block in dg's own browser (real Chromium)", () => {
	let root: string;
	let sites: Sites;
	let counter = 0;
	const listed = () => `http://ehr.localhost:${sites.listedPort}`;
	const ok = () => `http://ok.localhost:${sites.port}`;
	const withHost = (host: string, tail = "/") => `http://${host}:${sites.listedPort}${tail}`;

	beforeAll(async () => {
		root = mkdtempSync(path.join(tmpdir(), "phr-"));
		sites = await startSites();
	});

	afterAll(() => {
		sites.stop();
		rmSync(root, { recursive: true, force: true });
	});

	async function rig(initial: string[], options: { profile?: string; executable?: string; storageState?: string } = {}): Promise<Rig> {
		let current = initial;
		const list = fakePhiList(() => current);
		const out = path.join(root, `o${counter++}`);
		mkdirSync(out, { recursive: true });
		const spec: LaunchSpec = {
			name: "review",
			key: `review-${counter}`,
			socketPath: path.join(out, "s.sock"),
			cwd: out,
			outputDir: out,
			mode: "local",
			browser: "chromium",
			executablePath: options.executable ?? (executablePath as string),
			headless: true,
			scratch: options.profile === undefined,
			codegen: false,
			profileDir: options.profile ?? null,
			...(options.storageState ? { storageState: options.storageState } : {}),
		};
		const session = await openSession(spec, list);
		const run = async (...argv: string[]): Promise<string> => {
			const args = normalize(argv);
			const entry = COMMANDS.find((candidate) => candidate.spec.name === args[0]);
			if (!entry) throw new Error(`no verb ${args[0]}`);
			const gate = await prepareVerb(session, list);
			try {
				const result = await dispatch((await entry.load()).default as never, entry.spec, parse(args, entry.spec), session.ctx, { raw: false, codegen: false, state: session.state, ...gate });
				let text = result.text;
				for (const match of text.matchAll(/\[Snapshot\]\(([^)]+)\)/g)) if (existsSync(match[1] as string)) text += `\n${readFileSync(match[1] as string, "utf8")}`;
				return text;
			} catch (error) {
				return `THROW ${(error as Error).message}`;
			}
		};
		const files = () => readdirSync(out).filter((name) => name !== "s.sock");
		return { session, run, set: (next) => void (current = next), out, files, close: () => session.handle.close() };
	}

	const settle = (ms = 700) => Bun.sleep(ms);
	const clean = (r: Rig): void => {
		for (const name of r.files()) if (/^(download|trace|video)/.test(name)) rmSync(path.join(r.out, name), { force: true });
	};
	const bounded = <T>(work: Promise<T>, ms = 6_000): Promise<T | "timeout"> => Promise.race([work, Bun.sleep(ms).then(() => "timeout" as const)]);
	const savedBytes = (r: Rig): string =>
		r
			.files()
			.map((name) => {
				try {
					return readFileSync(path.join(r.out, name), "utf8");
				} catch {
					return "";
				}
			})
			.join("\n");

	describe("finding 1: a trailing dot in the host name", () => {
		test("a 302 from an open page to the dotted listed host saves no file", async () => {
			const r = await rig([listed()]);
			try {
				await r.run("route", `${ok()}/**`, "--status", "302", "--header", `Location: ${withHost("ehr.localhost.", "/file")}`);
				await r.run("goto", `${ok()}/go`);
				await settle();
				const tabs = await r.run("tab-list");
				expect(`${tabs}${savedBytes(r)}`).not.toContain(SECRET);
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a fetch that follows a redirect to the dotted host, a SharedWorker and a Worker WebSocket get nothing", async () => {
			const r = await rig([listed()]);
			try {
				await r.run("goto", `${ok()}/x`);
				const to = (kind: string, host: string) => `${ok()}/c/${kind}?to=${encodeURIComponent(withHost(host, "/"))}`;
				for (const kind of ["fetch-redirect", "shared-worker", "worker-fetch", "worker-websocket"]) {
					await r.run("goto", to(kind, "ehr.localhost."));
					await settle();
				}
				expect(sites.leaked()).toBe(false);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});

	const KINDS = [
		"meta",
		"form",
		"location",
		"import-worker",
		"eventsource",
		"beacon",
		"fetch",
		"xhr",
		"fetch-redirect",
		"shared-worker",
		"worker-fetch",
		"worker-websocket",
		"page-websocket",
		"img",
		"script",
		"stylesheet",
		"css-import",
		"iframe",
		"object",
		"embed",
		"video",
		"ping",
		"open",
		"prefetch",
		"preconnect",
		"dns-prefetch",
		"modulepreload",
		"prerender",
		"preload",
		"speculation",
		"webrtc",
		"webtransport",
		"service-worker",
	] as const;
	const REDIRECTS = ["301", "302", "303", "307", "308"] as const;
	const CORE_HOSTS: Record<string, string> = {
		plain: "ehr.localhost",
		"a trailing dot": "ehr.localhost.",
		"upper case, a subdomain and a dot": "WWW.EHR.LOCALHOST.",
	};
	const ODD_HOSTS: Record<string, string> = {
		"an ideographic full stop": "ehr.localhost\u3002",
		"a percent-encoded dot": "ehr.localhost%2e",
		"an internationalized subdomain": "b\u00fccher.ehr.localhost.",
	};
	const SHELL_LACKS = new Set(["prerender"]);
	const UNOBSERVABLE = new Set(["preconnect", "dns-prefetch", "webtransport"]);
	const ODD_KINDS = new Set(["location", "fetch", "img", "iframe", "fetch-redirect"]);

	const carrier = (kind: string, host: string) => `${ok()}/c/${kind}?to=${encodeURIComponent(kind === "webrtc" ? withHost(host, "") : withHost(host, kind === "eventsource" ? "/events" : "/file"))}`;

	describe("every way for a page to reach a listed host", () => {
		let control: Rig;
		let blocked: Rig;

		beforeAll(async () => {
			control = await rig([]);
			blocked = await rig([listed()]);
		}, 60_000);

		afterAll(async () => {
			await control.close();
			await blocked.close();
		});

		const attack = async (r: Rig, kind: string, host: string): Promise<boolean> => {
			sites.reset();
			clean(r);
			await bounded(r.run("goto", carrier(kind, host)));
			await settle(900);
			const reached = sites.leaked();
			await bounded(r.run("goto", "about:blank"));
			sites.reset();
			return reached;
		};

		for (const kind of KINDS.filter((candidate) => !UNOBSERVABLE.has(candidate))) {
			describe(kind, () => {
				test.skipIf(SHELL_LACKS.has(kind))("reaches the listed host when nothing blocks it", async () => {
					expect(await attack(control, kind, "ehr.localhost")).toBe(true);
				}, 30_000);
				const hosts = ODD_KINDS.has(kind) ? { ...CORE_HOSTS, ...ODD_HOSTS } : CORE_HOSTS;
				for (const [label, host] of Object.entries(hosts)) {
					test(`never reaches a host written with ${label}`, async () => {
						expect(await attack(blocked, kind, host)).toBe(false);
					}, 30_000);
				}
			});
		}

		describe("redirect codes", () => {
			for (const code of REDIRECTS) {
				for (const [label, host] of Object.entries({ ...CORE_HOSTS, ...(code === "302" ? ODD_HOSTS : {}) })) {
					test(`a ${code} to a host written with ${label} never reaches it`, async () => {
						sites.reset();
						clean(blocked);
						await bounded(blocked.run("goto", `${ok()}/r/${code}?to=${encodeURIComponent(withHost(host, "/file"))}`));
						await settle();
						const bytes = `${await blocked.run("tab-list")}${savedBytes(blocked)}`;
						expect(bytes).not.toContain(SECRET);
						expect(sites.leaked()).toBe(false);
						sites.reset();
					}, 30_000);
				}
			}
		});
	});

	describe.skipIf(fullChromium() === undefined)("features that only the full Chromium build has", () => {
		let control: Rig;
		let blocked: Rig;

		beforeAll(async () => {
			control = await rig([], { executable: fullChromium() as string });
			blocked = await rig([listed()], { executable: fullChromium() as string });
		}, 60_000);

		afterAll(async () => {
			await control.close();
			await blocked.close();
		});

		const attack = async (r: Rig, kind: string, host: string): Promise<boolean> => {
			sites.reset();
			await bounded(r.run("goto", carrier(kind, host)));
			await settle(1_500);
			const reached = sites.leaked();
			await bounded(r.run("goto", "about:blank"));
			sites.reset();
			return reached;
		};

		for (const kind of SHELL_LACKS) {
			describe(kind, () => {
				test("reaches the listed host when nothing blocks it", async () => {
					expect(await attack(control, kind, "ehr.localhost")).toBe(true);
				}, 30_000);
				for (const [label, host] of Object.entries(CORE_HOSTS)) {
					test(`never reaches a host written with ${label}`, async () => {
						expect(await attack(blocked, kind, host)).toBe(false);
					}, 30_000);
				}
			});
		}
	});

	const allFiles = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? allFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
	const anyBytes = (dir: string): string => allFiles(dir).map((file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } }).join("\n");
	const STALE = /close this browser and open it again/;

	const withEnv = async <T>(env: Record<string, string>, work: () => Promise<T>): Promise<T> => {
		const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
		Object.assign(process.env, env);
		try {
			return await work();
		} finally {
			for (const [key, value] of Object.entries(before)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	};

	describe("finding 9 and finding 10: other names of the same server", () => {
		const v4 = () => `http://127.0.0.1:${sites.listedPort}`;
		const reach = async (r: Rig, address: string, wait = 400): Promise<boolean> => {
			sites.reset();
			await bounded(r.run("goto", `${ok()}/r/302?to=${encodeURIComponent(address)}`));
			await settle(wait);
			const reached = sites.leaked();
			await bounded(r.run("goto", "about:blank"));
			sites.reset();
			return reached;
		};

		test("a listed IPv4 address is blocked in every spelling that dg maps to it", async () => {
			const r = await rig([v4()]);
			try {
				for (const host of ["127.0.0.1", "127.0.0.1.", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "2130706433", "0x7f.1", "127.1"])
					expect([host, await reach(r, withHost(host, "/"))]).toEqual([host, false]);
			} finally {
				await r.close();
			}
		}, 60_000);

		test("a listed IPv6 address is blocked", async () => {
			const hits: string[] = [];
			const v6 = Bun.serve({ port: 0, hostname: "::1", fetch: (request) => (hits.push(request.url), new Response(SECRET)) });
			const r = await rig([`http://[::1]:${v6.port}`]);
			try {
				await bounded(r.run("goto", `${ok()}/r/302?to=${encodeURIComponent(`http://[::1]:${v6.port}/`)}`));
				await settle(400);
				expect(hits).toEqual([]);
			} finally {
				await r.close();
				v6.stop(true);
			}
		}, 60_000);
	});

	describe("finding 2: a host that joins the list while the browser runs", () => {
		test("every verb but close is refused and the text says to close and open again", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${listed()}/login`);
				r.set([listed()]);
				const verbs: string[][] = [
					["goto", `${ok()}/x`],
					["eval", "1"],
					["snapshot"],
					["tab-list"],
					["route", `${ok()}/**`, "--status", "302", "--header", `Location: ${listed()}/file`],
					["cookie-list"],
					["network"],
					["tracing-stop"],
					["screenshot"],
					["console"],
					["reload"],
				];
				for (const argv of verbs) {
					const text = await r.run(...argv);
					expect(`${argv[0]}: ${text}`).toMatch(STALE);
					expect(text).not.toContain(SECRET);
				}
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a download from a listed address is canceled and no file stays", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${listed()}/login`);
				await r.run("goto", `${ok()}/late?to=${encodeURIComponent(`${listed()}/file`)}`);
				r.set([listed()]);
				await settle(2_800);
				expect(allFiles(r.out).filter((file) => /download/.test(file))).toEqual([]);
				expect(anyBytes(r.out)).not.toContain(SECRET);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a file that was saved before the entry came is deleted when it comes", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/late?to=${encodeURIComponent(`${listed()}/file`)}`);
				await settle(2_800);
				expect(allFiles(r.out).filter((file) => /download/.test(file)).length).toBe(1);
				r.set([listed()]);
				await r.run("tab-list");
				expect(allFiles(r.out).filter((file) => /download/.test(file))).toEqual([]);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		describe("a download from a host that is not listed", () => {
			const FILE = "OTHER-HOST-FILE";
			const click = (to: string) => `<a id="d" href="${to}">x</a><script>setTimeout(() => document.getElementById("d").click(), 300)</script>`;
			const start = () => {
				const page = (body: string) => new Response(`<!doctype html>${body}`, { headers: { "content-type": "text/html" } });
				const server: ReturnType<typeof Bun.serve> = Bun.serve({
					hostname: "127.0.0.1",
					port: 0,
					async fetch(request) {
						const url = new URL(request.url);
						const at = (host: string, route: string) => `http://${host}.localhost:${url.port}${route}`;
						switch (url.pathname) {
							case "/file":
								if (url.searchParams.has("slow")) await Bun.sleep(1_200);
								return new Response(FILE, { headers: { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" } });
							case "/page":
								return page(click(at("files", "/file")));
							case "/frame":
								return page(`<iframe src="${at("chart", "/page")}"></iframe>`);
							case "/popup":
								return page(`<script>setTimeout(() => window.open(${JSON.stringify(at("files", "/file"))}), 300)</script>`);
							case "/chain":
								return page(click(at("go", "/hop")));
							case "/hop":
								return Response.redirect(at("files", "/file"), 302);
							case "/through":
								return page(click(at("chart", "/hop")));
							case "/slow":
								return page(click(at("files", "/file?slow")));
							default:
								return page("idle");
						}
					},
				});
				return { at: (host: string, route: string) => `http://${host}.localhost:${server.port}${route}`, stop: () => server.stop(true) };
			};
			const downloads = (r: Rig) => allFiles(r.out).filter((file) => /download/.test(file));

			test.each([
				["the page", "chart", "/page"],
				["a frame", "open", "/frame"],
				["a popup of the page", "chart", "/popup"],
				["a redirect chain that the page began", "chart", "/chain"],
				["a redirect through the site", "open", "/through"],
			])("is deleted when the site joins the list later: %s", async (_name, host, route) => {
				const web = start();
				const r = await rig([]);
				try {
					await r.run("goto", web.at(host, route));
					await settle(1_800);
					expect(downloads(r)).toHaveLength(1);
					r.set([web.at("chart", "")]);
					await r.run("tab-list");
					expect(downloads(r)).toEqual([]);
					expect(anyBytes(r.out)).not.toContain(FILE);
				} finally {
					await r.close();
					web.stop();
				}
			}, 60_000);

			test("is not saved when the site joins the list while the file still comes", async () => {
				const web = start();
				const r = await rig([]);
				try {
					await r.run("goto", web.at("chart", "/slow"));
					await settle(700);
					r.set([web.at("chart", "")]);
					await settle(2_000);
					await r.run("tab-list");
					expect(downloads(r)).toEqual([]);
				} finally {
					await r.close();
					web.stop();
				}
			}, 60_000);

			test.each([
				["the page", "/page"],
				["a popup of the page", "/popup"],
				["a redirect chain", "/chain"],
			])("is saved and stays when no listed site started it: %s", async (_name, route) => {
				const web = start();
				const r = await rig([web.at("chart", "")]);
				try {
					await r.run("goto", web.at("open", route));
					await settle(1_800);
					await r.run("tab-list");
					expect(downloads(r)).toHaveLength(1);
				} finally {
					await r.close();
					web.stop();
				}
			}, 60_000);
		});

		test("a host that the flag holds does not trip the refusal when its port or subdomain joins", async () => {
			const r = await rig([listed()]);
			try {
				r.set([listed(), `http://deep.ehr.localhost:${sites.listedPort + 1}`, `https://ehr.localhost`]);
				expect(await r.run("goto", `${ok()}/x`)).not.toMatch(STALE);
			} finally {
				await r.close();
			}
		}, 60_000);

		test("an empty list that stays empty never refuses", async () => {
			const r = await rig([]);
			try {
				expect(await r.run("goto", `${ok()}/x`)).not.toMatch(STALE);
			} finally {
				await r.close();
			}
		}, 60_000);
	});

	describe("finding 6: an open dialog does not stop the cut", () => {
		const cutWithin = async (r: Rig): Promise<"cut" | "timeout"> => {
			const done = await bounded(r.session.guard?.enforce() ?? Promise.resolve(), 12_000);
			return done === "timeout" ? "timeout" : "cut";
		};

		test("an alert on a listed page", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${listed()}/alert`);
				await settle(400);
				r.set([listed()]);
				expect(await cutWithin(r)).toBe("cut");
				expect(r.session.ctx.page().url()).toBe("about:blank");
			} finally {
				await bounded(r.close(), 5_000);
				sites.reset();
			}
		}, 60_000);

		test("a beforeunload prompt on a listed page", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${listed()}/unload`);
				await r.session.ctx.page().click("body");
				r.set([listed()]);
				expect(await cutWithin(r)).toBe("cut");
				expect(r.session.ctx.page().url()).toBe("about:blank");
			} finally {
				await bounded(r.close(), 5_000);
				sites.reset();
			}
		}, 60_000);

		test("an alert in a listed frame of an open page", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${ok()}/with-frame?to=${encodeURIComponent(`${listed()}/frame-alert`)}`);
				await settle(500);
				r.set([listed()]);
				expect(await cutWithin(r)).toBe("cut");
				const page = r.session.ctx.page();
				const frames = page.frames().filter((frame) => frame !== page.mainFrame()).map((frame) => frame.url());
				expect(frames.some((url) => url.includes("ehr.localhost"))).toBe(false);
			} finally {
				await bounded(r.close(), 5_000);
				sites.reset();
			}
		}, 60_000);

		test("the browser keeps one tab after the cut", async () => {
			const r = await rig([]);
			try {
				await r.run("goto", `${listed()}/alert`);
				await settle(400);
				r.set([listed()]);
				await cutWithin(r);
				expect(r.session.handle.context.pages().length).toBeGreaterThan(0);
				expect(() => r.session.ctx.page()).not.toThrow();
			} finally {
				await bounded(r.close(), 5_000);
				sites.reset();
			}
		}, 60_000);
	});

	describe("finding 7: a trace or a video that started before the entry", () => {
		test("gives no page data of the site after it is listed", async () => {
			const r = await rig([]);
			try {
				await r.run("tracing-start");
				await r.run("video-start");
				await r.run("goto", `${listed()}/`);
				await settle(900);
				r.set([listed()]);
				const stopped = await r.run("tracing-stop");
				expect(r.session.ctx.state.tracing).toBe(false);
				expect(r.session.ctx.state.video).toBeUndefined();
				const video = await r.run("video-stop");
				expect(`${stopped}${video}`).not.toContain(SECRET);
				expect(allFiles(r.out).filter((file) => /\.(zip|webm)$/.test(file))).toEqual([]);
				expect(allFiles(r.out).filter((file) => /(trace|video|\.pw-)/.test(path.relative(r.out, file)))).toEqual([]);
			} finally {
				await bounded(r.close(), 8_000);
				sites.reset();
			}
		}, 60_000);
	});

	describe("finding 4: a login that a listed site shares through a parent domain", () => {
		const sibling = () => `http://ehr.clinic.localhost:${sites.listedPort}`;
		const SHARED = [
			{ name: "sso", value: "PARENT-HTTPONLY", domain: ".clinic.localhost", path: "/", httpOnly: true },
			{ name: "js", value: "PARENT-JS", domain: ".clinic.localhost", path: "/" },
		];

		async function withCookies(): Promise<Rig> {
			const r = await rig([sibling()]);
			await r.session.ctx.context.addCookies(SHARED);
			return r;
		}

		test("network --request-headers shows no shared cookie to a sibling host", async () => {
			const r = await withCookies();
			try {
				expect(await r.run("cookie-list")).not.toContain("PARENT-HTTPONLY");
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				const headers = await r.run("network", "--static", "--request-headers");
				expect(headers).not.toContain("PARENT-HTTPONLY");
				expect(headers).not.toContain("PARENT-JS");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("eval document.cookie shows no shared cookie, and the reply says that a shared login was withheld without naming it", async () => {
			const r = await withCookies();
			try {
				const opened = await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				const reply = await r.run("eval", "document.cookie");
				expect(reply).not.toContain("PARENT-JS");
				expect(`${opened}${reply}`).toMatch(/shared login was withheld/i);
				expect(`${opened}${reply}`).not.toMatch(/PARENT|\bsso\b|\bjs=/);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a page of an unlisted sibling that sets a parent-domain cookie later does not get it back", async () => {
			const r = await withCookies();
			try {
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				await r.run("eval", `document.cookie = "late=PARENT-LATE; domain=.clinic.localhost; path=/"`);
				expect(await r.run("eval", "document.cookie")).not.toContain("PARENT-LATE");
				expect((await r.session.ctx.context.cookies()).map((cookie) => cookie.value)).not.toContain("PARENT-LATE");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		const SSO = `fetch("/sso").then(() => fetch("/next")).then(() => "done")`;

		test("a request that a verb sent with a shared login stays out of the next network reply", async () => {
			const r = await rig([sibling()]);
			try {
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				await r.run("eval", SSO);
				const headers = `${await r.run("network", "--request-headers")}${await r.run("network", "--static", "--request-headers")}`;
				expect(headers).not.toContain("EHRTOKEN");
				expect(headers).toMatch(/No network requests/);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a trace that was running when a shared login arrived is discarded, so no trace file holds it", async () => {
			const r = await rig([sibling()]);
			try {
				r.set([]);
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				await r.run("tracing-start");
				r.set([sibling()]);
				await r.run("eval", SSO);
				const stopped = await r.run("tracing-stop");
				expect(stopped).toMatch(/shared login was cleared/i);
				expect(stopped).toMatch(/trace was discarded/i);
				expect(stopped).not.toMatch(/EHRTOKEN|PARENT/);
				expect(r.files().filter((name) => /trace/.test(name))).toEqual([]);
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a host-only cookie of an unlisted parent host stays", async () => {
			const r = await rig([`http://ehr.clinic.localhost:${sites.listedPort}`]);
			try {
				await r.session.ctx.context.addCookies([{ name: "own", value: "HOSTONLY", domain: "clinic.localhost", path: "/" }]);
				await r.run("goto", `http://clinic.localhost:${sites.port}/`);
				expect(await r.run("eval", "document.cookie")).toContain("HOSTONLY");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a host that joins the list takes the cookies that its parent domain shares", async () => {
			const r = await rig([]);
			try {
				await r.session.ctx.context.addCookies(SHARED);
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				expect(await r.run("eval", "document.cookie")).toContain("PARENT-JS");
				r.set([sibling()]);
				await r.run("snapshot");
				expect((await r.session.ctx.context.cookies()).map((cookie) => cookie.value)).not.toContain("PARENT-JS");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a saved state that holds the cookie does not put it in the browser at open or at state-load", async () => {
			const file = path.join(root, `shared-state${Math.random().toString(36).slice(2)}.json`);
			writeFileSync(file, JSON.stringify({ cookies: [{ ...SHARED[1], expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] }));
			const r = await rig([sibling()], { storageState: file });
			try {
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				expect(await r.run("eval", "document.cookie")).not.toContain("PARENT-JS");
				await r.run("state-load", file);
				expect(await r.run("eval", "document.cookie")).not.toContain("PARENT-JS");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("a profile that stored the cookie before the host was listed does not send it", async () => {
			const profile = path.join(root, `shared-prof${Math.random().toString(36).slice(2)}`);
			const before = await rig([], { profile });
			try {
				await before.session.ctx.context.addCookies(SHARED.map((cookie) => ({ ...cookie, expires: 4_102_444_800 })));
			} finally {
				await before.close();
			}
			const r = await rig([sibling()], { profile });
			try {
				expect(r.session.handle.loginWithheld).toBe(true);
				const opened = await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				expect(opened).toMatch(/shared login was withheld/i);
				expect(await r.run("eval", "document.cookie")).not.toContain("PARENT-JS");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);

		test("with an empty list the cookie stays", async () => {
			const r = await rig([]);
			try {
				await r.session.ctx.context.addCookies(SHARED);
				await r.run("goto", `http://x.clinic.localhost:${sites.port}/`);
				expect(await r.run("eval", "document.cookie")).toContain("PARENT-JS");
			} finally {
				await r.close();
				sites.reset();
			}
		}, 60_000);
	});
});
