import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { sentinelPaths } from "../src/prototype/paths";
import {
	injectIntoHtml,
	startServer,
	type RunningServer,
} from "../src/prototype/serve";
import { makeTempDir } from "./git-repo-fixtures";

const TOOLS = [
	{ name: "get_prototype_state" },
	{ name: "list_prototype_variants" },
];

let root: string;
let server: RunningServer | undefined;

const basePort = () => 41000 + Math.floor(Math.random() * 2000);

beforeEach(() => {
	root = makeTempDir("dg-prototype-serve-");
});

afterEach(() => {
	server?.stop();
	server = undefined;
	rmSync(root, { recursive: true, force: true });
});

async function serve(options: { idleSec?: number; onIdle?: () => void } = {}) {
	const htmlFile = join(root, "page.html");
	writeFileSync(
		htmlFile,
		"<html><head><title>t</title></head><body><p>hello</p></body></html>",
	);
	const paths = sentinelPaths(join(root, "sentinels"));
	server = await startServer({
		htmlFile,
		name: "demo",
		paths,
		port: basePort(),
		tools: TOOLS,
		...options,
	});
	const url = `http://127.0.0.1:${server.port}`;
	const post = (body: unknown) =>
		fetch(`${url}/prototype-decision`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Sec-Fetch-Site": "same-origin",
			},
			body: JSON.stringify(body),
		});
	return { url, paths, post };
}

