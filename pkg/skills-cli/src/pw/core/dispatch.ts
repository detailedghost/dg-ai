import { stripVTControlCharacters } from "node:util";
import type { Page } from "playwright-core";
import { UsageError } from "./args";
import { installHint } from "./install-hint";
import { assertUnlisted, currentPage, learnOpener, listedNow, lookupRefusal, pageHeader, PageTurnedListedError, PHI_BROWSER_FAILED, PHI_MOVED_LOOKUP, phiOrigin, watchTabs } from "./phi";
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

export type DispatchOptions = {
	raw: boolean;
	codegen: boolean;
	state: DispatchState;
	sessionDepth?: number;
	envDepth?: number;
	phiSites?: readonly string[];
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
	const sites = options.phiSites;
	if (!sites?.length) return undefined;
	if (!ACROSS_TABS.has(spec.name)) return listedNow(ctx);
	for (const page of ctx.context.pages()) {
		const origin = phiOrigin(page, sites);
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
				error: `${origin} is listed in [pw] phi_sites in config.toml; pw ${spec.name} is refused there. Next: the person edits config.toml to change the list.`,
			},
			options,
		),
		exitCode: 1,
	};
}

export async function dispatch(
	handler: DaemonHandler,
	spec: CommandSpec,
	args: ParsedArgs,
	ctx: Ctx,
	options: DispatchOptions,
): Promise<Dispatched> {
	if (options.phiSites?.length) await Promise.all(ctx.context.pages().map(learnOpener));
	const watch = watchTabs(ctx, options.phiSites, ACROSS_TABS.has(spec.name));
	const own: Ctx = { ...ctx, page: watch.page, phiSites: options.phiSites, listedSince: watch.origin };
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
	if (events.drainNotices(page).length) parts.notices = [WITHHELD_NOTICE];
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
	const first = currentPage(ctx);
	if (listedBefore && spec.hidesOutcome && first) return dispatchHidden(handler, spec, args, ctx, options, first);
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
			if (!outcome.error && !ctx.restricted && !listedAfter)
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
		const notices = ctx.events.drainNotices(page);
		parts.notices = listedSince && notices.length ? [WITHHELD_NOTICE] : notices;
		parts.modal = modalOf(listedSince);
	}

	if (lookedUp && (listed ?? listedNow(ctx))) return movedLookup();
	return { text: render(parts, options), exitCode: parts.error ? 1 : 0 };
}
