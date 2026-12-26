import type { Page } from "playwright-core";
import { type BrowserHandle, blocksSites, type LaunchSpec, start } from "./browser";
import type { DispatchState } from "./dispatch";
import { attach } from "./events";
import { installPhiGuard, type PhiGuard, type PhiList, UNGUARDED_ERROR } from "./phi-guard";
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
};

export type VerbGate = { phiSites: readonly string[]; unguarded: boolean };

/** Reads the live list, cuts what it now lists, and returns what dispatch needs; the daemon and the tests both run each verb through it. */
export async function prepareVerb(session: Session, list: PhiList): Promise<VerbGate> {
	const phiSites = list.refresh();
	session.ctx.phiSites = phiSites;
	await session.guard?.enforce();
	return { phiSites, unguarded: session.unguarded };
}

export async function openSession(spec: LaunchSpec, list: PhiList): Promise<Session> {
	const guardable = canGuard(spec);
	if (!guardable && spec.mode === "cdp" && list.refresh().length > 0)
		throw new Error(UNGUARDED_ERROR);
	const handle = await start(spec, list.refresh());
	let guard: PhiGuard | undefined;
	let events: ReturnType<typeof attach>;
	try {
		events = attach(handle.context, spec.outputDir);
		if (guardable) guard = await installPhiGuard(handle.context, events, list);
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
	const ctx: Ctx = {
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
	return { handle, ctx, events, state: {}, guard, unguarded: !guardable };
}