describe("prototype serve", () => {
	test("injects the decision client, favicon, and WebMCP tools into the page", async () => {
		const { url } = await serve();
		const html = await (await fetch(url)).text();
		expect(html).toContain('<link rel="icon"');
		expect(html).toContain("window.prototypeDecide");
		expect(html).toContain('"get_prototype_state"');
		expect(html.indexOf("window.prototypeDecide")).toBeLessThan(
			html.indexOf("</body>"),
		);
		expect(html.indexOf("globalThis.dgIcons")).toBeGreaterThan(html.indexOf("<head>"));
		expect(html.indexOf("globalThis.dgIcons")).toBeLessThan(html.indexOf("</head>"));
	});

	test("appends the client when the page has no body or head", () => {
		const page = injectIntoHtml("<p>x</p>", "demo", TOOLS);
		expect(page.startsWith("<p>x</p>")).toBe(true);
		expect(page).toContain("prototypePlanDecision");
		expect(page).toContain("globalThis.dgIcons");
	});

	test("a confirm writes the notes, the source, and then the selection sentinel", async () => {
		const { post, paths } = await serve();
		const response = await post({
			action: "confirm",
			variant: "B",
			notes: "keep it",
		});
		expect(await response.json()).toEqual({ ok: true, waiter: false });
		expect(readFileSync(paths.selection, "utf8")).toBe("B\n");
		expect(readFileSync(paths.notes, "utf8")).toBe("keep it");
		expect(readFileSync(paths.source, "utf8")).toBe("browser\n");
	});

	test("a confirm stores a loopback page url for the acceptance record", async () => {
		const { post, paths } = await serve();
		await post({
			action: "confirm",
			variant: "B",
			url: "http://127.0.0.1:4321/?variant=B",
		});
		expect(readFileSync(paths.url, "utf8")).toBe("http://127.0.0.1:4321/?variant=B\n");
	});

	test("a confirm ignores a page url that is off loopback or carries credentials but still records the pick", async () => {
		const { post, paths } = await serve();
		for (const url of ["https://example.com/", "http://user:pw@127.0.0.1:4321/", "not a url", 7]) {
			const response = await post({ action: "confirm", variant: "B", url });
			expect(await response.json()).toEqual({ ok: true, waiter: false });
			expect(existsSync(paths.url)).toBe(false);
			expect(readFileSync(paths.selection, "utf8")).toBe("B\n");
		}
	});

	test("the injected client posts the page url", async () => {
		const { url } = await serve();
		const html = await (await fetch(url)).text();
		expect(html).toContain("url: window.location.href");
	});

	test("selftest:true writes to a sibling -selftest sentinel dir, never the real one", async () => {
		const { post, paths } = await serve();
		const response = await post({
			action: "confirm",
			variant: "B",
			notes: "automated click",
			selftest: true,
		});
		expect(await response.json()).toEqual({ ok: true, waiter: false });
		expect(existsSync(paths.selection)).toBe(false);
		const selftestPaths = sentinelPaths(`${paths.dir}-selftest`);
		expect(readFileSync(selftestPaths.selection, "utf8")).toBe("B\n");
		expect(readFileSync(selftestPaths.source, "utf8")).toBe("browser\n");
	});

	test("a reject writes the notes, the source, or a bare newline when there are none", async () => {
		const { post, paths } = await serve();
		await post({ action: "reject", notes: "no" });
		expect(readFileSync(paths.reject, "utf8")).toBe("no");
		expect(readFileSync(paths.source, "utf8")).toBe("browser\n");
		await post({ action: "reject" });
		expect(readFileSync(paths.reject, "utf8")).toBe("\n");
	});

	test("a more verdict writes the notes and the source, or a bare newline when there are none", async () => {
		const { post, paths } = await serve();
		await post({ action: "more", notes: "wilder" });
		expect(readFileSync(paths.more, "utf8")).toBe("wilder");
		expect(readFileSync(paths.source, "utf8")).toBe("browser\n");
		expect(existsSync(paths.reject)).toBe(false);
		await post({ action: "more" });
		expect(readFileSync(paths.more, "utf8")).toBe("\n");
	});

	test("a plan decision is normalized and stored, and also writes the source", async () => {
		const { post, paths } = await serve();
		await post({ decision: "rework", notes: "reorder" });
		expect(JSON.parse(readFileSync(paths.decision, "utf8"))).toEqual({
			decision: "REWORK",
			notes: "reorder",
		});
		expect(readFileSync(paths.source, "utf8")).toBe("browser\n");
	});

	test.each([
		[{ decision: "maybe" }, "decision must be"],
		[{ action: "drop" }, "action must be"],
		[{ action: "confirm" }, "variant is required"],
		[
			{ action: "confirm", variant: "Z", variants: ["A"] },
			"not in allowed list",
		],
	])("rejects the invalid decision %j", async (body, message) => {
		const { post, paths } = await serve();
		const response = await post(body);
		expect(response.status).toBe(400);
		expect(((await response.json()) as { error: string }).error).toContain(
			message,
		);
		expect(existsSync(paths.selection)).toBe(false);
	});

	test("rejects a malformed body and non-object JSON", async () => {
		const { url } = await serve();
		for (const body of ["{", "[]", "null"]) {
			const response = await fetch(`${url}/prototype-decision`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Sec-Fetch-Site": "same-origin",
				},
				body,
			});
			expect(response.status).toBe(400);
		}
		expect((await fetch(`${url}/x`, { method: "PUT" })).status).toBe(405);
	});

	test("answers 409 and writes nothing when the page token is stale", async () => {
		const { url, paths, post } = await serve();
		const { token } = (await (await fetch(`${url}/prototype-reload`)).json()) as {
			token: string;
		};
		const stale = await post({ action: "confirm", variant: "A", reloadToken: `${token}-old` });
		expect(stale.status).toBe(409);
		expect(existsSync(paths.selection)).toBe(false);
		const fresh = await post({ action: "confirm", variant: "A", reloadToken: token });
		expect(fresh.status).toBe(200);
		expect(existsSync(paths.selection)).toBe(true);
	});

	test("answers 409 to a browser request that sends no page token", async () => {
		const { url, paths } = await serve();
		const response = await fetch(`${url}/prototype-decision`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Sec-Fetch-Site": "same-origin",
				"Sec-Fetch-Mode": "cors",
			},
			body: JSON.stringify({ action: "confirm", variant: "A" }),
		});
		expect(response.status).toBe(409);
		expect(existsSync(paths.selection)).toBe(false);
	});

	test("serves the current reload token inside the page", async () => {
		const { url } = await serve();
		const { token } = (await (await fetch(`${url}/prototype-reload`)).json()) as { token: string };
		const html = await (await fetch(url)).text();
		expect(html).toContain(JSON.stringify(token));
	});

	describe("cross-site protection", () => {
		const valid = {
			"Content-Type": "application/json",
			"Sec-Fetch-Site": "same-origin",
		};
		const attempt = async (headers: Record<string, string>) => {
			const { url, paths } = await serve();
			const response = await fetch(`${url}/prototype-decision`, {
				method: "POST",
				headers,
				body: JSON.stringify({ action: "confirm", variant: "A" }),
			});
			return { response, paths, url };
		};

		test("rejects a text/plain body that skips the preflight", async () => {
			const { response, paths } = await attempt({
				...valid,
				"Content-Type": "text/plain",
			});
			expect(response.status).toBe(415);
			expect(existsSync(paths.selection)).toBe(false);
		});

		test("rejects a foreign Origin", async () => {
			const { response, paths } = await attempt({
				...valid,
				Origin: "https://evil.example",
			});
			expect(response.status).toBe(403);
			expect(existsSync(paths.selection)).toBe(false);
		});

		test("rejects a local Origin on another port", async () => {
			const { response } = await attempt({
				...valid,
				Origin: "http://localhost:1",
			});
			expect(response.status).toBe(403);
		});

		test.each(["cross-site", "same-site"])(
			"rejects Sec-Fetch-Site %s",
			async (site) => {
				const { response, paths } = await attempt({
					...valid,
					"Sec-Fetch-Site": site,
				});
				expect(response.status).toBe(403);
				expect(existsSync(paths.selection)).toBe(false);
			},
		);

		test("rejects a missing Sec-Fetch-Site", async () => {
			const { response } = await attempt({
				"Content-Type": "application/json",
			});
			expect(response.status).toBe(403);
		});

		test.each(["localhost", "127.0.0.1"])(
			"accepts the server's own %s Origin with a JSON charset and Sec-Fetch-Site none",
			async (host) => {
				const { url } = await serve();
				const response = await fetch(`${url}/prototype-decision`, {
					method: "POST",
					headers: {
						"Content-Type": "application/json; charset=utf-8",
						"Sec-Fetch-Site": "none",
						Host: `${host}:${new URL(url).port}`,
						Origin: `http://${host}:${new URL(url).port}`,
					},
					body: JSON.stringify({ action: "confirm", variant: "A" }),
				});
				expect(response.status).toBe(200);
			},
		);
	});

	test("reports decision state without consuming it", async () => {
		const { url, post, paths } = await serve();
		const state = async () =>
			(
				(await (await fetch(`${url}/prototype-state`)).json()) as {
					status: string;
				}
			).status;
		expect(await state()).toBe("pending");
		await post({ decision: "APPROVED" });
		expect(await state()).toBe("approved");
		rmSync(paths.decision);
		await post({ action: "reject", notes: "x" });
		expect(await state()).toBe("rejected");
		rmSync(paths.reject);
		await post({ action: "more", notes: "x" });
		expect(await state()).toBe("more");
		rmSync(paths.more);
		await post({ action: "confirm", variant: "A" });
		expect(await state()).toBe("approved");
		expect(existsSync(paths.selection)).toBe(true);
	});

	test("serves the reload token and the changes manifest, ignoring a malformed one", async () => {
		const { url, paths } = await serve();
		expect(await (await fetch(`${url}/prototype-reload`)).json()).toEqual({
			token: "0",
		});
		mkdirSync(paths.dir, { recursive: true });
		writeFileSync(paths.reload, "123\n");
		expect(await (await fetch(`${url}/prototype-reload`)).json()).toEqual({
			token: "123",
		});
		expect(await (await fetch(`${url}/prototype-changes`)).json()).toEqual({});
		writeFileSync(paths.changes, '{"rev":"123","screens":[{"id":"list"}]}');
		expect(
			(
				(await (await fetch(`${url}/prototype-changes`)).json()) as {
					rev: string;
				}
			).rev,
		).toBe("123");
		writeFileSync(paths.changes, "{");
		expect(await (await fetch(`${url}/prototype-changes`)).json()).toEqual({});
	});

	test("refuses a request whose Host header is not local", async () => {
		const { url } = await serve();
		const port = Number(new URL(url).port);
		const reply = await new Promise<string>((resolve, reject) => {
			const socket = createConnection({ host: "127.0.0.1", port }, () =>
				socket.write(
					"GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n",
				),
			);
			let data = "";
			socket.on("data", (chunk) => {
				data += chunk;
			});
			socket.on("end", () => resolve(data));
			socket.on("error", reject);
		});
		expect(reply.split("\r\n")[0]).toContain("403");
	});

	test("skips an occupied port and tears the server down on stop", async () => {
		const first = await serve();
		const second = await startServer({
			htmlFile: join(root, "page.html"),
			name: "demo",
			paths: first.paths,
			port: server?.port,
			tools: TOOLS,
		});
		expect(second.port).toBeGreaterThan(server?.port ?? 0);
		second.stop();
		await expect(
			fetch(`http://127.0.0.1:${second.port}/prototype-state`),
		).rejects.toThrow();
		server?.stop();
		await expect(fetch(`${first.url}/prototype-state`)).rejects.toThrow();
	});

	test("stops itself after the idle window and reports it", async () => {
		let idle = false;
		const { url } = await serve({
			idleSec: 1,
			onIdle: () => void (idle = true),
		});
		await Bun.sleep(2600);
		expect(idle).toBe(true);
		await expect(fetch(`${url}/prototype-state`)).rejects.toThrow();
	});

	describe("loopback guard", () => {
		const send = async (host: string, headers: Record<string, string>) => {
			const { url } = await serve();
			const port = new URL(url).port;
			return fetch(`${url}/prototype-decision`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Host: host.replace("PORT", port),
					...Object.fromEntries(
						Object.entries(headers).map(([k, v]) => [k, v.replace("PORT", port)]),
					),
				},
				body: JSON.stringify({ action: "more", selftest: true }),
			});
		};

		test.each(["localhost", "127.0.0.1", "[::1]"])(
			"accepts %s when Host and Origin agree and the browser sends no fetch metadata",
			async (name) => {
				const response = await send(`${name}:PORT`, { Origin: `http://${name}:PORT` });
				expect(response.status).toBe(200);
			},
		);

		test("accepts a same-origin 127.0.0.1 post", async () => {
			const response = await send("127.0.0.1:PORT", {
				Origin: "http://127.0.0.1:PORT",
				"Sec-Fetch-Site": "same-origin",
			});
			expect(response.status).toBe(200);
		});

		test("refuses an origin that names a different loopback host than Host", async () => {
			const response = await send("127.0.0.1:PORT", {
				Origin: "http://localhost:PORT",
				"Sec-Fetch-Site": "same-origin",
			});
			expect(response.status).toBe(403);
		});

		test("refuses a foreign origin", async () => {
			const response = await send("127.0.0.1:PORT", { Origin: "http://evil.example" });
			expect(response.status).toBe(403);
		});

		test("refuses a rebound Host name", async () => {
			const response = await send("evil.example:PORT", { Origin: "http://evil.example:PORT" });
			expect(response.status).toBe(403);
		});

		test("refuses cross-site fetch metadata and a post with no origin signal", async () => {
			expect(
				(await send("127.0.0.1:PORT", { Origin: "http://127.0.0.1:PORT", "Sec-Fetch-Site": "cross-site" })).status,
			).toBe(403);
			expect((await send("127.0.0.1:PORT", {})).status).toBe(403);
		});
	});
});
