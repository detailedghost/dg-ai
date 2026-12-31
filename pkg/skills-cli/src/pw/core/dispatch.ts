import { stripVTControlCharacters } from "node:util";
import type { Page, Response } from "playwright-core";
import { UsageError } from "./args";
import { BLOOD_RUNNING_ERROR, BLOOD_STATE_LOAD_ERROR } from "./blood";
import { CLEAN_VERBS, dirtyLine, failureOf, type Fallback, limitedLine, namesElement, type VerbResult } from "./blood-fallback";
import { trackWrites } from "./files";
import { installHint } from "./install-hint";
import { assertUnlisted, BROWSER_PAGE_LABEL, currentPage, hideListed, isNewTab, learnOpener, listedNow, lookupRefusal, pageHeader, pageOrigin, PageTurnedListedError, PHI_BROWSER_FAILED, PHI_MOVED_LOOKUP, refusedAddress, watchTabs } from "./phi";
import { phiHostsMissing } from "@dg/common";
import { BLOCKED_ERROR, CLEAR_ERROR, CONFIG_ERROR, LIST_GREW_ERROR, NEW_TAB_ERROR, RECORDING_NEW_TAB_ERROR, RUN_CODE_ERROR, STALE_ERROR, TRACE_REFUSED_ERROR, undeletedNote, UNGUARDED_ERROR } from "./phi-guard";
import { ENDED_ERROR } from "./phi-allow";
import { normalizeUrl } from "./url";
import {
	DEFAULT_DEPTH,
	type Parts,
	render,
	snapshotLine,
	writeSnapshot,
} from "./response";
import type {
	CommandSpec,
	Ctx,
	DaemonHandler,
	HandlerResult,
	ParsedArgs,
} from "./spec";
import { resolveTarget } from "./targets";

export type DispatchState = { lastHeader?: string; dirty?: string; address?: string; page?: Page };

export type BloodFacts = { fallback: boolean };

/** What a verb needs to know about the list. Each member but `blood` is required, so a caller that forgets one fails to compile instead of running with no block. */
export type VerbGate = {
	phiSites: readonly string[];
	listedSites: readonly string[];
	unguarded: boolean;
	blood?: BloodFacts;
	launchSites: readonly string[];
	configError: string | undefined;
	clearError: string | undefined;
	blockError: string | undefined;
	recheck(): readonly string[];
	changed(): boolean;
	undeleted(): readonly string[];
};

export type DispatchOptions = VerbGate & {
	raw: boolean;
	codegen: boolean;
	state: DispatchState;
	sessionDepth?: number;
	envDepth?: number;
	/** Runs after the verb and before the reply; true drops the reply because an allowance ended while the verb ran. */
	afterVerb?: () => Promise<boolean>;
	/** False once an allowance ended since the verb started; a file write that comes later is then refused. */
	stillAllowed?: () => boolean;
	/** The end of an open check of the access, or undefined when none is open. The verb starts after it. */
	settled?: () => Promise<void> | undefined;
	/** The verb failed in Blood Browser before, so it must not start while a dialog is open. */
	secondRun?: boolean;
};

export type Dispatched = VerbResult;

type Verdict = { line?: string; fallback?: Fallback };

const isClean = (verb: string): boolean => (CLEAN_VERBS as readonly string[]).includes(verb);

function bloodVerdict(
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
	outcome: HandlerResult,
	snapshotError: string | undefined,
	readsAnotherTab: boolean,
	started: Page | undefined,
): Verdict {
	if (!options.blood?.fallback) return {};
	const { state } = options;
	const verb = spec.name;
	const page = currentPage(ctx);
	const status = page && ctx.events.document(page) === outcome.answered ? outcome.answered?.status() : undefined;
	const handlerError = outcome.error;
	const reason = failureOf(verb, handlerError, snapshotError, status, namesElement(spec, args));
	if (verb === "goto" && handlerError === undefined) state.address = normalizeUrl(args.positionals[0] ?? "");
	if (reason === undefined) return {};
	const failed = handlerError !== undefined || snapshotError !== undefined || verb === "state-load";
	if (ctx.events.rateLimited()) return failed ? { line: limitedLine(reason, verb) } : {};
	if (state.dirty !== undefined) return failed ? { line: dirtyLine(reason, state.dirty, verb) } : {};
	if (readsAnotherTab || ctx.events.refusedOpenedTab(started)) return {};
	return { fallback: { reason, ...(verb !== "goto" && state.address !== undefined ? { address: state.address } : {}) } };
}

