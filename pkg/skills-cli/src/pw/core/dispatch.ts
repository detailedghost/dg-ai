import { stripVTControlCharacters } from "node:util";
import type { Page } from "playwright-core";
import { UsageError } from "./args";
import { recordSaved } from "./files";
import { installHint } from "./install-hint";
import { assertUnlisted, BROWSER_PAGE_LABEL, currentPage, isNewTab, listedNow, lookupRefusal, pageHeader, PageTurnedListedError, PHI_BROWSER_FAILED, PHI_MOVED_LOOKUP, phiOrigin, refusedAddress, watchTabs } from "./phi";
import { phiHostsMissing } from "@dg/common";
import { BLOCKED_ERROR, CLEAR_ERROR, CONFIG_ERROR, LIST_GREW_ERROR, NEW_TAB_ERROR, RECORDING_NEW_TAB_ERROR, RUN_CODE_ERROR, STALE_ERROR, TRACE_REFUSED_ERROR, undeletedNote, UNGUARDED_ERROR } from "./phi-guard";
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

export type DispatchState = { lastHeader?: string };

/** What a verb needs to know about the list. Each member is required, so a caller that forgets one fails to compile instead of running with no block. */
export type VerbGate = {
	phiSites: readonly string[];
	unguarded: boolean;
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
};

export type Dispatched = { text: string; exitCode: number };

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

