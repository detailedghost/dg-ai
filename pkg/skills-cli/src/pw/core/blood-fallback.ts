import { commandName, normalize } from "./args";
import { BrowserMissingError, type LaunchPick, type LaunchSpec, launchTarget } from "./browser";
import { notOpenMessage } from "./client";
import type { DaemonRequest, DaemonResult } from "./socket";
import type { CommandSpec, ParsedArgs } from "./spec";
import { mayHoldRef } from "./targets";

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
const ENGINE_ERROR = /^(?:[\w.]+: )?(?:Protocol error \([\w.]+\): )?(?:\w*Error: )?(?:(?<timeout>Timeout \d+ms exceeded)|(?<memory>Page memory limit exceeded)|(?<crash>(?:Target|Page) crashed))/;
const NET_ERROR = /^(?:page\.)?goto: (net::ERR_[A-Z0-9_]+)/;

export const STATE_LOAD_REASON = "state-load does not run in Blood Browser";

const firstLine = (text: string | undefined): string | undefined => text?.split("\n", 1)[0];

/** The kind of an engine error. The match starts at the start of the text, because an error can quote what the caller typed. */
const engineError = (text: string | undefined) => ENGINE_ERROR.exec(text ?? "")?.groups;

/** Why a verb failed in a way that a switch to Chromium can fix, read from the first line of the two errors and the status only. */
export function failureOf(
	verb: string,
	rawError: string | undefined,
	rawSnapshotError: string | undefined,
	status: number | undefined,
	namesElement = false,
): string | undefined {
	if (verb === "state-load") return STATE_LOAD_REASON;
	const error = firstLine(rawError);
	const snapshotError = firstLine(rawSnapshotError);
	const errors = [error, snapshotError];
	if (errors.some((text) => text?.includes("has been closed"))) return undefined;
	if (verb === "goto" && error !== undefined) {
		const code = NET_ERROR.exec(error)?.[1];
		if (code) return `the page did not load: ${code}`;
		if (engineError(error)?.["timeout"]) return "the page did not load: timeout";
	}
	const kinds = errors.map(engineError);
	if (kinds.some((kind) => kind?.["memory"])) return "the page script failed";
	if (!namesElement && (kinds[1]?.["timeout"] || (READ_VERBS.includes(verb) && kinds[0]?.["timeout"]))) return "the page script failed";
	if (kinds.some((kind) => kind?.["crash"])) return "the page crashed";
	if (verb === "goto" && error === undefined && status === 403) return "the site answered 403";
	return undefined;
}

export const dirtyLine = (reason: string, dirtyVerb: string, verb: string): string =>
	`dg stayed in Blood Browser (${reason}): pw ${dirtyVerb} already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw ${verb} again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.`;

export const limitedLine = (reason: string, verb: string): string =>
	`dg stayed in Blood Browser (${reason}): a page answered 429 in this session, so dg does not switch it to Chromium. dg did not run pw ${verb} again. Next: give the site time, then start fresh with pw open.`;

export const LIST_CHANGED_LINE =
	"The list in [pw] phi_sites changed or could not be read while dg moved this session from Blood Browser to Chromium, so dg ended the session. Next: open a new session with pw open.";

export type Fallback = { reason: string; address?: string };

export type VerbResult = DaemonResult & { fallback?: Fallback; savedFrom?: number; staleRef?: true; snapshotFailed?: true; dialog?: true; otherTab?: true; ended?: true };

export type RunRequest = Extract<DaemonRequest, { params: unknown }>;

export type SwitchSteps = {
	pickLaunch(): LaunchPick;
	/** Closes Blood Browser and opens Chromium in its place. False when the session ends instead. */
	swap(pick: LaunchPick): Promise<boolean>;
	run(request: RunRequest, secondRun: boolean): Promise<VerbResult>;
};

export const chromiumSpec = ({ fallback: _fallback, executablePath: _executablePath, ...spec }: LaunchSpec, pick: LaunchPick): LaunchSpec => ({
	...spec,
	...launchTarget(pick),
});

export const startNotice = (detail: string): string =>
	`- Browser: chromium. Blood Browser did not start (${detail}), so dg opened this session in Chromium.`;