function settle(parts: Parts, options: DispatchOptions, { line, fallback }: Verdict): Dispatched {
	const error = parts.error && line ? `${parts.error}\n${line}` : parts.error;
	return { text: render({ ...parts, error }, options), exitCode: error ? 1 : 0, ...(fallback ? { fallback } : {}) };
}

const ERROR_LINES = 12;
const ERROR_LINE_MAX = 300;

export function describeError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const hint = installHint(message);
	if (hint) return hint;
	return stripVTControlCharacters(message)
		.split("\n")
		.slice(0, ERROR_LINES)
		.map((line) =>
			line.length > ERROR_LINE_MAX
				? `${line.slice(0, ERROR_LINE_MAX)}...`
				: line,
		)
		.join("\n")
		.trim();
}

function attempt<T>(work: () => T): T | undefined {
	try {
		return work();
	} catch {
		return undefined;
	}
}

async function attachSnapshot(
	ctx: Ctx,
	page: Page,
	outcome: HandlerResult,
	parts: Parts,
	options: DispatchOptions,
): Promise<void> {
	if (!outcome.snapshot) return;
	const request = outcome.snapshot === true ? {} : outcome.snapshot;
	const scope = request.target
		? await resolveTarget(page, request.target)
		: undefined;
	parts.snapshot = await writeSnapshot(page, ctx.outputDir, {
		depth:
			request.depth ??
			options.sessionDepth ??
			options.envDepth ??
			DEFAULT_DEPTH,
		filename: request.filename,
		scope,
		beforeWrite: () => assertUnlisted(ctx, page),
	});
	if (options.raw && outcome.snapshot !== true)
		parts.result = snapshotLine(parts.snapshot);
}

const MODAL_OPENED = Symbol("modal-opened");

/** True when the chain of redirects to this answer began at the address that the verb gave. */
function answersVerb(answer: Response, args: ParsedArgs): boolean {
	const plain = (url: string): string => new URL(url).href.split("#", 1)[0] ?? "";
	return (
		attempt(() => {
			let request = answer.request();
			for (let from = request.redirectedFrom(); from; from = request.redirectedFrom()) request = from;
			return plain(request.url()) === plain(normalizeUrl(args.positionals[0] ?? ""));
		}) ?? false
	);
}

async function runHandler(
	handler: DaemonHandler,
	ctx: Ctx,
	args: ParsedArgs,
): Promise<HandlerResult> {
	const asked = currentPage(ctx);
	const before = asked && ctx.events.document(asked);
	const work = handler(ctx, args);
	const page = currentPage(ctx);
	if (!page) return work;
	const watch = ctx.events.watchDialog(page);
	try {
		const winner = await Promise.race([
			work,
			watch.opened.then(() => MODAL_OPENED),
		]);
		if (typeof winner !== "symbol") return winner;
		work.catch(() => undefined);
		const answer = ctx.events.document(page);
		return answer && answer !== before && answersVerb(answer, args) ? { answered: answer } : {};
	} finally {
		watch.dispose();
	}
}

export function newTabOpen(ctx: Pick<Ctx, "context">): boolean {
	try {
		return ctx.context.pages().some((page) => isNewTab(page.url()));
	} catch {
		return false;
	}
}

