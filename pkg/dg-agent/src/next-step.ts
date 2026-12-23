import { agentDisplayName, type SessionBootstrap } from "@dg/common";

const SESSION_ID_PREFIX = 8;

export function startNotice(
	session: Pick<SessionBootstrap, "agentIdentity" | "friendlyName" | "sessionId">,
	extensionLinked: boolean,
): string {
	const { sessionId } = session;
	return extensionLinked
		? `Paired ${agentDisplayName(session)} (${sessionId.slice(0, SESSION_ID_PREFIX)}) with the browser extension.`
		: "No browser extension is connected. Install it with: dg install. If it is installed and slow to answer, try your command again; the session stays registered.";
}