const switchNotice = (reason: string, verb: string, address: string | undefined): string =>
	`- Browser: chromium. dg left Blood Browser (${reason}) and ran pw ${verb} one time in Chromium${address === undefined ? "" : ", after it loaded the last address again"}. Element refs from before are stale.`;

const noChromiumLine = (reason: string): string =>
	`dg stayed in Blood Browser (${reason}): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.`;

const chromiumStartLine = (reason: string): string => `dg left Blood Browser (${reason}), but Chromium did not start. No session is open.`;

const ELEMENT_POSITIONAL = /^(?:target|element|startElement|endElement)$/;

const elementsOf = (spec: CommandSpec, args: ParsedArgs): string[] =>
	args.positionals.filter((_value, index) => ELEMENT_POSITIONAL.test(spec.positionals[index]?.name ?? ""));

export const namesElement = (spec: CommandSpec, args: ParsedArgs): boolean => elementsOf(spec, args).length > 0;

/** The element ref that a verb names, which means nothing in another browser. Code can hold one anywhere, so it always counts. */
export function staleRef(spec: CommandSpec, args: ParsedArgs): string | undefined {
	if (spec.runsCode) return "with this code";
	return elementsOf(spec, args).find(mayHoldRef);
}

export const staleRefLine = (reason: string, verb: string, ref: string): string =>
	`dg left Blood Browser (${reason}) and did not run pw ${verb} ${ref}: a ref from Blood Browser can name another element in Chromium. Next: take a new ref from the snapshot of this page and run pw ${verb} again.`;

const dialogLine = (reason: string, verb: string, address: string | undefined): string =>
	`dg left Blood Browser (${reason}) and ${address === undefined ? "opened" : "loaded the last address again in"} Chromium, but a dialog is open there, so dg did not run pw ${verb}. Next: run pw dialog-accept or pw dialog-dismiss, then run pw ${verb} again.`;

const otherTabLine = (reason: string, verb: string): string =>
	`dg left Blood Browser (${reason}) and loaded the last address again in Chromium, but that page opened another tab or closed, so dg did not run pw ${verb}. Next: run pw tab-list and pw tab-select, then run pw ${verb} again.`;

/** It holds no part of the error, because the address can hold a secret and the error can quote it. */
const loadFailedLine = (verb: string): string =>
	`The last address did not load in Chromium, so dg did not run pw ${verb}. Next: run pw goto with the address again.`;

/** Moves the session to Chromium and runs the failed request there one time. The caller holds the verb queue. */
export async function switchToChromium(name: string, request: RunRequest, reply: DaemonResult, { reason, address }: Fallback, steps: SwitchSteps): Promise<DaemonResult> {
	let pick: LaunchPick;
	try {
		pick = steps.pickLaunch();
	} catch (error) {
		if (!(error instanceof BrowserMissingError)) throw error;
		return { text: reply.text, exitCode: reply.exitCode, notice: noChromiumLine(reason) };
	}
	try {
		if (!(await steps.swap(pick))) return { text: notOpenMessage(name), exitCode: 1 };
	} catch (error) {
		return { text: `${chromiumStartLine(reason)}\n${error instanceof Error ? error.message : String(error)}`, exitCode: 1 };
	}
	const verb = commandName(normalize(request.params.argv)) ?? "";
	const again = verb === "goto" ? undefined : address;
	let loaded: VerbResult | undefined;
	if (again !== undefined) {
		loaded = await steps.run({ ...request, params: { ...request.params, argv: ["goto", again] } }, false);
		if (loaded.exitCode !== 0 && !loaded.snapshotFailed) return { text: loaded.ended ? loaded.text : loadFailedLine(verb), exitCode: loaded.exitCode, notice: switchNotice(reason, "goto", undefined) };
	}
	const result = await steps.run(request, true);
	const refused = result.dialog ? dialogLine(reason, verb, again) : result.otherTab ? otherTabLine(reason, verb) : result.staleRef ? result.text : undefined;
	if (refused !== undefined) return { text: [loaded?.text, refused].filter(Boolean).join("\n"), exitCode: 1 };
	return { text: result.text, exitCode: result.exitCode, notice: switchNotice(reason, verb, again) };
}