async function runHandler(
	handler: DaemonHandler,
	ctx: Ctx,
	args: ParsedArgs,
): Promise<HandlerResult> {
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
		return {};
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

const ACROSS_TABS = new Set(["cookie-list"]);

function listedOrigin(ctx: Ctx, spec: CommandSpec, options: DispatchOptions): string | undefined {
	const now = listedNow(ctx);
	if (now !== undefined || !ACROSS_TABS.has(spec.name)) return now;
	for (const page of ctx.context.pages()) {
		const origin = phiOrigin(page.url(), options.phiSites);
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

const withUndeleted = (gate: VerbGate, reason: string | undefined): string | undefined => (reason === undefined ? undefined : `${reason}${undeletedNote(gate.undeleted())}`);

/** The refusal that holds for each verb and for the ping, or undefined. A refusal drops the notices of a tab, so it names the undeleted files itself. */
const gateRefusal = (gate: VerbGate): string | undefined => withUndeleted(gate, gateReason(gate));

function gateReason({ configError, clearError, blockError, phiSites, unguarded, launchSites }: VerbGate): string | undefined {
	if (configError !== undefined) return CONFIG_ERROR(configError);
	if (clearError !== undefined) return CLEAR_ERROR(clearError);
	if (phiSites.length === 0) return undefined;
	if (unguarded) return UNGUARDED_ERROR;
	return phiHostsMissing(launchSites, phiSites) ? STALE_ERROR : blockError;
}

type Announcer = Pick<Ctx["events"], "drainAnnouncements">;

function withAnnouncements(events: Announcer, { text, exitCode }: Dispatched): Dispatched {
	const announced = events.drainAnnouncements();
	return { text: announced.length === 0 ? text : [text, "### Notice", ...announced].filter(Boolean).join("\n"), exitCode };
}

/** Runs the page read of the ping behind the same gate as a verb. */
export async function pingReply(gate: VerbGate, read: (sites: readonly string[]) => Promise<string>, events: Announcer): Promise<Dispatched> {
	const refused = gateRefusal(gate);
	const text = refused === undefined ? await read(gate.phiSites) : "";
	const error = refused ?? staleAfterVerb(gate);
	return withAnnouncements(events, error === undefined ? { text, exitCode: 0 } : { text: render({ error }, { raw: false, codegen: false }), exitCode: 1 });
}

function earlyRefusal(spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions): string | undefined {
	const refused = gateRefusal(options);
	if (refused !== undefined) return refused;
	const sites = options.phiSites;
	if (sites.length === 0) return undefined;
	if (spec.runsCode) return RUN_CODE_ERROR;
	if (spec.recordsPages && newTabOpen(ctx)) return RECORDING_NEW_TAB_ERROR;
	if (spec.startsTrace) return TRACE_REFUSED_ERROR;
	const address = spec.opensAddress ? args.positionals[0] : undefined;
	const blocked = address === undefined ? undefined : refusedAddress(address, sites) ?? refusedAddress(normalizeUrl(address), sites);
	return blocked === undefined ? undefined : BLOCKED_ERROR(blocked);
}

const staleAfterVerb = (gate: VerbGate): string | undefined => withUndeleted(gate, staleReason(gate));

function staleReason(options: VerbGate): string | undefined {
	try {
		const live = options.recheck();
		if (phiHostsMissing(options.launchSites, live)) return STALE_ERROR;
		return options.changed() ? LIST_GREW_ERROR : undefined;
	} catch (error) {
		return CONFIG_ERROR(error instanceof Error ? error.message : String(error));
	}
}

/** Runs a verb and adds what waits for the person to know, also to a refusal. A raw reply cannot show that, so it waits. */
export async function dispatch(handler: DaemonHandler, spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions): Promise<Dispatched> {
	const reply = await dispatchUnchanged(handler, spec, args, ctx, options);
	return options.raw ? reply : withAnnouncements(ctx.events, reply);
}

/** When the list changed while the verb ran, the reply is dropped, because the verb may have read a listed host. */
async function dispatchUnchanged(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	const recorder = recordSaved();
	try {
		const result = await dispatchVerb(handler, spec, args, ctx, options);
		const stale = staleAfterVerb(options);
		if (!stale) return result;
		const saved = recorder.files();
		const note = saved.length > 0 ? ` This verb saved ${saved.join(", ")}. A saved file can hold a listed page, so delete it.` : "";
		return { text: render({ error: `${stale}${note}` }, options), exitCode: 1 };
	} finally {
		recorder.stop();
	}
}

async function dispatchVerb(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	ctx.phiSites = options.phiSites;
	const early = earlyRefusal(spec, args, ctx, options);
	if (early) return { text: render({ error: early }, options), exitCode: 1 };
	const watch = watchTabs(ctx, options.phiSites, ACROSS_TABS.has(spec.name));
	const own: Ctx = { ...ctx, page: watch.page, listedSince: watch.origin, listMoved: () => staleAfterVerb(options) !== undefined };
	Object.defineProperty(own, "phiSites", { get: () => ctx.phiSites });
	let running = false;
	let replied = false;
	const tracked: DaemonHandler = async (...input) => {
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
	let outcome: HandlerResult;
	try {
		outcome = await runHandler(handler, ctx, args);
	} catch (error) {
		if (error instanceof UsageError) throw error;
		outcome = { error: describeError(error) };
	}

	const listedThen = listedNow(ctx);
	const listed = listedBefore ?? listedThen;
	if (listed && spec.readsPage) return refusal(listed, spec, options);
	const lookedUp = !listedBefore && lookupRefusal(spec, args) !== undefined;
	const movedLookup = (): Dispatched => ({ text: render({ error: PHI_MOVED_LOOKUP }, options), exitCode: 1 });
	const parts: Parts = { code: outcome.code };
	if (outcome.error) parts.error = listed ? PHI_BROWSER_FAILED : outcome.error;
	else if (outcome.result !== undefined) {
		parts.result =
			typeof outcome.result === "string"
				? outcome.result
				: JSON.stringify(outcome.result, null, 2);
	}

	const page = currentPage(ctx);
	if (page) {
		const modalOf = (listed: string | undefined) => {
			const lines = ctx.events.modal(page);
			return listed && lines.length ? [WITHHELD_MODAL] : lines;
		};
		if (ctx.events.hasDialog(page)) {
			if (listed && lookedUp) return movedLookup();
			parts.modal = modalOf(listed);
			return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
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
			if (!(error instanceof PageTurnedListedError)) parts.error = listed ?? movedTo ? PHI_BROWSER_FAILED : describeError(error);
			parts.snapshot = undefined;
		}
		const header = await pageHeader(page, ctx.events.totals(page), options.phiSites);
		const key = `${header.url}\n${header.title}`;
		if (parts.snapshot || parts.error || key !== options.state.lastHeader)
			parts.page = header;
		options.state.lastHeader = key;
		const listedSince = listed ?? listedAfter ?? listedNow(ctx, page);
		const events = ctx.events.drain(page);
		parts.events = listedSince ? undefined : events;
		const notices = options.raw && !listedSince ? [] : ctx.events.drainNotices(page);
		const undeleted = undeletedNote(options.undeleted()).trim();
		parts.notices = [...(listedSince && notices.length ? [WITHHELD_NOTICE] : notices), ...(undeleted ? [`- [${undeleted}]`] : [])];
		parts.modal = modalOf(listedSince);
	}

	if (lookedUp && (listed ?? listedNow(ctx))) return movedLookup();
	return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
}
