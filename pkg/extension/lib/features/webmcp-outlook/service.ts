import { createConcurrencyLimit } from "@dg/common";
import type { OutlookSessionHeaders } from "./observer";

type PageFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type OwaItem = Record<string, unknown>;

export const OUTLOOK_STILL_LOADING = "Outlook is still loading; retry.";
export const OUTLOOK_CANCELED = "The Outlook tool call was canceled.";
export const OUTLOOK_ACCOUNT_CHANGED = "The Outlook account of this tab changed; retry.";
const HEADERS_WAIT_MS = 10_000;
const HEADERS_POLL_MS = 100;
const IN_FLIGHT = 4;
const REFUSED = new Set([401, 429, 440]);
const CODE = /^[A-Za-z]{1,80}$/;

const ACCOUNT_PATH = /^\/[a-z]+\/(\d+)(?:\/|$)/;

/** The service.svc path of the page's own account: /<app>/<n>/ (mail, calendar and the other routes) posts to /owa/<n>/, and a page with no index posts to /owa/. */
export function servicePathOf(location: Pick<Location, "pathname">): string {
	const index = ACCOUNT_PATH.exec(location.pathname)?.[1];
	return index === undefined ? "/owa/service.svc" : `/owa/${index}/service.svc`;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

export const owaSucceeded = (item: OwaItem | undefined) => item?.ResponseClass === "Success";

/** The response code of a failed response message, or "unknown error" when it is not a plain code word. */
export function owaErrorCode(item: OwaItem | undefined): string {
	const code = item?.ResponseCode;
	return typeof code === "string" && CODE.test(code) ? code : "unknown error";
}

/** OWA service.svc client that runs in the page realm with the session headers of the page's own account endpoint; at most 4 calls in flight. */
export function createOwaService({
	location,
	fetch,
	headers,
	now = Date.now,
	sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
	location: Pick<Location, "origin" | "pathname">;
	fetch: PageFetch;
	headers: (servicePath: string) => OutlookSessionHeaders | undefined;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}) {
	const limit = createConcurrencyLimit(IN_FLIGHT);

	const live = (signal?: AbortSignal) => {
		if (signal?.aborted) throw new Error(OUTLOOK_CANCELED);
	};

	async function session(path: string, signal?: AbortSignal): Promise<OutlookSessionHeaders> {
		const start = now();
		for (;;) {
			live(signal);
			const held = headers(path);
			if (held) return held;
			if (now() - start >= HEADERS_WAIT_MS) throw new Error(OUTLOOK_STILL_LOADING);
			await sleep(HEADERS_POLL_MS);
		}
	}

	// Pin a multi-step operation to one account, including while queued.
	function account(signal?: AbortSignal, multiStep = true) {
		const path = servicePathOf(location);
		const origin = location.origin;
		const initial = headers(path);
		const sessionOf = (held: OutlookSessionHeaders) => held.authorization ?? held["x-owa-canary"];
		let anchor = initial?.["x-anchormailbox"];
		let pinned = anchor !== undefined || (multiStep && initial !== undefined);
		let unanchoredSession = initial && !anchor ? sessionOf(initial) : undefined;

		function check(held = headers(path)) {
			live(signal);
			if (location.origin !== origin || servicePathOf(location) !== path ||
				(pinned && (!held || held["x-anchormailbox"] !== anchor ||
					(!anchor && sessionOf(held) !== unanchoredSession))))
				throw new Error(OUTLOOK_ACCOUNT_CHANGED);
		}

		function request(url: string, init: RequestInit, settings = false, write = false) {
			function checkResponse() {
				if (!multiStep) return;
				try {
					check();
				} catch (error) {
					if (write) throw new Error("Write outcome uncertain. Check the original mailbox before retrying.");
					throw error;
				}
			}
			return limit(async () => {
				const held = await session(path, signal);
				check(held);
				anchor = held["x-anchormailbox"];
				pinned = true;
				unanchoredSession = anchor ? undefined : sessionOf(held);
				if (settings && (!anchor || !held.authorization || /^\/[a-z]+\/[^/]*(?:@|%40)/i.test(location.pathname)))
					throw new Error("Outlook needs an authenticated mailbox for roaming signatures.");
				let response: Response;
				try {
					response = await fetch(origin + url, {
						credentials: "include", redirect: "error", signal, ...init,
						headers: { ...held, ...init.headers },
					});
				} catch {
					checkResponse();
					live(signal);
					throw new Error("Outlook did not answer.");
				}
				checkResponse();
				if (REFUSED.has(response.status)) throw new Error(`Outlook refused the request (${response.status})`);
				if (!response.ok) throw new Error(`Outlook returned an error (${response.status})`);
				const parsed: unknown = await response.json().catch(() => undefined);
				checkResponse();
				return parsed;
			});
		}

		async function call(action: string, body: OwaItem, timeZone?: string) {
			const attachment = action === "CreateAttachmentFromLocalFile";
			const url = attachment ? path + "/" + action : path + "?action=" + encodeURIComponent(action) + "&app=Mail";
			const parsed = await request(url, {
				method: "POST",
				headers: {
					...(attachment ? { "x-owa-action": action, "x-owa-correlationid": crypto.randomUUID() } : { action }),
					"content-type": "application/json; charset=utf-8",
					"x-req-source": "Mail",
				},
				body: JSON.stringify({
					__type: `${attachment ? "CreateAttachment" : action}JsonRequest:#Exchange`,
					Header: {
						__type: "JsonRequestHeaders:#Exchange",
						RequestServerVersion: "Exchange2016",
						...(timeZone === undefined
							? {}
							: {
									TimeZoneContext: {
										__type: "TimeZoneContext:#Exchange",
										TimeZoneDefinition: { __type: "TimeZoneDefinitionType:#Exchange", Id: timeZone },
									},
								}),
					},
					Body: body,
				}),
			}, false, action !== "GetItem");
			const items = record(record(record(parsed)?.Body)?.ResponseMessages)?.Items;
			if (!Array.isArray(items) || items.length === 0)
				throw new Error("Outlook sent a reply this tool does not understand.");
			const messages = items.map((item) => record(item) ?? {});
			if (!messages.some(owaSucceeded)) throw new Error(`Outlook could not run ${action} (${owaErrorCode(messages[0])}).`);
			return messages;
		}

		// Cloud settings are routed by bearer and anchor, without a numeric mail route.
		async function signatures(name?: string, patches?: OwaItem[]) {
			const base = "/ows/v1/OutlookCloudSettings/settings/";
			const target = name !== undefined || patches ? base + "account" : base;
			const query = patches ? "" : "?settingname=" + encodeURIComponent(name ?? "roaming_signature_list");
			const parsed = await request(target + query, {
				method: patches ? "PATCH" : "GET",
				headers: {
					"x-outlook-client": "owa", accept: "application/json",
					...(name !== undefined ? { "x-islargesetting": "true" } : {}),
					...(patches ? { "content-type": "application/json" } : {}),
				},
				...(patches ? { body: JSON.stringify(patches) } : { cache: "no-store" }),
			}, true, !!patches);
			if (patches) return [];
			if (!Array.isArray(parsed) || parsed.some((entry) => !record(entry)))
				throw new Error("Outlook returned unrecognized signature settings.");
			return parsed as OwaItem[];
		}

		// The signature scope is Outlook's logon identity, which can differ from the sending address.
		async function signatureScope() {
			const action = "GetOwaUserConfiguration";
			const parsed = await request(path + "?action=" + action + "&app=Mail", {
				method: "POST", body: "{}",
				headers: { action, "content-type": "application/json; charset=utf-8", "x-req-source": "Mail" },
			}, true);
			const scope = record(record(parsed)?.SessionSettings)?.LogonEmailAddress;
			if (typeof scope !== "string" || !scope.trim()) throw new Error("Outlook signature account unavailable.");
			return scope;
		}

		return { call, check, signatures, signatureScope };
	}

	return {
		account,
		call(action: string, body: OwaItem, signal?: AbortSignal, timeZone?: string) {
			return account(signal, false).call(action, body, timeZone);
		},
	};
}

export type OwaService = ReturnType<typeof createOwaService>;
export type OwaAccount = ReturnType<OwaService["account"]>;
