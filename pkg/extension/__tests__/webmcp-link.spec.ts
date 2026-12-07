import { describe, expect, it } from "bun:test";
import { WEBMCP_SCRIPT_MAX_BYTES } from "@dg/common";
import { createWebMcpSigner } from "@/lib/background/webmcp-signing";
import { fetchWebMcpLink, rawLinkOf, type LinkFetch } from "@/lib/background/webmcp-link";
import { createWebMcpScripts, handleWebMcpRequest, WEBMCP_MESSAGES } from "@/lib/background/webmcp-scripts";

const SCRIPT = `// ==WebMcpScript==
// @name Notion clip
// @match https://www.notion.so/*
// ==/WebMcpScript==
document.modelContext.registerTool({ name: "dg_notion_clip", description: "x", execute: () => "ok" });`;

const digest = async (text: string) => `d${text.length}`.padEnd(64, "0");

function answer(
	body: string | Uint8Array,
	{ url, type = "text/plain; charset=utf-8", status = 200, length }: { url: string; type?: string | null; status?: number; length?: number },
): Response {
	const response = new Response(body as BodyInit, { status, headers: type === null ? {} : { "content-type": type, ...(length === undefined ? {} : { "content-length": String(length) }) } });
	Object.defineProperty(response, "url", { value: url });
	return response;
}

function fetcher(make: (url: string) => Response): { fetch: LinkFetch; calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		fetch: async (url) => {
			calls.push(url);
			return make(url);
		},
	};
}

describe("rawLinkOf", () => {
	it("turns a GitHub blob link into the raw link", () => {
		expect(rawLinkOf("https://github.com/acme/scripts/blob/v1.2.0/web/clip.js")).toBe(
			"https://raw.githubusercontent.com/acme/scripts/v1.2.0/web/clip.js",
		);
	});

	it("drops the query and fragment of a GitHub blob link", () => {
		expect(rawLinkOf("https://github.com/acme/scripts/blob/main/clip.js?plain=1#L4")).toBe(
			"https://raw.githubusercontent.com/acme/scripts/main/clip.js",
		);
	});

	it.each([
		"https://raw.githubusercontent.com/acme/scripts/main/clip.js",
		"https://cdn.jsdelivr.net/gh/acme/scripts@1.2.0/clip.js",
		"https://unpkg.com/clip@1.2.0/dist/clip.js",
		"https://cdnjs.cloudflare.com/ajax/libs/clip/1.2.0/clip.min.js",
	])("keeps the link %s as it is", (link) => {
		expect(rawLinkOf(link)).toBe(link);
	});

	it.each([
		["http://example.test/a.js", "https"],
		["ftp://example.test/a.js", "https"],
		["not a link", "link"],
		["https://user:pw@example.test/a.js", "credentials"],
		[`https://example.test/${"a".repeat(2100)}`, "long"],
	])("refuses %s", (link, word) => {
		expect(() => rawLinkOf(link)).toThrow(word);
	});
});

