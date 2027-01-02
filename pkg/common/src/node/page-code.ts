import { CHAT_CODE_PATH, type SessionBootstrap } from "../index";
import { DgCliError } from "../errors";
import { resolveDgPaths } from "./dg-paths";
import { requireOwnerToken } from "./owner-token";
import { fetchDaemon } from "./daemon-fetch";

/** Trade the owner token for a one-time page code, so no URL carries the session token. */
export async function mintPageCode({
	port,
	sessionId,
}: Pick<SessionBootstrap, "port" | "sessionId">): Promise<string> {
	const resp = await fetchDaemon(port, CHAT_CODE_PATH, {
		method: "POST",
		owner: requireOwnerToken(resolveDgPaths()),
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sessionId }),
	});
	if (!resp.ok) {
		throw new DgCliError(
			`page code request failed: ${resp.status} ${await resp.text()}`,
		);
	}
	const { code } = (await resp.json()) as { code?: unknown };
	if (typeof code !== "string" || code.length === 0) {
		throw new DgCliError("dg daemon did not issue a page code");
	}
	return code;
}
