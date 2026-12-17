import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { WEBMCP_TOOL_CLASSES } from "@dg/common";
import { Window } from "happy-dom";
import { registerOutlookTools, startOutlookCalendarPlugin, startOutlookPlugin } from "@/lib/features/webmcp-outlook/plugin";
import { installModelContextShim, type WebMcpTool } from "@/lib/features/webmcp-shim";

const REGISTRY_KEY = Symbol.for("dg.webmcp.tools");
const STARTED_KEYS = [Symbol.for("dg.webmcp.outlook"), Symbol.for("dg.webmcp.outlook-calendar"), Symbol.for("dg.webmcp.outlook.session")];
const OK = { Body: { ResponseMessages: { Items: [{ ResponseClass: "Success", ResponseCode: "NoError", Items: [] }] } } };

let window: Window;
let doc: Document;

function reset() {
	delete (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY];
	for (const key of STARTED_KEYS) delete (globalThis as unknown as Record<symbol, unknown>)[key];
}

beforeEach(() => {
	window = new Window({ url: "https://outlook.live.com/mail/" });
	doc = window.document as unknown as Document;
	reset();
});

afterEach(async () => {
	reset();
	await window.happyDOM.close();
});

const fakeTool = (name: string): WebMcpTool => ({ name, description: name, execute: () => "{}" });
const CALENDAR = "dg_outlook_calendar_";
const mailNames = Object.keys(WEBMCP_TOOL_CLASSES).filter((name) => !name.startsWith(CALENDAR));
const calendarNames = Object.keys(WEBMCP_TOOL_CLASSES).filter((name) => name.startsWith(CALENDAR));
const tools = mailNames.map(fakeTool);
const names = async () => (await installModelContextShim(doc).getTools()).map((tool) => tool.name);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("registerOutlookTools", () => {
	it("registers the mail tools when the page lists no tool", async () => {
		expect(await registerOutlookTools(doc, tools)).toBe(mailNames.length);
		expect((await names()).sort()).toEqual([...mailNames].sort());
	});

	it("registers nothing when the page has its own tool", async () => {
		installModelContextShim(doc).registerTool(fakeTool("search_mail"));
		expect(await registerOutlookTools(doc, tools)).toBe(0);
		expect(await names()).toEqual(["search_mail"]);
	});

	it("skips a dg_ tool that is already registered", async () => {
		installModelContextShim(doc).registerTool(fakeTool("dg_outlook_list"));
		expect(await registerOutlookTools(doc, tools)).toBe(mailNames.length - 1);
	});
});

describe("startOutlookPlugin", () => {
	it("registers the tools after load and calls OWA with the headers the page sent", async () => {
		const pageFetch = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(OK));
		const host = window as unknown as Parameters<typeof startOutlookPlugin>[0];
		Object.defineProperty(host, "fetch", { configurable: true, writable: true, value: pageFetch });
		startOutlookPlugin(host);
		await settle();
		expect((await names()).sort()).toEqual([...mailNames].sort());

		await host.fetch("/owa/service.svc?action=FindFolder&app=Mail", {
			headers: {
				authorization: "Bearer fixture-token",
				"x-anchormailbox": "PUID:fixture@example.com",
				"x-owa-sessionid": "fixture-session",
			},
		});
		const context = installModelContextShim(doc);
		const output = await context.executeTool({ name: "dg_outlook_delete", description: "" }, '{"ids":["AAMkFixtureItem1="]}');
		expect(JSON.parse(output)).toEqual({ deleted: 1, ids: ["AAMkFixtureItem1="] });
		const [url, init] = pageFetch.mock.calls.at(-1) as [string, RequestInit];
		expect(url).toBe("https://outlook.live.com/owa/service.svc?action=DeleteItem&app=Mail");
		expect(init.headers).toEqual(expect.objectContaining({ authorization: "Bearer fixture-token" }));
		expect(init.headers).not.toHaveProperty("x-owa-canary");
	});

	it("starts once per page, so a second start taps the page fetch and XHR no second time", async () => {
		const host = window as unknown as Parameters<typeof startOutlookPlugin>[0];
		Object.defineProperty(host, "fetch", { configurable: true, writable: true, value: mock(async () => Response.json(OK)) });
		startOutlookPlugin(host);
		const tapped = host.fetch;
		const xhrSend = host.XMLHttpRequest.prototype.send;
		startOutlookPlugin(host);
		expect(host.fetch).toBe(tapped);
		expect(host.XMLHttpRequest.prototype.send).toBe(xhrSend);
		await settle();
		expect(await names()).toHaveLength(mailNames.length);
	});

	it("registers the seven calendar tools alone and calls OWA through the page headers", async () => {
		const pageFetch = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(OK));
		const host = window as unknown as Parameters<typeof startOutlookCalendarPlugin>[0];
		Object.defineProperty(host, "fetch", { configurable: true, writable: true, value: pageFetch });
		startOutlookCalendarPlugin(host);
		await settle();
		expect((await names()).sort()).toEqual([...calendarNames].sort());

		await host.fetch("/owa/service.svc?action=GetItem&app=Mail", {
			headers: { authorization: "Bearer fixture-token", "x-anchormailbox": "PUID:fixture@example.com" },
		});
		const output = await installModelContextShim(doc).executeTool(
			{ name: "dg_outlook_calendar_delete", description: "" },
			'{"id":"AAMkEvent1="}',
		);
		expect(JSON.parse(output)).toEqual({ deleted: true, id: "AAMkEvent1=", cancelled: false });
		const [url] = pageFetch.mock.calls.at(-1) as [string, RequestInit];
		expect(url).toBe("https://outlook.live.com/owa/service.svc?action=DeleteItem&app=Mail");
	});

	it("registers all tools when both plugins start, tapping the page once", async () => {
		const host = window as unknown as Parameters<typeof startOutlookPlugin>[0];
		Object.defineProperty(host, "fetch", { configurable: true, writable: true, value: mock(async () => Response.json(OK)) });
		startOutlookPlugin(host);
		const tapped = host.fetch;
		startOutlookCalendarPlugin(host);
		expect(host.fetch).toBe(tapped);
		await settle();
		expect(await names()).toHaveLength(mailNames.length + calendarNames.length);
	});

	it("keeps the mail tools off when only the calendar plugin runs", async () => {
		const host = window as unknown as Parameters<typeof startOutlookPlugin>[0];
		Object.defineProperty(host, "fetch", { configurable: true, writable: true, value: mock(async () => Response.json(OK)) });
		startOutlookCalendarPlugin(host);
		await settle();
		expect((await names()).some((name) => !name.startsWith(CALENDAR))).toBe(false);
	});
});