async function dismissDialog(ctx: Ctx, page: Page): Promise<boolean> {
	const dialog = ctx.events.takeDialog(page);
	await dialog?.dismiss().catch(() => undefined);
	return dialog !== undefined;
}

/** Runs the handler and dismisses each dialog that it opens. */
async function runDismissing(handler: DaemonHandler, ctx: Ctx, args: ParsedArgs): Promise<HandlerResult> {
	const page = ctx.page();
	const work = handler(ctx, args);
	for (;;) {
		const watch = ctx.events.watchDialog(page);
		try {
			const winner = await Promise.race([work, watch.opened.then(() => MODAL_OPENED)]);
			if (typeof winner !== "symbol") return winner;
		} finally {
			watch.dispose();
		}
		if (!(await dismissDialog(ctx, page))) return work;
	}
}

const ACROSS_TABS = new Set(["cookie-list"]);

function listedOrigin(ctx: Ctx, spec: CommandSpec, options: DispatchOptions): string | undefined {
	const now = listedNow(ctx);
	if (now !== undefined || !ACROSS_TABS.has(spec.name)) return now;
	for (const page of ctx.context.pages()) {
		const origin = pageOrigin(page, options.phiSites);
		if (origin) return origin;
	}
	return undefined;
}

const WITHHELD_MODAL = '- [A dialog or file chooser is open; its text is withheld on a site listed in [pw] phi_sites]: handle it with "dialog-accept", "dialog-dismiss" or "upload"';
const WITHHELD_NOTICE = "- [Download details are withheld on a site listed in [pw] phi_sites]";

function refusal(origin: string, spec: CommandSpec, options: DispatchOptions): Dispatched {
	return {
		text: render(
			{
				error: origin === BROWSER_PAGE_LABEL ? NEW_TAB_ERROR : `${origin} is listed in [pw] phi_sites in config.toml; pw ${spec.name} is refused there. Next: open a page that is not on the list, or use pw --ext.`,
			},
			options,
		),
		exitCode: 1,
	};
}

function undeletedNotices(gate: VerbGate): string[] {
	const note = undeletedNote(gate.undeleted()).trim();
	return note ? [`- [${note}]`] : [];
}

/** The refusal that holds for each verb and for the ping, or undefined. */
function gateReason({ configError, clearError, blockError, phiSites, listedSites, unguarded, blood, launchSites }: VerbGate): string | undefined {
	if (configError !== undefined) return CONFIG_ERROR(configError);
	if (clearError !== undefined) return CLEAR_ERROR(clearError);
	if (listedSites.length === 0) return undefined;
	if (unguarded) return blood ? BLOOD_RUNNING_ERROR : UNGUARDED_ERROR;
	return phiHostsMissing(launchSites, phiSites) ? STALE_ERROR : blockError;
}

type Announcer = Pick<Ctx["events"], "drainAnnouncements">;

const withNotices = (reply: Dispatched, notices: readonly string[]): Dispatched => ({
	...reply,
	text: notices.length === 0 ? reply.text : [reply.text, "### Notice", ...notices].filter(Boolean).join("\n"),
});

/** The reply to a ping whose access ended. */
export const ENDED_REPLY: Dispatched = { text: render({ error: ENDED_ERROR }, { raw: false, codegen: false }), exitCode: 1 };

/** Runs the page read of the ping behind the same gate as a verb. */
export async function pingReply(gate: VerbGate, read: (sites: readonly string[]) => Promise<string>, events: Announcer): Promise<Dispatched> {
	const refused = gateReason(gate);
	const text = refused === undefined ? await read(gate.phiSites) : "";
	const error = refused ?? staleReason(gate);
	const reply = error === undefined ? { text, exitCode: 0 } : { text: render({ error }, { raw: false, codegen: false }), exitCode: 1 };
	return withNotices(reply, [...events.drainAnnouncements(), ...undeletedNotices(gate)]);
}

