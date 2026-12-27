import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Page } from "playwright-core";
import { stringFlag, UsageError } from "./args";
import { BLOOD_RUNNING_ERROR, BLOOD_STATE_LOAD_ERROR } from "./blood";
import { CLEAN_VERBS, dirtyLine, failureOf, type Fallback, limitedLine, namesElement, type SavedBefore, type VerbResult } from "./blood-fallback";
import { installHint } from "./install-hint";
import { hiddenPage, isNewTab, listedHeader, lookupRefusal, PHI_BROWSER_FAILED, phiOrigin, refusedAddress } from "./phi";
import { phiHostsMissing } from "@dg/common";
import { BLOCKED_ERROR, CLEAR_ERROR, CONFIG_ERROR, NEW_TAB_ERROR, RECORDING_NEW_TAB_ERROR, RUN_CODE_ERROR, STALE_ERROR, TRACE_REFUSED_ERROR, UNGUARDED_ERROR } from "./phi-guard";
import { normalizeUrl } from "./url";
import {
	DEFAULT_DEPTH,
	type PageHeader,
	type Parts,
	pageHeader,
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

export type DispatchState = { lastHeader?: string; dirty?: string; address?: string };

export type BloodFacts = { fallback: boolean };

/** What a verb needs to know about the list. Each member but `blood` is required, so a caller that forgets one fails to compile instead of running with no block. */
export type VerbGate = {
	phiSites: readonly string[];
	unguarded: boolean;
	blood?: BloodFacts;
	launchSites: readonly string[];
	configError: string | undefined;
	clearError: string | undefined;
	recheck(): readonly string[];
};

export type DispatchOptions = VerbGate & {
	raw: boolean;
	codegen: boolean;
	state: DispatchState;
	sessionDepth?: number;
	envDepth?: number;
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
): Verdict {
	if (!options.blood?.fallback) return {};
	const { state } = options;
	const verb = spec.name;
	const { answered } = outcome;
	const status = answered && answered.page === currentPage(ctx) && ctx.events.documentStatus(answered.page) === answered.status ? answered.status : undefined;
	const handlerError = outcome.error;
	const reason = failureOf(verb, handlerError, snapshotError, status, namesElement(spec, args));
	if (verb === "goto" && handlerError === undefined) state.address = normalizeUrl(args.positionals[0] ?? "");
	if (reason === undefined) return {};
	const failed = handlerError !== undefined || snapshotError !== undefined || verb === "state-load";
	if (ctx.events.rateLimited()) return failed ? { line: limitedLine(reason, verb) } : {};
	if (state.dirty !== undefined) return failed ? { line: dirtyLine(reason, state.dirty, verb) } : {};
	return { fallback: { reason, ...(verb !== "goto" && state.address !== undefined ? { address: state.address } : {}) } };
}

const withLine = (error: string | undefined, verdict: Verdict): string | undefined =>
	error !== undefined && verdict.line !== undefined ? `${error}\n${verdict.line}` : error;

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

function currentPage(ctx: Ctx): Page | undefined {
	try {
		return ctx.page();
	} catch {
		return undefined;
	}
}

async function headerOf(
	ctx: Ctx,
	page: Page,
	sites: readonly string[],
): Promise<PageHeader> {
	return listedHeader(await pageHeader(page, ctx.events.totals(page)), sites);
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

function onPhiSite(ctx: Ctx, options: DispatchOptions): string | undefined {
	return phiOrigin(currentPage(ctx)?.url(), options.phiSites);
}

function hiddenOf(ctx: Ctx, options: DispatchOptions): string | undefined {
	return hiddenPage(currentPage(ctx)?.url(), options.phiSites);
}

export function newTabOpen(ctx: Pick<Ctx, "context">): boolean {
	try {
		return ctx.context.pages().some((page) => isNewTab(page.url()));
	} catch {
		return false;
	}
}

const WITHHELD_MODAL = '- [A dialog or file chooser is open; its text is withheld on a site listed in [pw] phi_sites]: handle it with "dialog-accept", "dialog-dismiss" or "upload"';
const WITHHELD_NOTICE = "- [Download details are withheld on a site listed in [pw] phi_sites]";

function refusal(origin: string, spec: CommandSpec, options: DispatchOptions): Dispatched {
	return {
		text: render(
			{
				error: `${origin} is listed in [pw] phi_sites in config.toml; pw ${spec.name} is refused there. Next: open a page that is not on the list, or use pw --ext.`,
			},
			options,
		),
		exitCode: 1,
	};
}

function earlyRefusal(spec: CommandSpec, args: ParsedArgs, ctx: Ctx, options: DispatchOptions): string | undefined {
	if (options.configError !== undefined) return CONFIG_ERROR(options.configError);
	if (options.clearError !== undefined) return CLEAR_ERROR(options.clearError);
	const sites = options.phiSites;
	if (sites.length === 0) return undefined;
	if (options.unguarded) return options.blood ? BLOOD_RUNNING_ERROR : UNGUARDED_ERROR;
	if (phiHostsMissing(options.launchSites, sites)) return STALE_ERROR;
	if (spec.runsCode) return RUN_CODE_ERROR;
	if (spec.recordsPages && newTabOpen(ctx)) return RECORDING_NEW_TAB_ERROR;
	if (spec.startsTrace) return TRACE_REFUSED_ERROR;
	const address = spec.opensAddress ? args.positionals[0] : undefined;
	const blocked = address === undefined ? undefined : refusedAddress(address, sites) ?? refusedAddress(normalizeUrl(address), sites);
	return blocked === undefined ? undefined : BLOCKED_ERROR(blocked);
}

function modified(file: string): number | undefined {
	const stat = statSync(file, { throwIfNoEntry: false });
	return stat?.isFile() ? stat.mtimeMs : undefined;
}

/** The time of each file in the output folder and of each file in `named`, which can be in another folder. */
function outputFiles(dir: string, named: Iterable<string>): SavedBefore {
	const names = existsSync(dir) ? readdirSync(dir) : [];
	return new Map([...named, ...names].map((name) => path.resolve(dir, name)).map((file) => [file, modified(file)]));
}

function staleAfterVerb(options: DispatchOptions): string | undefined {
	try {
		return phiHostsMissing(options.launchSites, options.recheck()) ? STALE_ERROR : undefined;
	} catch (error) {
		return CONFIG_ERROR(error instanceof Error ? error.message : String(error));
	}
}

/** Names each file that was saved after `before`, or nothing. */
export function savedNote(outputDir: string, before: SavedBefore): string {
	const saved = [...outputFiles(outputDir, before.keys())].filter(([file, time]) => time !== undefined && time !== before.get(file)).map(([file]) => file);
	return saved.length > 0 ? `This verb saved ${saved.join(", ")}; the file can hold a listed page, so delete it.` : "";
}

/** Runs a verb. When a host joined the list while it ran and this browser has no block for it, the reply is dropped, because the verb may have read that host. */
export async function dispatch(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	const before = outputFiles(ctx.outputDir, [stringFlag(args, "filename") ?? "."]);
	const result = await dispatchVerb(handler, spec, args, ctx, options);
	const stale = options.blood && options.phiSites.length > 0 ? undefined : staleAfterVerb(options);
	if (!stale) return result.fallback ? { ...result, before } : result;
	return { text: render({ error: `${stale} ${savedNote(ctx.outputDir, before)}`.trimEnd() }, options), exitCode: 1 };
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
	if (options.blood && spec.name === "state-load") {
		const verdict = bloodVerdict(spec, args, ctx, options, {}, undefined);
		return {
			text: render({ error: withLine(BLOOD_STATE_LOAD_ERROR, verdict) }, options),
			exitCode: 1,
			...(verdict.fallback ? { fallback: verdict.fallback } : {}),
		};
	}
	const refusedSite = spec.readsPage ? onPhiSite(ctx, options) : undefined;
	if (refusedSite) return refusal(refusedSite, spec, options);
	const newTabBefore = options.phiSites.length > 0 && isNewTab(currentPage(ctx)?.url());
	if (spec.readsPage && newTabBefore)
		return { text: render({ error: NEW_TAB_ERROR }, options), exitCode: 1 };
	const hiddenBefore = hiddenOf(ctx, options);
	const refusedLookup = hiddenBefore ? lookupRefusal(spec, args) : undefined;
	if (refusedLookup) return { text: render({ error: refusedLookup }, options), exitCode: 1 };
	if (options.blood?.fallback && !isClean(spec.name)) options.state.dirty ??= spec.name;
	const target = options.secondRun ? currentPage(ctx) : undefined;
	if (target && ctx.events.hasDialog(target)) return { text: "", exitCode: 1, dialog: true };
	let outcome: HandlerResult;
	try {
		outcome = await runHandler(handler, ctx, args);
	} catch (error) {
		if (error instanceof UsageError) throw error;
		outcome = { error: describeError(error) };
	}

	const listed = hiddenBefore ?? hiddenOf(ctx, options);
	const parts: Parts = { code: outcome.code };
	if (outcome.error) parts.error = listed ? PHI_BROWSER_FAILED : outcome.error;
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
			parts.modal = modalOf(listed);
			const verdict = bloodVerdict(spec, args, ctx, options, outcome, undefined);
			parts.error = withLine(parts.error, verdict);
			return { text: render(parts, options), exitCode: parts.error ? 1 : 0, ...(verdict.fallback ? { fallback: verdict.fallback } : {}) };
		}
		if (!outcome.error && spec.changesPage) {
			await page
				.waitForLoadState("domcontentloaded", { timeout: 3_000 })
				.catch(() => undefined);
		}
		const listedAfter = onPhiSite(ctx, options);
		if (listedAfter && spec.readsPage) return refusal(listedAfter, spec, options);
		try {
			if (!outcome.error && !ctx.restricted && !newTabBefore && !hiddenOf(ctx, options))
				await attachSnapshot(ctx, page, outcome, parts, options);
		} catch (error) {
			snapshotError = describeError(error);
			parts.error = snapshotError;
			parts.snapshot = undefined;
		}
		const header = await headerOf(ctx, page, options.phiSites);
		const key = `${header.url}\n${header.title}`;
		if (parts.snapshot || parts.error || key !== options.state.lastHeader)
			parts.page = header;
		options.state.lastHeader = key;
		const events = ctx.events.drain(page);
		parts.events = listed ? undefined : events;
		const notices = ctx.events.drainNotices(page);
		parts.notices = listed && notices.length ? [WITHHELD_NOTICE] : notices;
		parts.modal = modalOf(listed);
	}

	const verdict = bloodVerdict(spec, args, ctx, options, outcome, snapshotError);
	parts.error = withLine(parts.error, verdict);
	return {
		text: render(parts, options),
		exitCode: parts.error ? 1 : 0,
		...(snapshotError === undefined ? {} : { snapshotFailed: true }),
		...(verdict.fallback ? { fallback: verdict.fallback } : {}),
	};
}
