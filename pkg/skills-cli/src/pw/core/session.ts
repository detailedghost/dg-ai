import { phiHostsMissing } from "@dg/common";
import type { Page } from "playwright-core";
import { bloodSites, bloodStartCheck } from "./blood";
import { type BrowserHandle, blocksSites, type LaunchSpec, start, StillOpenError } from "./browser";
import { type BloodFacts, describeError, type Dispatched, type DispatchState, ENDED_REPLY, newTabOpen, pingReply, type VerbGate } from "./dispatch";
import { attach } from "./events";
import { sisterOrigin } from "../../utils/phi-block";
import { deleteLeftovers, discardStaged } from "./files";
import { liveSites } from "../../utils/phi-config";
import { proveBlock } from "../../utils/phi-probe";
import { purgeSessionCookies, type SharedLogins } from "./cookies";
import { installPhiGuard, type PhiGuard, type PhiList, SHARED_LOGIN_NOTICE, undeletedNote, UNGUARDED_ERROR, within } from "./phi-guard";
import { phiOrigin, pingText, trackOpeners } from "./phi";
import { isProtectedSession } from "./protected-session";
import type { Ctx } from "./spec";
import { type StorageState, visibleState } from "./states";
import { NO_OPEN_TABS_ERROR, startupPage } from "./tabs";

/** True when dg started the browser and can block listed sites in it. */
export const canGuard = (spec: LaunchSpec): boolean =>
	spec.mode === "local" ? blocksSites(spec.browser) : spec.winPid !== undefined;

export type Session = {
	handle: BrowserHandle;
	ctx: Ctx;
	events: ReturnType<typeof attach>;
	/** The events of the Blood Browser that this browser took the place of. Its downloads stay under the list checks. */
	replaced?: ReturnType<typeof attach>;
	state: DispatchState;
	guard: PhiGuard | undefined;
	unguarded: boolean;
	blood: BloodFacts | undefined;
	launchSites: readonly string[];
	/** The change count of the list at the last check. A recording is kept only while it does not move. */
	checkedAt: number;
};

const ignore = (): undefined => undefined;

const wholeList = (list: PhiList): readonly string[] => list.all?.() ?? list.get();

const STOP_MS = 3_000;
const KILL_CHECK_MS = 2_000;
const STATE_MS = 3_000;
const LIST_READS = 3;

const ended = async (stop: () => Promise<unknown>): Promise<boolean> => {
	try {
		return (await within(stop(), STOP_MS)) !== "timeout";
	} catch {
		return false;
	}
};

/** Marks a trace as discarded and stops it. A stop that fails is tried again at the next check, and no file is saved meanwhile. */
async function discardTrace({ state, context }: Ctx): Promise<void> {
	if (!state.tracing) return;
	state.traceDiscarded = true;
	if (await ended(() => context.tracing.stop())) state.tracing = false;
}

/** Marks a video as discarded, stops it and deletes what it holds, with the same retry as a trace. A slow stop can write the file late, so one stop runs at a time and its end deletes the file again. */
async function discardVideo({ state }: Ctx): Promise<void> {
	const video = state.video;
	if (!video) return;
	video.discarded = true;
	const stop = async (): Promise<void> => video.page.screencast.stop();
	const stopping = (video.stopping ??= stop().finally(() => {
		discardStaged(video.recording);
		video.stopping = undefined;
	}));
	const stopped = await ended(() => stopping);
	discardStaged(video.recording);
	if ((stopped || (video.page.isClosed() && !video.stopping)) && state.video === video) {
		state.video = undefined;
		state.videoDiscarded = true;
	}
}

function markRecordings({ state }: Ctx): void {
	if (state.tracing) state.traceDiscarded = true;
	if (state.video) state.video.discarded = true;
}

export async function discardRecordings(ctx: Ctx): Promise<void> {
	markRecordings(ctx);
	await discardTrace(ctx);
	await discardVideo(ctx);
}

type SessionEvents = Pick<Session, "events" | "replaced">;

const eventsOf = ({ events, replaced }: SessionEvents): Session["events"][] => (replaced ? [events, replaced] : [events]);

const purgeDownloads = (session: SessionEvents): void => {
	for (const events of eventsOf(session)) events.purgeDownloads();
};

const undeletedFiles = (session: SessionEvents): string[] => [...eventsOf(session).flatMap((events) => events.undeleted()), ...deleteLeftovers()];

