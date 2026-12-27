import { rmSync } from "node:fs";
import path from "node:path";
import { phiHostsMissing } from "@dg/common";
import type { Page } from "playwright-core";
import { type BrowserHandle, blocksSites, type LaunchSpec, start } from "./browser";
import { type DispatchState, newTabOpen, type VerbGate } from "./dispatch";
import { attach } from "./events";
import { proveBlock } from "../../utils/phi-probe";
import { installPhiGuard, type PhiGuard, type PhiList, UNGUARDED_ERROR } from "./phi-guard";
import { phiOrigin } from "./phi";
import { isProtectedSession } from "./protected-session";
import type { Ctx } from "./spec";
import { NO_OPEN_TABS_ERROR, startupPage } from "./tabs";

/** True when dg started the browser and can block listed sites in it. */
export const canGuard = (spec: LaunchSpec): boolean =>
	spec.mode === "local" ? blocksSites(spec.browser) : spec.winPid !== undefined;

export type Session = {
	handle: BrowserHandle;
	ctx: Ctx;
	events: ReturnType<typeof attach>;
	state: DispatchState;
	guard: PhiGuard | undefined;
	unguarded: boolean;
	launchSites: readonly string[];
	sightings: Set<Sighting>;
};

type Sighting = { sites: Set<string>; failed: boolean };

const ignore = (): undefined => undefined;

async function discardTrace(ctx: Ctx): Promise<void> {
	if (!ctx.state.tracing) return;
	ctx.state.tracing = false;
	ctx.state.traceDiscarded = true;
	await ctx.context.tracing.stop().catch(ignore);
}

/** Stops a trace and a video and deletes what they hold, because pages of a site that this browser has no block for may be in them. */
async function discardRecordings(ctx: Ctx): Promise<void> {
	await discardTrace(ctx);
	const video = ctx.state.video;
	if (video) {
		await video.page.screencast.stop().catch(ignore);
		rmSync(path.dirname(video.recording), { recursive: true, force: true });
		if (ctx.state.video === video) ctx.state.video = undefined;
	}
}

/** Reads the live list, cuts what it now lists, drops recordings of a browser that has no block for a new host, and returns what dispatch needs. The daemon and the tests run each verb through it. */
export async function prepareVerb(session: Session, list: PhiList): Promise<VerbGate> {
	const phiSites = list.refresh();
	session.ctx.phiSites = phiSites;
	for (const sighting of session.sightings) {
		for (const site of phiSites) sighting.sites.add(site);
		sighting.failed ||= list.failure() !== undefined;
	}
	session.events.purgeDownloads();
	await session.guard?.enforce();
	const configError = list.failure();
	const clearError = session.guard?.clearFailure();
	const cutError = session.guard?.cutFailure();
	if (configError !== undefined || clearError !== undefined || cutError !== undefined || phiHostsMissing(session.launchSites, phiSites) || (phiSites.length > 0 && newTabOpen(session.ctx)))
		await discardRecordings(session.ctx);
	else if (phiSites.length > 0) await discardTrace(session.ctx);
	return {
		phiSites,
		unguarded: session.unguarded,
		launchSites: session.launchSites,
		configError,
		clearError,
		cutError,
		observe: () => {
			const sighting: Sighting = { sites: new Set(), failed: false };
			session.sightings.add(sighting);
			return { sites: () => [...sighting.sites], failed: () => sighting.failed, stop: () => void session.sightings.delete(sighting) };
		},
		recheck: () => {
			const live = list.refresh();
			const failure = list.failure();
			if (failure !== undefined) throw new Error(failure);
			return live;
		},
	};
}

export async function openSession(spec: LaunchSpec, list: PhiList): Promise<Session> {
	const guardable = canGuard(spec);
	if (!guardable && spec.mode === "cdp" && list.refresh().length > 0)
		throw new Error(UNGUARDED_ERROR);
	const launchSites = spec.mode === "cdp" ? (spec.launchSites ?? []) : list.refresh();
	const handle = await start(spec, launchSites);
	let guard: PhiGuard | undefined;
	let ctx: Ctx | undefined;
	let events: ReturnType<typeof attach>;
	try {
		if (guardable) await proveBlock(handle.context, launchSites);
		events = attach(handle.context, spec.outputDir, (url) => phiOrigin(url, list.get()) !== undefined);
		if (guardable) guard = await installPhiGuard(handle.context, events, list, () => void (ctx && discardRecordings(ctx)), () => (ctx ? discardTrace(ctx) : undefined));
	} catch (error) {
		await handle.close().catch(() => undefined);
		throw error;
	}
	let current: Page | undefined = await startupPage(spec, handle.context);
	handle.context.on("page", (page) => {
		current = page;
	});
	const page = (): Page => {
		if (current && !current.isClosed()) return current;
		const open = handle.context.pages();
		current = open[open.length - 1];
		if (!current) throw new Error(NO_OPEN_TABS_ERROR);
		return current;
	};
	ctx = {
		context: handle.context,
		page,
		selectTab(index) {
			const target = handle.context.pages()[index];
			if (!target) throw new Error(`Tab ${index} does not exist`);
			current = target;
		},
		outputDir: spec.outputDir,
		clientCwd: spec.cwd,
		events,
		state: { routes: [], tracing: false },
		restricted: isProtectedSession(spec.name),
		phiSites: list.get(),
	};
	return { handle, ctx, events, state: {}, guard, unguarded: !guardable, launchSites, sightings: new Set() };
}
