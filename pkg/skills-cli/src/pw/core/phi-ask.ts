import { DG_SITE_BUSY, dgSiteAnswer, isPwExtCliResult, type PwExtCliRequest, type PwExtDgSiteMode, validatePwExtRequest } from "@dg/common";
import { withTimeout } from "@dg/common/async";
import { CliClient, resolveCliSession } from "@dg/common/node";

export const ASK_TIMEOUT_MS = 70_000;
export const ALIVE_TIMEOUT_MS = 8_000;
const REPLY_GRACE_MS = 5_000;

export type AskInput = {
	mode: PwExtDgSiteMode;
	agentSession: string | undefined;
	browserSession: string;
	entry?: string;
	site?: string;
	instance?: number;
	id?: string;
};

export type Asked = { yes: true } | { yes: false; reason: string };

export type AskLink = {
	request(frame: PwExtCliRequest, accept: ReturnType<typeof isPwExtCliResult>, timeoutMs: number): Promise<{ ok: boolean; data?: { text?: string }; error?: string }>;
	close(): void;
};

export type AskDeps = {
	connect(agentSession: string | undefined): Promise<AskLink>;
};

export const defaultAskDeps: AskDeps = {
	async connect(agentSession) {
		const client = await CliClient.connect(await resolveCliSession(agentSession));
		return { request: (frame, accept, timeoutMs) => client.request(frame, accept, timeoutMs), close: () => client.close() };
	},
};

const REASON_MAX = 300;
export const NO_EXTENSION = "the extension did not answer; the person can connect the extension and try again";
const HELD = "The person was asked a short time ago";
const UNOPENED = "The extension could not open the question";
const KNOWN = ["The person did not allow", HELD, UNOPENED, "The person clicked Stop", "The person ended the access", DG_SITE_BUSY];
const reasonOf = (text: string | undefined): string => (text !== undefined && KNOWN.some((start) => text.startsWith(start)) ? text.slice(0, REASON_MAX) : NO_EXTENSION);
/** True when a refusal is not an answer of the person to this question, so a later one can get an answer. */
export const undecided = (reason: string): boolean => [HELD, UNOPENED, NO_EXTENSION, DG_SITE_BUSY].some((start) => reason.startsWith(start));
const timeoutOf = ({ mode }: AskInput): number => (mode === "alive" ? ALIVE_TIMEOUT_MS : ASK_TIMEOUT_MS);
const failure = (_error: unknown): string => NO_EXTENSION;

/** One question to the person; an error, a timeout or an answer for another question is a no. The limit also holds for the connection: nothing is sent after it, and the link closes. */
export async function askExtension(deps: AskDeps, input: AskInput, limitMs = timeoutOf(input) + REPLY_GRACE_MS): Promise<Asked> {
	const limit = new AbortController();
	return withTimeout(exchange(deps, input, limit.signal), limitMs, (): Asked => {
		limit.abort();
		return { yes: false, reason: NO_EXTENSION };
	});
}

async function exchange(deps: AskDeps, input: AskInput, limit: AbortSignal): Promise<Asked> {
	const requestId = crypto.randomUUID();
	let link: AskLink | undefined;
	const close = (): void => link?.close();
	try {
		const request = validatePwExtRequest({
			verb: "dg-site",
			mode: input.mode,
			session: input.browserSession,
			...(input.mode === "alive" ? {} : { url: input.entry, id: input.id, instance: input.instance }),
			...(input.mode === "login" ? { site: input.site } : {}),
		});
		const timeoutMs = timeoutOf(input);
		link = await deps.connect(input.agentSession);
		if (limit.aborted) return { yes: false, reason: NO_EXTENSION };
		limit.addEventListener("abort", close);
		const result = await link.request({ type: "cli-pw-ext-request", requestId, request, timeoutMs }, isPwExtCliResult(requestId), timeoutMs + REPLY_GRACE_MS);
		if (result.ok && result.data?.text === dgSiteAnswer({ mode: input.mode, id: input.id, url: input.entry, session: input.browserSession, site: input.site })) return { yes: true };
		return { yes: false, reason: result.ok ? "the person did not allow it" : reasonOf(result.error) };
	} catch (error) {
		return { yes: false, reason: failure(error) };
	} finally {
		limit.removeEventListener("abort", close);
		close();
	}
}