/** The list for the start of the browser that takes the place of `from`: each change also checks the downloads of `from`. */
export const listDuringSwitch = (list: PhiList, from: Session): PhiList => ({
	...list,
	onChange: (listener) =>
		list.onChange(() => {
			purgeDownloads(from);
			listener();
		}),
});

/** Puts the downloads of a browser that `next` took the place of under the list checks of `next`. */
export function takeOver(next: Session, from: Session["events"], list: PhiList): Session {
	next.replaced = from;
	list.onChange(() => purgeDownloads(next));
	return next;
}

function gateOf(session: Session, list: PhiList, phiSites: readonly string[], settled: boolean): VerbGate {
	const readAt = list.changes();
	return {
		phiSites,
		listedSites: wholeList(list),
		unguarded: session.unguarded,
		blood: session.blood,
		launchSites: session.launchSites,
		configError: list.failure() ?? (settled ? undefined : "config.toml changes all the time"),
		clearError: session.guard?.clearFailure(),
		blockError: session.guard?.blockFailure(),
		changed: () => list.changes() !== readAt,
		undeleted: () => undeletedFiles(session),
		recheck: () => liveSites(list),
	};
}

async function enforceList(session: Session, list: PhiList, phiSites: readonly string[]): Promise<void> {
	const { ctx, guard } = session;
	const listed = wholeList(list).length > 0;
	if (list.changes() !== session.checkedAt) markRecordings(ctx);
	session.checkedAt = list.changes();
	purgeDownloads(session);
	deleteLeftovers();
	await guard?.enforce();
	const refused = [list.failure(), guard?.clearFailure(), guard?.blockFailure()].some((failure) => failure !== undefined);
	const unsafe = refused || phiHostsMissing(session.launchSites, phiSites) || (listed && newTabOpen(ctx));
	if (unsafe || listed || ctx.state.traceDiscarded) await discardTrace(ctx);
	if (unsafe || ctx.state.video?.discarded) await discardVideo(ctx);
}

/** Reads the live list, cuts what it now lists, drops recordings of a browser that has no block for a new host, and returns what dispatch needs. A list that changed meanwhile is enforced again, so a verb never runs on an older one. The daemon and the tests run each verb through it. */
export async function prepareVerb(session: Session, list: PhiList): Promise<VerbGate> {
	const read = (): readonly string[] => {
		session.ctx.phiSites = list.refresh();
		session.ctx.listedSites = wholeList(list);
		return session.ctx.phiSites;
	};
	let phiSites = read();
	for (let reads = 1; ; reads++) {
		const enforced = list.changes();
		await enforceList(session, list, phiSites);
		phiSites = read();
		const settled = list.changes() === enforced;
		if (settled || reads === LIST_READS) return gateOf(session, list, phiSites, settled);
	}
}

/** The page header for a ping. The check runs first, so it also runs when no tab is open, and it can cut the current tab. `mayRead` runs right before the read. */
export async function ping(session: Session, list: PhiList, mayRead = async (): Promise<boolean> => true): Promise<Dispatched> {
	const { ctx, events } = session;
	const gate = await prepareVerb(session, list);
	if (!(await mayRead())) return ENDED_REPLY;
	const read = async (sites: readonly string[]): Promise<string> => {
		const tab = ctx.page();
		return pingText(tab, events.totals(tab), sites, gate.listedSites);
	};
	return pingReply(gate, read, events);
}

function sweep(session: Session, list: PhiList): void {
	list.refresh();
	purgeDownloads(session);
}

/** Deletes the downloads and the running video that a list change since the last check covers, and names each file that is still there. It needs no answer from the browser, so it also works while a verb runs. */
export function checkFiles(session: Session, list: PhiList): string {
	sweep(session, list);
	sweepVideo(session, list);
	return (undeletedNote(undeletedFiles(session)) + uncheckedNote(session, list)).trim();
}

/** `checkFiles`, and once more after the downloads that it canceled ended. It answers before `pw kill-all` stops to wait. */
export async function checkBeforeKill(session: Session, list: PhiList): Promise<string> {
	checkFiles(session, list);
	await within(session.events.savesEnded(), KILL_CHECK_MS);
	return checkFiles(session, list);
}

function uncheckedNote(session: Session, list: PhiList): string {
	const failure = list.failure();
	const kept = eventsOf(session).flatMap((events) => events.kept());
	if (failure === undefined || kept.length === 0) return "";
	return ` ${failure}, so pw did not check these downloads against [pw] phi_sites: ${kept.join(", ")}. Ask the person to look at them.`;
}

