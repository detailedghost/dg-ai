import { stripVTControlCharacters } from "node:util";
import type { Page } from "playwright-core";
import { UsageError } from "./args";
import { installHint } from "./install-hint";
import { isNewTab, listedHeader, lookupRefusal, PHI_BROWSER_FAILED, blockedAddress, phiOrigin } from "./phi";
import { phiHostsMissing } from "@dg/common";
import { BLOCKED_ERROR, NEW_TAB_ERROR, RUN_CODE_ERROR, STALE_ERROR, UNGUARDED_ERROR } from "./phi-guard";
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

export type DispatchState = { lastHeader?: string };

export type DispatchOptions = {
	raw: boolean;
	codegen: boolean;
	state: DispatchState;
	sessionDepth?: number;
	envDepth?: number;
	phiSites?: readonly string[];
	unguarded?: boolean;
	launchSites?: readonly string[];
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
	sites: readonly string[] | undefined,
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

const WITHHELD_MODAL = '- [A dialog or file chooser is open; its text is withheld on a site listed in [pw] phi_sites]: handle it with "dialog-accept", "dialog-dismiss" or "upload"';
const WITHHELD_NOTICE = "- [Download details are withheld on a site listed in [pw] phi_sites]";

function refusal(origin: string, spec: CommandSpec, options: DispatchOptions): Dispatched {
	return {
		text: render(
			{
				error: `${origin} is listed in [pw] phi_sites in config.toml; pw ${spec.name} is refused there. The person can allow it. Next: ask the person to allow this site.`,
			},
			options,
		),
		exitCode: 1,
	};
}

function earlyRefusal(spec: CommandSpec, args: ParsedArgs, options: DispatchOptions): string | undefined {
	const sites = options.phiSites;
	if (!sites?.length) return undefined;
	if (options.unguarded) return UNGUARDED_ERROR;
	if (options.launchSites && phiHostsMissing(options.launchSites, sites)) return STALE_ERROR;
	if (spec.runsCode) return RUN_CODE_ERROR;
	const address = spec.opensAddress ? args.positionals[0] : undefined;
	const blocked = address === undefined ? undefined : blockedAddress(normalizeUrl(address), sites);
	return blocked === undefined ? undefined : BLOCKED_ERROR(blocked);
}

export async function dispatch(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	ctx.phiSites = options.phiSites;
	const early = earlyRefusal(spec, args, options);
	if (early) return { text: render({ error: early }, options), exitCode: 1 };
	const refusedSite = spec.readsPage ? onPhiSite(ctx, options) : undefined;
	if (refusedSite) return refusal(refusedSite, spec, options);
	if (spec.readsPage && options.phiSites?.length && isNewTab(currentPage(ctx)?.url()))
		return { text: render({ error: NEW_TAB_ERROR }, options), exitCode: 1 };
	const listedBefore = onPhiSite(ctx, options);
	const refusedLookup = listedBefore ? lookupRefusal(spec, args) : undefined;
	if (refusedLookup) return { text: render({ error: refusedLookup }, options), exitCode: 1 };
	let outcome: HandlerResult;
	try {
		outcome = await runHandler(handler, ctx, args);
	} catch (error) {
		if (error instanceof UsageError) throw error;
		outcome = { error: describeError(error) };
	}

	const listed = listedBefore ?? onPhiSite(ctx, options);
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
			parts.modal = modalOf(listed);
			return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
		}
		if (!outcome.error && spec.changesPage) {
			await page
				.waitForLoadState("domcontentloaded", { timeout: 3_000 })
				.catch(() => undefined);
		}
		const listedAfter = onPhiSite(ctx, options);
		if (listedAfter && spec.readsPage) return refusal(listedAfter, spec, options);
		try {
			if (!outcome.error && !ctx.restricted && !listedAfter)
				await attachSnapshot(ctx, page, outcome, parts, options);
		} catch (error) {
			parts.error = describeError(error);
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

	return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
}
