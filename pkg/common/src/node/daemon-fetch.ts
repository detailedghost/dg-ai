import { OWNER_TOKEN_HEADER } from "../cli-wire";
import { DgCliError } from "../errors";
import { loopbackHostHeader } from "./pidfile";

export type DaemonFetchInit = Omit<RequestInit, "headers" | "redirect"> & {
	headers?: Record<string, string>;
	owner?: string;
};

/** Calls the loopback daemon and refuses any redirect, so the owner token never reaches another address. */
export async function fetchDaemon(
	port: number,
	path: `/${string}`,
	{ owner, headers, ...init }: DaemonFetchInit = {},
): Promise<Response> {
	const response = await fetch(`http://127.0.0.1:${port}${path}`, {
		...init,
		headers: {
			...loopbackHostHeader(port),
			...headers,
			...(owner === undefined ? {} : { [OWNER_TOKEN_HEADER]: owner }),
		},
		redirect: "manual",
	});
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw new DgCliError(
			`the dg daemon on port ${port} answered ${path} with a redirect (${response.status}); dg did not follow it`,
		);
	}
	return response;
}