function earlyRefusal(spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions): string | undefined {
	const refused = gateReason(options);
	if (refused !== undefined) return refused;
	const sites = options.phiSites;
	if (options.listedSites.length === 0) return undefined;
	if (spec.runsCode) return RUN_CODE_ERROR;
	if (spec.recordsPages && newTabOpen(ctx)) return RECORDING_NEW_TAB_ERROR;
	if (spec.startsTrace) return TRACE_REFUSED_ERROR;
	const address = spec.opensAddress ? args.positionals[0] : undefined;
	const blocked = address === undefined ? undefined : refusedAddress(address, sites, options.listedSites) ?? refusedAddress(normalizeUrl(address), sites, options.listedSites);
	return blocked === undefined ? undefined : BLOCKED_ERROR(blocked);
}

function staleReason(options: VerbGate): string | undefined {
	try {
		const live = options.recheck();
		if (options.unguarded && live.length > 0) return options.blood ? BLOOD_RUNNING_ERROR : UNGUARDED_ERROR;
		if (phiHostsMissing(options.launchSites, live)) return STALE_ERROR;
		return options.changed() ? LIST_GREW_ERROR : undefined;
	} catch (error) {
		return CONFIG_ERROR(error instanceof Error ? error.message : String(error));
	}
}

export const DELETED_NOTE = "The files that it wrote are deleted, and a file that it replaced has its old content back.";
export const UNDELETED_NOTE = (files: readonly string[]): string => `dg could not undo ${files.join(", ")}; the file can hold a listed page, so delete it.`;
/** Names each file that a verb saved, or nothing. */
export const savedNote = (saved: readonly string[]): string =>
	saved.length > 0 ? `This verb saved ${saved.join(", ")}. A saved file can hold a listed page, so delete it.` : "";

const CODE_NOTE = "When this code wrote a file, that file can hold a listed page, so delete it.";

/** Runs a verb and adds what waits for the person to know, also to a refusal. A raw reply cannot show an announcement, so it waits, and names an undeleted file only in an error. A verb that hides its outcome names the files from before it. */
export async function dispatch(handler: DaemonHandler, spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions): Promise<Dispatched> {
	const before = undeletedNotices(options);
	const reply = await dispatchUnchanged(handler, spec, args, ctx, options);
	const undeleted = spec.hidesOutcome ? before : undeletedNotices(options);
	return withNotices(reply, [...(options.raw ? [] : ctx.events.drainAnnouncements()), ...(options.raw && reply.exitCode === 0 ? [] : undeleted)]);
}

/** When the list changed or an allowance ended while the verb ran, the reply is dropped and its files are undone, because the verb may have read a listed host. */
async function dispatchUnchanged(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	const journal = trackWrites(options.stillAllowed);
	const mark = ctx.events.downloadMark();
	let result: Dispatched;
	try {
		result = await journal.run(() => dispatchVerb(handler, spec, args, ctx, options));
	} catch (error) {
		journal.keep();
		throw error;
	}
	const ended = options.afterVerb ? await options.afterVerb() : false;
	const dropped = ended ? ENDED_ERROR : staleReason(options);
	if (dropped === undefined) {
		journal.keep();
		return result;
	}
	const { undone, left } = journal.undo();
	left.push(...ctx.events.dropDownloads(mark));
	const note = left.length > 0 ? ` ${UNDELETED_NOTE(left)}` : undone > 0 ? ` ${DELETED_NOTE}` : "";
	const codeNote = spec.runsCode ? ` ${CODE_NOTE}` : "";
	return { text: render({ error: `${dropped}${note}${codeNote}` }, options), exitCode: 1 };
}

