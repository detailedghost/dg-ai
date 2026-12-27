export const CLEAN_VERBS = [
	"goto",
	"snapshot",
	"screenshot",
	"pdf",
	"console",
	"network",
	"tab-list",
	"cookie-list",
	"cookie-get",
	"localstorage-list",
	"localstorage-get",
	"sessionstorage-list",
	"sessionstorage-get",
] as const;

const READ_VERBS = ["snapshot", "screenshot", "pdf"];
const TIMEOUT = /Timeout \d+ms exceeded/;
const NET_ERROR = /net::ERR_[A-Z0-9_]+/;

export const STATE_LOAD_REASON = "state-load does not run in Blood Browser";

/** Why a verb failed in a way that a switch to Chromium can fix, read from the two errors and the status only. */
export function failureOf(
	verb: string,
	error: string | undefined,
	snapshotError: string | undefined,
	status: number | undefined,
): string | undefined {
	if (verb === "state-load") return STATE_LOAD_REASON;
	if (error?.includes("has been closed")) return undefined;
	const errors = [error, snapshotError];
	if (verb === "goto" && error !== undefined) {
		const code = NET_ERROR.exec(error)?.[0];
		if (code) return `the page did not load: ${code}`;
		if (TIMEOUT.test(error)) return "the page did not load: timeout";
	}
	if (errors.some((text) => text?.includes("Page memory limit exceeded"))) return "the page script failed";
	if (snapshotError !== undefined && TIMEOUT.test(snapshotError)) return "the page script failed";
	if (error !== undefined && READ_VERBS.includes(verb) && TIMEOUT.test(error)) return "the page script failed";
	if (error?.includes("Target crashed") || error?.includes("Page crashed")) return "the page crashed";
	if (verb === "goto" && error === undefined && status === 403) return "the site answered 403";
	return undefined;
}

export const dirtyLine = (reason: string, dirtyVerb: string, verb: string): string =>
	`dg stayed in Blood Browser (${reason}): pw ${dirtyVerb} already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw ${verb} again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.`;