function sweepVideo({ ctx, checkedAt }: Session, list: PhiList): void {
	const video = ctx.state.video;
	if (video && (video.discarded || list.changes() !== checkedAt)) discardStaged(video.recording);
}

/** Closes the browser and deletes the downloads and the running video that a list change since the last check covers. A list that cannot be read keeps the last one, so a broken config never stops a close. `left` names each file that could not be deleted, and each kept download that a broken config left unchecked. */
export async function closeSession(session: Session, list: PhiList, close: () => Promise<void> = () => session.handle.close()): Promise<{ closed: boolean; left: string }> {
	sweep(session, list);
	const closed = await close().then(
		() => true,
		(error) => {
			console.error(`browser close failed: ${describeError(error)}`);
			return false;
		},
	);
	await within(Promise.allSettled([...eventsOf(session).map((events) => events.savesEnded()), session.ctx.state.video?.stopping]), STOP_MS);
	const left = checkFiles(session, list);
	if (left) console.error(left);
	return { closed, left };
}

/** What a browser that started from a saved state holds now, for its next start. An empty state when the browser cannot tell. */
export async function liveState({ context, listedSites, hiddenCookie }: Ctx): Promise<StorageState> {
	const state = await within(context.storageState({ indexedDB: true }), STATE_MS).catch(() => "timeout" as const);
	return state === "timeout" ? {} : visibleState(state as StorageState, listedSites, hiddenCookie);
}

/** Ends the session with its last check when `register` fails, and keeps that error. */
export async function registerSession(session: Session, list: PhiList, register: () => Promise<void>): Promise<void> {
	try {
		await register();
	} catch (error) {
		await closeSession(session, list);
		throw error;
	}
}

export async function openSession(spec: LaunchSpec, list: PhiList, logins?: SharedLogins, carried?: StorageState): Promise<Session> {
	const guardable = canGuard(spec);
	const live = spec.browser === "blood" ? bloodSites(() => liveSites(list)) : liveSites(list);
	if (!guardable && spec.mode === "cdp" && live.length > 0)
		throw new Error(UNGUARDED_ERROR);
	const launchSites = spec.mode === "cdp" ? (spec.launchSites ?? []) : live;
	const whole = wholeList(list);
	const sisters = list.sisters?.();
	const handle = await start(spec, launchSites, whole, sisters, carried);
	let guard: PhiGuard | undefined;
	let ctx: Ctx | undefined;
	let current: Page | undefined;
	let refused = false;
	const closedSister = (address: string): boolean => sisterOrigin(address, list.sisters?.()) !== undefined;
	const events = attach(handle.context, spec.outputDir, (url) => refused || phiOrigin(url, list.get()) !== undefined || closedSister(url), () => wholeList(list).length === 0);
	trackOpeners(handle.context);
	list.onChange(events.purgeDownloads);
	try {
		if (spec.mode === "local" && spec.profileDir && whole.length > 0) await purgeSessionCookies(handle.context);
		if (guardable) await proveBlock(handle.context, launchSites, sisters);
		if (guardable) guard = await installPhiGuard(handle.context, events, list, () => void (ctx && discardRecordings(ctx).catch(ignore)), () => (ctx ? discardTrace(ctx) : undefined), logins);
		current = await startupPage(spec, handle.context);
		if (spec.browser === "blood" && current) await bloodStartCheck(current);
	} catch (error) {
		refused = true;
		events.purgeDownloads();
		const closed = await handle.close().then(
			() => true,
			() => false,
		);
		await within(events.savesEnded(), STOP_MS);
		events.purgeDownloads();
		const left = undeletedNote(undeletedFiles({ events }));
		const failure = left ? new Error(`${describeError(error)}\n${left.trim()}`) : error;
		throw closed ? failure : new StillOpenError(failure, handle.close);
	}
	if (handle.loginWithheld) events.announce(SHARED_LOGIN_NOTICE);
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
		listedSites: wholeList(list),
		closedSister,
		...(logins ? { hiddenCookie: logins.isRestored } : {}),
	};
	const blood = spec.browser === "blood" ? { fallback: spec.fallback === true } : undefined;
	return { handle, ctx, events, state: {}, guard, unguarded: !guardable, blood, launchSites, checkedAt: list.changes() };
}