async function dispatchVerb(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	ctx.phiSites = options.phiSites;
	ctx.listedSites = options.listedSites;
	const early = earlyRefusal(spec, args, ctx, options);
	if (early) return { text: render({ error: early }, options), exitCode: 1 };
	if (options.blood && spec.name === "state-load")
		return settle({ error: BLOOD_STATE_LOAD_ERROR }, options, bloodVerdict(spec, args, ctx, options, {}, undefined, false, options.state.page));
	if (options.listedSites.length > 0) {
		await Promise.all(ctx.context.pages().map(learnOpener));
		const moved = staleReason(options);
		if (moved) return { text: render({ error: moved }, options), exitCode: 1 };
	}
	for (let open = options.settled?.(); open; open = options.settled?.()) {
		await open;
		const refused = options.stillAllowed?.() === false ? ENDED_ERROR : staleReason(options);
		if (refused) return { text: render({ error: refused }, options), exitCode: 1 };
		await Promise.all(ctx.context.pages().map(learnOpener));
	}
	const watch = watchTabs(ctx, options.phiSites, options.listedSites, ACROSS_TABS.has(spec.name));
	const own: Ctx = { ...ctx, page: watch.page, listedSince: watch.origin, listMoved: () => options.stillAllowed?.() === false || staleReason(options) !== undefined };
	Object.defineProperties(own, { phiSites: { get: () => ctx.phiSites }, listedSites: { get: () => ctx.listedSites } });
	let running = false;
	let replied = false;
	const tracked: DaemonHandler = async (...input) => {
		if (options.stillAllowed?.() === false) return { error: ENDED_ERROR };
		running = true;
		try {
			return await handler(...input);
		} finally {
			running = false;
			if (replied) watch.stop();
		}
	};
	try {
		return await dispatchWatched(tracked, spec, args, own, options);
	} finally {
		replied = true;
		if (!running) watch.stop();
	}
}

/** Runs a command whose effects on a listed page would tell the state of the page. The reply holds only the text of the handler and what was there before the command, so it is the same with and without an effect. */
async function dispatchHidden(handler: DaemonHandler, spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions, page: Page): Promise<Dispatched> {
	const { events } = ctx;
	if (events.hasDialog(page))
		return { text: render({ error: `A dialog is open, so pw ${spec.name} did not run. Use "dialog-accept" or "dialog-dismiss" first.`, modal: [WITHHELD_MODAL] }, options), exitCode: 1 };
	const parts: Parts = {};
	const askedBefore = new Set(ctx.context.pages().filter((tab) => events.hasDialog(tab)));
	const showEvents = events.hideEvents(page);
	try {
		const { code, result } = await runDismissing(handler, ctx, args);
		Object.assign(parts, { code, result });
		await page.waitForLoadState("domcontentloaded", { timeout: 3_000 }).catch(() => undefined);
	} catch (error) {
		if (error instanceof UsageError) throw error;
		parts.error = PHI_BROWSER_FAILED;
	} finally {
		for (const tab of new Set([page, currentPage(ctx) ?? page])) if (tab === page || (listedNow(ctx, tab) && !askedBefore.has(tab))) await dismissDialog(ctx, tab);
		showEvents();
	}
	events.drain(page);
	parts.notices = events.drainNotices(page).length ? [WITHHELD_NOTICE] : [];
	if (events.hasChooser(page)) parts.modal = [WITHHELD_MODAL];
	return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
}

