import type { Request } from "playwright-core";
import { PHI_HIDDEN } from "@dg/common";
import { stringFlag, UsageError } from "../../core/args";
import { hideListed } from "../../core/phi";
import type { DaemonHandler } from "../../core/spec";

const isFetch = (request: Request): boolean =>
	["fetch", "xhr"].includes(request.resourceType());

function isSuccessful(request: Request): boolean {
	if (request.failure()) return false;
	const response = request.existingResponse();
	return response !== null && response.status() < 400;
}

/** Request headers a restricted session may list. */
export const RESTRICTED_HEADERS: readonly string[] = [
	"x-pm-uid",
	"x-pm-appversion",
	"x-pm-locale",
];

/** The only request headers whose value a session with a listed site shows; a login can be in any other header. */
export const SHOWN_HEADERS: readonly string[] = [
	"accept",
	"accept-encoding",
	"accept-language",
	"cache-control",
	"content-length",
	"content-type",
	"pragma",
	"sec-ch-ua",
	"sec-ch-ua-mobile",
	"sec-ch-ua-platform",
	"sec-fetch-dest",
	"sec-fetch-mode",
	"sec-fetch-site",
	"sec-fetch-user",
	"upgrade-insecure-requests",
	"user-agent",
];

export const HIDDEN_VALUE = "(hidden: a site is on the PHI list)";

export const LOGIN_PARTS_NOTICE =
	"Request bodies, and the values of request headers that can carry a login, are withheld while [pw] phi_sites is not empty.";

export function renderRequest(
	request: Request,
	withBody: boolean,
	withHeaders: boolean,
	allowHeaders?: readonly string[],
	shownValues?: readonly string[],
	phiSites: readonly string[] = [],
): string {
	const shown = (text: string): string => hideListed(text, phiSites);
	const valueOf = (name: string, value: string): string => {
		if (shownValues && !shownValues.includes(name)) return HIDDEN_VALUE;
		return phiSites.length > 0 && name === "cookie" ? `(${PHI_HIDDEN})` : shown(value);
	};
	const response = request.existingResponse();
	let text = `[${shown(request.method().toUpperCase())}] ${request.url()}`;
	if (response) text += ` => [${response.status()}] ${shown(response.statusText())}`;
	else if (request.failure())
		text += ` => [FAILED] ${shown(request.failure()?.errorText ?? "Unknown error")}`;
	if (withHeaders) {
		const headers = Object.entries(request.headers())
			.filter(([name]) => !allowHeaders || allowHeaders.includes(name))
			.map(([name, value]) => `    ${name}: ${valueOf(name.toLowerCase(), value)}`);
		if (headers.length > 0)
			text += `\n  Request headers:\n${headers.join("\n")}`;
	}
	if (withBody) {
		const body = request.postData();
		if (body) text += `\n  Request body: ${shown(body)}`;
	}
	return text;
}

function parseFilter(value: string | undefined): RegExp | undefined {
	if (value === undefined) return undefined;
	try {
		return new RegExp(value);
	} catch {
		throw new UsageError(
			`Invalid --filter '${value}': use a regular expression`,
		);
	}
}

const network: DaemonHandler = async (ctx, args) => {
	const listed = ctx.listedSites.length > 0;
	if (listed && args.flags["request-body"] === true) return { error: `--request-body is refused. ${LOGIN_PARTS_NOTICE}` };
	const filter = parseFilter(stringFlag(args, "filter"));
	const page = ctx.page();
	const lines = ctx.events
		.requests(page)
		.filter(
			(request) =>
				args.flags["static"] === true ||
				isFetch(request) ||
				!isSuccessful(request),
		)
		.filter((request) => !filter || filter.test(request.url()))
		.map((request) =>
			renderRequest(
				request,
				!ctx.restricted && args.flags["request-body"] === true,
				args.flags["request-headers"] === true,
				ctx.restricted ? RESTRICTED_HEADERS : undefined,
				listed && !ctx.restricted ? SHOWN_HEADERS : undefined,
				ctx.phiSites,
			),
		);
	if (args.flags["clear"] === true) ctx.events.clearRequests(page);
	return {
		result: lines.length === 0 ? "No network requests" : lines.join("\n"),
		code: "await page.requests();",
	};
};

export default network;
