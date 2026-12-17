import { isDgToolName } from "@dg/common";
import { installModelContextShim, registerDgTool, type WebMcpTool } from "../webmcp-shim";
import { installOutlookHeaderObserver } from "./observer";
import { createOutlookCalendarTools } from "./calendar-tools";
import { createOwaService, type OwaService } from "./service";
import { createOutlookTools } from "./tools";

const MAIL_KEY = Symbol.for("dg.webmcp.outlook");
const CALENDAR_KEY = Symbol.for("dg.webmcp.outlook-calendar");

/** Registers the tools only when the page lists no tool of its own; returns how many it registered. */
export async function registerOutlookTools(doc: Document, tools: WebMcpTool[]): Promise<number> {
	const existing = await installModelContextShim(doc).getTools();
	if (existing.some((tool) => !isDgToolName(tool.name))) return 0;
	const taken = new Set(existing.map((tool) => tool.name));
	const fresh = tools.filter((tool) => !taken.has(tool.name));
	for (const tool of fresh) registerDgTool(tool, doc);
	return fresh.length;
}

const SESSION_KEY = Symbol.for("dg.webmcp.outlook.session");

/** One header observer and OWA service per page, shared by the mail and calendar plugins so the page is tapped once. */
function sharedService(host: Window & typeof globalThis): OwaService {
	const slot = globalThis as unknown as Record<symbol, OwaService | undefined>;
	const held = slot[SESSION_KEY];
	if (held) return held;
	const pageFetch = host.fetch.bind(host);
	const observer = installOutlookHeaderObserver(host);
	const service = createOwaService({ location: host.location, fetch: pageFetch, headers: observer.getHeaders });
	Object.defineProperty(slot, SESSION_KEY, { value: service, configurable: true });
	return service;
}

function startPlugin(host: Window & typeof globalThis, key: symbol, build: (service: OwaService) => WebMcpTool[]): void {
	const slot = globalThis as unknown as Record<symbol, unknown>;
	if (slot[key]) return;
	Object.defineProperty(slot, key, { value: true, configurable: true });
	const service = sharedService(host);
	const register = () => void registerOutlookTools(host.document, build(service)).catch(() => undefined);
	if (host.document.readyState === "complete") register();
	else host.addEventListener("load", register, { once: true });
}

/** Installs the header observer at once and registers the Outlook mail tools after the page loads. */
export function startOutlookPlugin(host: Window & typeof globalThis): void {
	startPlugin(host, MAIL_KEY, (service) => createOutlookTools(service, host.document));
}

/** Registers the Outlook calendar tools after the page loads, on the same observer as the mail plugin. */
export function startOutlookCalendarPlugin(host: Window & typeof globalThis): void {
	startPlugin(host, CALENDAR_KEY, createOutlookCalendarTools);
}