async function dispatchWatched(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	const refusedSite = spec.readsPage ? listedOrigin(ctx, spec, options) : undefined;
	if (refusedSite) return refusal(refusedSite, spec, options);
	const listedBefore = listedNow(ctx);
	const refusedLookup = listedBefore ? lookupRefusal(spec, args) : undefined;
	if (refusedLookup) return { text: render({ error: refusedLookup }, options), exitCode: 1 };
	const started = currentPage(ctx);
	if (listedBefore && spec.hidesOutcome && started) return dispatchHidden(handler, spec, args, ctx, options, started);
	if (options.blood?.fallback && !isClean(spec.name)) options.state.dirty ??= spec.name;
	if (options.secondRun && options.state.page && started !== options.state.page) return { text: "", exitCode: 1, otherTab: true };
	if (options.secondRun && started && ctx.events.hasDialog(started)) return { text: "", exitCode: 1, dialog: true };
	let outcome: HandlerResult;
	try {
		outcome = await runHandler(handler, ctx, args);
	} catch (error) {
		if (error instanceof UsageError) throw error;
		outcome = { error: describeError(error) };
	}
	if (spec.name === "goto" && (outcome.error === undefined || ctx.events.refusedOpenedTab(started))) options.state.page = started ?? currentPage(ctx);
	const readsAnotherTab = spec.name !== "goto" && options.state.page !== undefined && (started !== options.state.page || currentPage(ctx) !== options.state.page);

	const listedThen = listedNow(ctx);
	const listed = listedBefore ?? listedThen;
	if (listed && spec.readsPage) return refusal(listed, spec, options);
	const lookedUp = !listedBefore && lookupRefusal(spec, args) !== undefined;
	const movedLookup = (): Dispatched => ({ text: render({ error: PHI_MOVED_LOOKUP }, options), exitCode: 1 });
	const parts: Parts = { code: outcome.code };
	const shownError = (text: string): string => (hideListed(text, options.phiSites) === text ? text : PHI_BROWSER_FAILED);
	if (outcome.error) parts.error = listed ? PHI_BROWSER_FAILED : shownError(outcome.error);
	else if (outcome.result !== undefined) {
		parts.result =
			typeof outcome.result === "string"
				? outcome.result
				: JSON.stringify(outcome.result, null, 2);
	}

	let snapshotError: string | undefined;
	const page = currentPage(ctx);
	if (page) {
		const modalOf = (listed: string | undefined) => {
			const lines = ctx.events.modal(page);
			return listed && lines.length ? [WITHHELD_MODAL] : lines;
		};
		if (ctx.events.hasDialog(page)) {
			if (listed && lookedUp) return movedLookup();
			parts.modal = modalOf(listed);
			return settle(parts, options, bloodVerdict(spec, args, ctx, options, outcome, undefined, readsAnotherTab, started));
		}
		if (!outcome.error && spec.changesPage) {
			await page
				.waitForLoadState("domcontentloaded", { timeout: 3_000 })
				.catch(() => undefined);
		}
		const listedAfter = listedNow(ctx, page);
		if (listedAfter && spec.readsPage) return refusal(listedAfter, spec, options);
		try {
			if (!outcome.error && !ctx.restricted && listedBefore !== BROWSER_PAGE_LABEL && !listedAfter)
				await attachSnapshot(ctx, page, outcome, parts, options);
		} catch (error) {
			const movedTo = listedNow(ctx, page);
			if (movedTo && spec.readsPage) return refusal(movedTo, spec, options);
			if (!(error instanceof PageTurnedListedError)) {
				snapshotError = describeError(error);
				parts.error = (listed ?? movedTo) ? PHI_BROWSER_FAILED : shownError(snapshotError);
			}
			parts.snapshot = undefined;
		}
		const header = await pageHeader(page, ctx.events.totals(page), options.phiSites, options.listedSites);
		const key = `${header.url}\n${header.title}`;
		if (parts.snapshot || parts.error || key !== options.state.lastHeader)
			parts.page = header;
		options.state.lastHeader = key;
		const listedSince = listed ?? listedAfter ?? listedNow(ctx, page);
		if (listedSince && spec.readsPage) return refusal(listedSince, spec, options);
		const events = ctx.events.drain(page);
		parts.events = listedSince ? undefined : events;
		const notices = options.raw && !listedSince ? [] : ctx.events.drainNotices(page);
		parts.notices = listedSince && notices.length ? [WITHHELD_NOTICE] : notices;
		parts.modal = modalOf(listedSince);
	}

	if (lookedUp && (listed ?? listedNow(ctx))) return movedLookup();
	const settled = settle(parts, options, bloodVerdict(spec, args, ctx, options, outcome, snapshotError, readsAnotherTab, started));
	return snapshotError === undefined ? settled : { ...settled, snapshotFailed: true };
}