describe("fetchWebMcpLink", () => {
	const URL_IN = "https://github.com/acme/scripts/blob/main/notion-clip.js";
	const RAW = "https://raw.githubusercontent.com/acme/scripts/main/notion-clip.js";

	it("fetches the raw link once and reports name, sites, tools, size, hash and source", async () => {
		const { fetch, calls } = fetcher((url) => answer(SCRIPT, { url }));
		const result = await fetchWebMcpLink(URL_IN, { fetch, digest });
		expect(calls).toEqual([RAW]);
		expect(result).toEqual({
			code: SCRIPT,
			name: "Notion clip",
			matches: ["https://www.notion.so/*"],
			tools: ["dg_notion_clip"],
			bytes: new TextEncoder().encode(SCRIPT).length,
			sha256: await digest(SCRIPT),
			fetchedFrom: RAW,
			movedToHost: undefined,
		});
	});

	it("keeps a byte order mark so the hash matches the downloaded file", async () => {
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SCRIPT)]);
		const { fetch } = fetcher((url) => answer(bytes, { url }));
		const result = await fetchWebMcpLink(URL_IN, { fetch, digest });
		expect(result.code.startsWith("\uFEFF")).toBe(true);
		expect(result.name).toBe("Notion clip");
		expect(result.sha256).toBe(await digest(`\uFEFF${SCRIPT}`));
		expect(result.bytes).toBe(bytes.length);
	});

	it("names the script after the file when the header has no name", async () => {
		const { fetch } = fetcher((url) => answer("registerTool({});", { url }));
		expect((await fetchWebMcpLink(URL_IN, { fetch, digest })).name).toBe("notion-clip");
	});

	it("sends no credentials and follows redirects", async () => {
		let init: RequestInit | undefined;
		await fetchWebMcpLink(URL_IN, {
			fetch: async (url, options) => {
				init = options;
				return answer(SCRIPT, { url });
			},
			digest,
		});
		expect(init).toMatchObject({ credentials: "omit", redirect: "follow", cache: "no-store" });
	});

	it("shows the host that served the script when a redirect crossed hosts", async () => {
		const { fetch } = fetcher(() => answer(SCRIPT, { url: "https://objects.example.test/clip.js" }));
		const result = await fetchWebMcpLink(URL_IN, { fetch, digest });
		expect(result.movedToHost).toBe("objects.example.test");
		expect(result.fetchedFrom).toBe("https://objects.example.test/clip.js");
	});

	it("shows no host change for a redirect inside the same host", async () => {
		const { fetch } = fetcher(() => answer(SCRIPT, { url: "https://raw.githubusercontent.com/acme/scripts/abc123/notion-clip.js" }));
		expect((await fetchWebMcpLink(URL_IN, { fetch, digest })).movedToHost).toBeUndefined();
	});

	it("refuses a redirect that ended on http", async () => {
		const { fetch } = fetcher(() => answer(SCRIPT, { url: "http://example.test/clip.js" }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow("https");
	});

	it("refuses an answer that is not ok", async () => {
		const { fetch } = fetcher((url) => answer("nope", { url, status: 404 }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow("404");
	});

	it.each(["text/html; charset=utf-8", "application/octet-stream", "image/png", null])("refuses the content type %s", async (type) => {
		const { fetch } = fetcher((url) => answer(SCRIPT, { url, type }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow("script");
	});

	it.each(["application/javascript", "text/javascript; charset=utf-8", "application/x-javascript", "text/plain"])(
		"accepts the content type %s",
		async (type) => {
			const { fetch } = fetcher((url) => answer(SCRIPT, { url, type }));
			expect((await fetchWebMcpLink(URL_IN, { fetch, digest })).code).toBe(SCRIPT);
		},
	);

	it("refuses a declared length over the limit before it reads the body", async () => {
		const { fetch } = fetcher((url) => answer("x", { url, length: WEBMCP_SCRIPT_MAX_BYTES + 1 }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow(`${WEBMCP_SCRIPT_MAX_BYTES} bytes`);
	});

	it("refuses a body over the limit when the server declared nothing", async () => {
		const { fetch } = fetcher((url) => answer("x".repeat(WEBMCP_SCRIPT_MAX_BYTES + 1), { url }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow(`${WEBMCP_SCRIPT_MAX_BYTES} bytes`);
	});

	it("accepts a body of exactly the limit", async () => {
		const { fetch } = fetcher((url) => answer("x".repeat(WEBMCP_SCRIPT_MAX_BYTES), { url }));
		expect((await fetchWebMcpLink(URL_IN, { fetch, digest })).bytes).toBe(WEBMCP_SCRIPT_MAX_BYTES);
	});

	it("refuses a body that is not text", async () => {
		const { fetch } = fetcher((url) => answer(new Uint8Array([0xff, 0xfe, 0x00, 0x80]), { url }));
		await expect(fetchWebMcpLink(URL_IN, { fetch, digest })).rejects.toThrow("text");
	});

	it("says the link could not be reached when the fetch throws", async () => {
		await expect(
			fetchWebMcpLink(URL_IN, {
				fetch: async () => {
					throw new TypeError("Failed to fetch");
				},
				digest,
			}),
		).rejects.toThrow("Could not fetch");
	});

	it("refuses a link that is not https before any fetch", async () => {
		const { fetch, calls } = fetcher((url) => answer(SCRIPT, { url }));
		await expect(fetchWebMcpLink("http://example.test/a.js", { fetch, digest })).rejects.toThrow("https");
		expect(calls).toEqual([]);
	});
});

describe("adding a script from a link", () => {
	function setup() {
		const data: Record<string, unknown> = {};
		const storage = {
			local: {
				get: async (keys: string | string[] | null) =>
					keys === null ? { ...data } : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in data).map((key) => [key, data[key]])),
				set: async (items: Record<string, unknown>) => void Object.assign(data, items),
				remove: async (keys: string | string[]) => {
					for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
				},
			},
		};
		const signer = createWebMcpSigner({ loadKey: () => crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]) });
		const scripts = createWebMcpScripts({ signer, storage, scripting: null, userScripts: null, newId: () => "clip" });
		return { scripts };
	}
	const add = { type: WEBMCP_MESSAGES.add, name: "Notion clip", matches: ["https://www.notion.so/*"], code: SCRIPT, source: "link", origin: "https://cdn.jsdelivr.net/gh/acme/s@1.0.0/clip.js" };

	it("stores the script with source link and its origin, off until approved", async () => {
		const { scripts } = setup();
		const reply = await handleWebMcpRequest(scripts, add);
		expect(reply).toMatchObject({ ok: true, value: { id: "clip", source: "link", origin: add.origin, enabled: false } });
		const listed = await scripts.list();
		expect(listed.find((record) => record.id === "clip")).toMatchObject({ source: "link", origin: add.origin });
		expect(await scripts.code("clip")).toBe(SCRIPT);
	});

	it("refuses a link script without an origin", async () => {
		const { scripts } = setup();
		const { origin: _origin, ...withoutOrigin } = add;
		expect(await handleWebMcpRequest(scripts, withoutOrigin)).toMatchObject({ ok: false });
	});

	it("keeps source paste and no origin for a pasted script even when an origin is sent", async () => {
		const { scripts } = setup();
		const reply = await handleWebMcpRequest(scripts, { ...add, source: "paste" });
		expect(reply).toMatchObject({ ok: true, value: { source: "paste" } });
		expect((reply as { value: Record<string, unknown> }).value.origin).toBeUndefined();
	});

	it("approves a link script like a pasted one", async () => {
		const { scripts } = setup();
		const added = (await handleWebMcpRequest(scripts, add)) as { value: { sha256: string } };
		expect(await handleWebMcpRequest(scripts, { type: WEBMCP_MESSAGES.approve, id: "clip", sha256: added.value.sha256 })).toEqual({ ok: true, value: undefined });
		expect((await scripts.list()).find((record) => record.id === "clip")?.approvedAt).toBeNumber();
	});

	it("answers the fetch-link message through the injected fetcher", async () => {
		const { scripts } = setup();
		const reply = await handleWebMcpRequest(scripts, { type: WEBMCP_MESSAGES.fetchLink, url: "https://unpkg.com/clip@1.0.0/clip.js" }, {
			fetchLink: async (url) => ({ code: "c", name: url, matches: [], tools: [], bytes: 1, sha256: "s", fetchedFrom: url, movedToHost: undefined }),
		});
		expect(reply).toMatchObject({ ok: true, value: { name: "https://unpkg.com/clip@1.0.0/clip.js" } });
	});

	it("refuses an over-long link in the fetch-link message", async () => {
		const { scripts } = setup();
		const reply = await handleWebMcpRequest(scripts, { type: WEBMCP_MESSAGES.fetchLink, url: `https://a.test/${"x".repeat(3000)}` });
		expect(reply).toMatchObject({ ok: false });
	});
});
