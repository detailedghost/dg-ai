import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { dirname, extname, join } from "node:path";
import { holdFor, phiHostListed, phiHostsMissing } from "@dg/common";
import { withTimeout } from "@dg/common/async";
import {
	ensurePrivateDir,
	wslChromiumArgs,
	writeFileAtomic,
} from "@dg/common/node";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import pkg from "../../package.json" with { type: "json" };
import { DEMO_PHI_UNREADABLE, DemoPhiRefusedError, listedUrl } from "./phi";
import { ensureNarrationAssets, isNetworkFailure } from "./narration-assets";
import { assembleNarrationWav } from "./narration";
import { profileDir } from "./paths";
import { guardedDest } from "../utils/layout-guard";
import {
	DEFAULT_TIMEOUT_MIN,
	type BrowserPlan,
	EnvRefusedError,
	type PlayerArgv,
	type PlayerJob,
	SetupRefusedError,
	setupNeedsPerson,
	showsWindow,
	unsetFillVariables,
} from "./player-job";
import { type LaunchPick, pickLaunch, requestBrowserClose } from "../pw/core/browser";
import { hideListed } from "../pw/core/phi";
import { clearSharedLogins } from "../pw/core/cookies";
import { phiCookieListed } from "../utils/phi-cookie";
import { LIST_CHANGED_ERROR, phiBlock, phiPlanRefusal } from "../utils/phi-block";
import { liveSites, type PhiList } from "../utils/phi-config";
import type { TourScript } from "../utils/plan-format";
import { loadScript } from "./plan-file";
import { holdProfile } from "../utils/profile-lock";
import { proveBlock } from "../utils/phi-probe";
import { forgetSharedLogins } from "../utils/stored-logins";
import { type FreshCache, forgetStoredPages, freshCache } from "../utils/stored-pages";
import { playbackSteps, recordTour, settle, VIEWPORT } from "./recorder/drive";
import { canEncode, type EncodeDeps, encodeMp4 } from "./recorder/encode";
import {
	narrationClips,
	narrationHolds,
	type SpokenClip,
	synthesize,
} from "./recorder/narrate";
import { type DemoResult, writeResult } from "./result";
import { clearOverlays, showCaption, THEME } from "./recorder/overlays";
import { loadCompanion } from "../install/companion";

export { VIEWPORT };

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export type PlayerSession = {
	open(record: boolean, state?: StorageState): Promise<BrowserContext>;
	close(): Promise<void>;
};

type LocalPlan = Extract<BrowserPlan, { mode: "local" }>;
type WindowsPlan = Extract<BrowserPlan, { mode: "windows" }>;

export type Launchers = {
	pick(): LaunchPick;
	local(job: PlayerJob, plan: LocalPlan): Promise<PlayerSession>;
	windows(job: PlayerJob, plan: WindowsPlan): Promise<PlayerSession>;
};

export type PlayerHooks = {
	launch?(job: PlayerJob): Promise<PlayerSession>;
	fetch?: typeof fetch;
	synthesize?: typeof synthesize;
	encode?: EncodeDeps;
	list?: { refresh(): readonly string[]; failure(): string | undefined };
	listPollMs?: number;
	closeMs?: number;
};

const OFFLINE_LINE =
	"narration assets are not downloaded; running captions-only";
const SETTLE_MS = 1_500;
const LOGIN_SETTLE_MS = 15_000;
const CLOSE_MS = 30_000;
const NOT_CLOSED_ERROR = "the browser of the demo did not close, so the recording stopped. Next: close that browser, then run this again.";
const PERSON_PROMPT = "Type it here, then continue.";

export const contextOptions = (job: PlayerJob, record: boolean) => ({
	...(record
		? {
				screen: VIEWPORT,
				deviceScaleFactor: 1,
				recordVideo: { dir: join(job.dir, "rec"), size: VIEWPORT },
			}
		: {}),
});

type TabStorage = { origin: string; items: [string, string][] };

const readTabStorage = (): TabStorage => ({
	origin: location.origin,
	items: Object.entries(sessionStorage),
});

function seedTabStorage({ origin, items }: TabStorage): void {
	if (location.origin !== origin || sessionStorage.length > 0) return;
	for (const [name, value] of items) sessionStorage.setItem(name, value);
}

function withoutListed(state: StorageState, sites: readonly string[]): StorageState {
	if (sites.length === 0) return state;
	return {
		cookies: state.cookies.filter((cookie) => !phiCookieListed(cookie, sites)),
		origins: state.origins.filter((origin) => {
			try {
				return !phiHostListed(new URL(origin.origin).hostname, sites);
			} catch {
				return false;
			}
		}),
	};
}

async function restoreState(context: BrowserContext, given: StorageState, sites: readonly string[]): Promise<void> {
	const state = withoutListed(given, sites);
	await context.addCookies(state.cookies);
	const seeded = state.origins.filter((origin) => origin.localStorage.length > 0);
	if (seeded.length === 0) return;
	const page = await context.newPage();
	try {
		for (const { origin, localStorage: items } of seeded) {
			await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: "" }));
			await page.goto(`${origin}/`);
			await page.evaluate((entries) => {
				for (const { name, value } of entries) localStorage.setItem(name, value);
			}, items);
			await page.unrouteAll();
		}
	} finally {
		await page.close();
	}
}

export async function launchLocal(
	job: PlayerJob,
	plan: LocalPlan,
): Promise<PlayerSession> {
	const { chromium } = await loadCompanion("pw");
	const profile = job.profile ?? guardedDest("demo-profile", profileDir());
	ensurePrivateDir(profile);
	const releaseProfile = await holdProfile(profile);
	let launching: Promise<BrowserContext> | undefined;
	let gone: Promise<void> | undefined;
	let live = false;
	let ended = false;
	const assertRunning = (): void => {
		if (ended) throw new Error("the run was stopped");
	};
	const caches: FreshCache[] = [];
	return {
		async open(record, state) {
			assertRunning();
			if (live) throw new Error(NOT_CLOSED_ERROR);
			const block = phiBlock(job.phiSites);
			if (block.sites.length > 0) forgetStoredPages(profile);
			forgetSharedLogins(profile, block.sites);
			const cache = freshCache(block.sites);
			caches.push(cache);
			launching = chromium.launchPersistentContext(profile, {
				headless: !showsWindow(job, record, plan.headless),
				...("channel" in plan.pick
					? { channel: plan.pick.channel }
					: { executablePath: plan.pick.executablePath }),
				args: [...wslChromiumArgs(), ...block.args, ...cache.args],
				env: block.env,
				viewport: VIEWPORT,
				...contextOptions(job, record),
			}).catch((error) => {
				cache.remove();
				throw error;
			});
			const current = await launching;
			live = true;
			const closeContext = current.close.bind(current);
			let closing: Promise<void> | undefined;
			current.close = (options) => (closing ??= closeContext(options));
			gone = new Promise((resolve) =>
				current.once("close", () => {
					live = false;
					resolve();
				}),
			);
			try {
				assertRunning();
				await proveBlock(current, block.sites);
				await clearSharedLogins(current, block.sites);
				if (state) await restoreState(current, state, block.sites);
			} catch (error) {
				await current.close().catch(() => undefined);
				cache.remove();
				throw error;
			}
			return current;
		},
		close: async () => {
			ended = true;
			const context = await launching?.catch(() => undefined);
			await context?.close().catch(() => undefined);
			await gone;
			for (const cache of caches.splice(0)) cache.remove();
			await releaseProfile();
		},
	};
}

const WINDOWS_LIST_ERROR = "the Windows profile can hold a stored page of a site in [pw] phi_sites";

async function launchWindows(
	job: PlayerJob,
	plan: WindowsPlan,
): Promise<PlayerSession> {
	if (job.phiSites.length > 0) throw new Error(WINDOWS_LIST_ERROR);
	const { browserSurvived, closeWindowsBrowser, startWindowsBrowser, windowsProfileDir } =
		await import("../pw/core/windows");
	const { chromium } = await loadCompanion("pw");
	const profile = await windowsProfileDir("demo");
	let browser: Browser | undefined;
	let visible: boolean | undefined;
	let started = false;
	let ended = false;
	let stopping: Promise<void> = Promise.resolve();
	const stopOnce = async (): Promise<void> => {
		if (!started) return;
		const current = browser;
		browser = undefined;
		visible = undefined;
		if (current) {
			await requestBrowserClose(current);
			await current.close().catch(() => undefined);
		}
		const exit = await closeWindowsBrowser(profile).catch(() => undefined);
		started = exit === undefined || browserSurvived(exit);
	};
	const stop = (): Promise<void> => (stopping = stopping.then(stopOnce));
	const close = async (): Promise<void> => {
		ended = true;
		await stop();
	};
	const connect = async (show: boolean): Promise<Browser> => {
		if (browser && visible === show) return browser;
		await stop();
		if (ended) throw new Error("the run was stopped");
		const windows = await startWindowsBrowser({
			browser: plan.browser,
			profileDir: profile,
			headless: !show,
			phiSites: job.phiSites,
		});
		started = true;
		visible = show;
		try {
			if (ended) throw new Error("the run was stopped");
			browser = await chromium.connectOverCDP(windows.cdpUrl);
		} catch (error) {
			await close();
			throw error;
		}
		return browser;
	};
	const open = async (record: boolean, state?: StorageState) => {
		return (await connect(showsWindow(job, record, false))).newContext({
			viewport: VIEWPORT,
			...(state ? { storageState: state } : {}),
			...contextOptions(job, record),
		});
	};
	try {
		await (await open(true)).close();
	} catch (error) {
		await close();
		throw error;
	}
	return { open, close };
}

export const DEFAULT_LAUNCHERS: Launchers = {
	pick: () => pickLaunch(),
	local: launchLocal,
	windows: launchWindows,
};

export async function openSession(
	job: PlayerJob,
	launchers: Launchers = DEFAULT_LAUNCHERS,
): Promise<PlayerSession> {
	const plan: BrowserPlan = job.plan ?? {
		mode: "local",
		headless: true,
		pick: launchers.pick(),
		label: "chromium",
	};
	if (plan.mode === "local") return launchers.local(job, plan);
	try {
		return await launchers.windows(job, plan);
	} catch (error) {
		if (setupNeedsPerson(job.script, process.env)) throw new SetupRefusedError();
		const reason = (error instanceof Error ? error.message : String(error))
			.split("\n")[0];
		console.log(
			`demo: video through the Windows browser failed (${reason}); recording in a headless local Chromium instead`,
		);
		const pick = launchers.pick();
		return launchers.local(job, {
			mode: "local",
			headless: true,
			pick,
			label: "chromium",
		});
	}
}


const pad = (n: number): string => String(n).padStart(2, "0");

function stamp(at = new Date()): string {
	const date = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
	return `${date}-${pad(at.getHours())}${pad(at.getMinutes())}`;
}

function freeName(path: string): string {
	if (!existsSync(path)) return path;
	const ext = extname(path);
	const base = path.slice(0, path.length - ext.length);
	for (let n = 2; ; n++) {
		const next = `${base}-${n}${ext}`;
		if (!existsSync(next)) return next;
	}
}

/** Moves a file and keeps the mode of the file that it replaces. */
function moveFile(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	const replaced = statSync(to, { throwIfNoEntry: false });
	if (replaced) chmodSync(from, replaced.mode & 0o777);
	try {
		renameSync(from, to);
	} catch {
		copyFileSync(from, to);
		unlinkSync(from);
	}
}

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

function waitForPerson(timeoutMs: number): NonNullable<Parameters<typeof recordTour>[2]["onMissingEnv"]> {
	return async ({ page, target, step, index, next }) => {
		const before = page.url();
		await showCaption(page, {
			eyebrow: step.title ?? `Step ${index + 1}`,
			body: PERSON_PROMPT,
			accent: THEME.setupAccent,
			top: false,
		});
		await target.focus();
		const upcoming = next?.selector ? page.locator(next.selector).first() : undefined;
		const waiting = upcoming && !(await upcoming.isVisible());
		const signals = [
			page.waitForURL((url) => url.href !== before, { timeout: timeoutMs }),
			target.evaluate(
				(el) =>
					new Promise<void>((resolve) => {
						const done = () => {
							if ((el as HTMLInputElement).value) resolve();
						};
						el.addEventListener("keydown", (event) => {
							if ((event as KeyboardEvent).key === "Enter") done();
						});
						el.addEventListener("blur", done);
					}),
			),
		];
		if (upcoming && waiting) signals.push(upcoming.waitFor({ state: "visible", timeout: timeoutMs }));
		await Promise.any(signals).catch(() => {
			throw new Error("timed out waiting for a person to continue");
		});
		await page
			.waitForURL((url) => url.href !== before, { timeout: SETTLE_MS })
			.catch(() => undefined);
		await settle(page, LOGIN_SETTLE_MS);
		await clearOverlays(page);
		return { navigated: page.url() !== before };
	};
}

type Narration = (SpokenClip | null)[] | undefined;

async function narrate(job: PlayerJob, context: BrowserContext, texts: string[], hooks: PlayerHooks): Promise<Narration> {
	try {
		const assetDir = await ensureNarrationAssets(pkg.version, { fetch: hooks.fetch });
		return await (hooks.synthesize ?? synthesize)(context, texts, { assetDir });
	} catch (error) {
		if (isNetworkFailure(error)) console.log(OFFLINE_LINE);
		else console.log(`demo ${job.slug}: narration failed (${messageOf(error)}); recorded without voice`);
		return undefined;
	}
}

type Finished = Pick<DemoResult, "video" | "encoded" | "audio">;

const NO_VIDEO: Finished = { encoded: false, audio: "none" };

/** Encodes beside the recording and moves the video to its place only when `mayKeep` still holds, because the encoder blocks the poll of the list. */
function finishVideo(
	job: PlayerJob,
	webm: string,
	voice: string | undefined,
	startMs: number,
	hooks: PlayerHooks,
	mayKeep: () => boolean,
): Finished {
	const target = job.out ?? freeName(join(job.dir, `${job.slug}-${stamp()}.mp4`));
	const staged = join(dirname(webm), `encoded${extname(target)}`);
	const outcome = encodeMp4({ webm, out: staged, audio: voice, startMs }, hooks.encode);
	if (!mayKeep()) return NO_VIDEO;
	if (outcome.encoded) {
		moveFile(staged, target);
		if (voice) rmSync(voice, { force: true });
		if (!job.out) chmodSync(target, 0o600);
		return { video: target, encoded: true, audio: voice ? "muxed" : "none" };
	}
	const raw = target.replace(/\.mp4$/, ".webm");
	const kept = job.out ? raw : freeName(raw);
	moveFile(webm, kept);
	if (!job.out) chmodSync(kept, 0o600);
	let audio: Finished["audio"] = "none";
	if (voice) {
		moveFile(voice, kept.replace(/\.webm$/, ".wav"));
		audio = "sidecar";
	}
	console.log(`demo ${job.slug}: ffmpeg not found; kept the raw webm. Install ffmpeg to get an MP4.`);
	return { video: kept, encoded: false, audio };
}

/** Tells once when a frame of any page of the context loads a listed address and keeps that, so a visit between two checks still drops the run. */
function watchForListed(context: BrowserContext, sites: readonly string[], onListed: () => void): () => boolean {
	let reached = false;
	const note = (frame: Frame) => {
		if (reached || !listedUrl(frame.url(), sites)) return;
		reached = true;
		onListed();
	};
	const watch = (page: Page) => {
		page.on("framenavigated", note);
		page.frames().forEach(note);
	};
	context.on("page", watch);
	context.pages().forEach(watch);
	return () => reached;
}

export async function runPlayer(
	job: PlayerJob,
	hooks: PlayerHooks = {},
): Promise<number> {
	ensurePrivateDir(job.dir);
	const startedAt = new Date().toISOString();
	const recDir = join(job.dir, "rec");
	const voiceFile = join(job.dir, "voice.wav");
	const timeoutMs = (job.timeoutMin ?? DEFAULT_TIMEOUT_MIN) * 60_000;
	const opened = new Set<BrowserContext>();
	const closing = new Set<BrowserContext>();
	let cancelled = false;
	const pending = new Set<ReturnType<typeof setTimeout>>();
	let stop: (why?: DemoPhiRefusedError) => void = () => undefined;
	const stopped = new Promise<"stopped" | DemoPhiRefusedError>((resolve) => {
		stop = (why) => {
			cancelled = true;
			for (const wait of pending) clearTimeout(wait);
			pending.clear();
			resolve(why ?? "stopped");
		};
	});
	const pause = (ms: number): Promise<void> =>
		new Promise((resolve) => {
			if (cancelled) return;
			const wait = setTimeout(() => {
				pending.delete(wait);
				resolve();
			}, ms);
			pending.add(wait);
		});
	const timer = setTimeout(() => stop(), timeoutMs);
	let listError: string | undefined;
	const checkList = (): void => {
		const list = hooks.list as NonNullable<PlayerHooks["list"]>;
		const live = list.refresh();
		const failure = list.failure();
		if (failure !== undefined) listError = failure;
		else if (phiHostsMissing(job.phiSites, live)) listError = LIST_CHANGED_ERROR;
	};
	const watchList = hooks.list
		? setInterval(() => {
				checkList();
				if (listError !== undefined) {
					clearInterval(watchList);
					stop();
				}
			}, hooks.listPollMs ?? 1_000)
		: undefined;
	let session: PlayerSession | undefined;
	let finished: Finished = NO_VIDEO;
	let startOffsetMs: number | undefined;
	let end: { outcome: DemoResult["outcome"]; error?: string } = { outcome: "done" };
	let refusal: number | undefined;
	let refusedPlan: string | undefined;
	let keepRaw = false;

	const open = async (record: boolean, state?: StorageState): Promise<BrowserContext> => {
		const context = await (session as PlayerSession).open(record, state);
		if (cancelled) {
			await context.close().catch(() => undefined);
			throw new Error("the run was stopped");
		}
		opened.add(context);
		context.once("close", () => {
			if (!closing.has(context)) stop();
		});
		return context;
	};
	const refuse = (): void => stop(new DemoPhiRefusedError());
	const watch = (context: BrowserContext) => watchForListed(context, job.phiSites, refuse);
	const closes = async (work: Promise<void>): Promise<boolean> => {
		const closed = await withTimeout(
			work.then(() => true, () => false),
			hooks.closeMs ?? CLOSE_MS,
			() => false,
		);
		if (!closed) console.log(`demo ${job.slug}: the browser did not close; it ends with this command`);
		return closed;
	};
	const close = (context: BrowserContext): Promise<boolean> => {
		closing.add(context);
		return closes(context.close());
	};
	const closeOrFail = async (context: BrowserContext): Promise<void> => {
		if (!(await close(context))) throw new Error(NOT_CLOSED_ERROR);
	};
	const freshPage = async (context: BrowserContext) => {
		const initial = context.pages()[0];
		const page = await context.newPage();
		const openedAt = Date.now();
		if (initial) await initial.close().catch(() => undefined);
		return { page, openedAt };
	};

	const run = async (): Promise<void> => {
		if (!hooks.list) throw new Error(DEMO_PHI_UNREADABLE);
		const steps = playbackSteps(job.script);
		const missing = unsetFillVariables(steps.map(({ step }) => step), process.env)[0];
		if (missing) throw new EnvRefusedError(missing);
		refusedPlan = phiPlanRefusal(job.script, job.phiSites);
		if (refusedPlan) throw new Error(refusedPlan);
		const launched = await (hooks.launch ?? openSession)(job);
		if (cancelled) {
			await launched.close().catch(() => undefined);
			return;
		}
		session = launched;

		const setup = job.script.setup;
		let state: StorageState | undefined;
		let tab: TabStorage | undefined;
		if (setup && !setup.includeInTour && setup.steps.length > 0) {
			const context = await open(false);
			const reached = watch(context);
			const { page } = await freshPage(context);
			await recordTour(
				page,
				{ startUrl: job.script.startUrl, steps: setup.steps },
				{
					env: process.env,
					overlays: false,
					hold: () => 0,
					pause,
					onMissingEnv: waitForPerson(timeoutMs),
					onSkippedStep: (index) =>
						console.log(`demo ${job.slug}: skipped setup step ${index + 1} after the sign-in`),
				},
			);
			const refuseListed = (): void => {
				if (reached()) throw new DemoPhiRefusedError();
			};
			refuseListed();
			state = await context.storageState({ indexedDB: true });
			tab = await page.evaluate(readTabStorage).catch(() => undefined);
			await closeOrFail(context);
			refuseListed();
		}

		const context = await open(true, state);
		const reached = watch(context);
		if (tab && tab.items.length > 0) await context.addInitScript(seedTabStorage, tab);
		const texts = steps.map(({ step }) => step.body);
		const clips = job.narration ? await narrate(job, context, texts, hooks) : undefined;
		const recorded = steps.map(({ step }) => step);
		const holds = clips ? narrationHolds(recorded, clips) : recorded.map((step) => holdFor(step, null));
		const { page: live, openedAt: recordingStart } = await freshPage(context);
		const watchPage = (): void => {
			if (reached() || listedUrl(live.url(), job.phiSites)) throw new DemoPhiRefusedError();
		};
		const result = await recordTour(live, job.script, {
			env: process.env,
			overlays: true,
			hold: (_, i) => holds[i] ?? 0,
			pause: async (ms) => {
				watchPage();
				await pause(ms);
				watchPage();
			},
			now: () => Date.now() - recordingStart,
		});
		watchPage();
		startOffsetMs = result.startMs;
		const video = live.video();
		await closeOrFail(context);
		watchPage();
		if (cancelled) return;
		const webm = video ? await video.path().catch(() => undefined) : undefined;
		if (!webm) throw new Error("no video was written: the browser could not record this run");

		const placed = clips
			? narrationClips(clips, result.offsets, canEncode(hooks.encode) ? result.startMs : 0)
			: [];
		if (placed.length > 0) {
			const wav = assembleNarrationWav(placed);
			writeFileAtomic(voiceFile, Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength), 0o600);
		}
		const mayKeep = (): boolean => {
			if (hooks.list) checkList();
			return listError === undefined;
		};
		if (!mayKeep()) return;
		try {
			finished = finishVideo(job, webm, placed.length > 0 ? voiceFile : undefined, result.startMs, hooks, mayKeep);
		} catch (error) {
			if (!mayKeep()) return;
			keepRaw = true;
			const voice = placed.length > 0 ? ` and the narration in ${voiceFile}` : "";
			throw new Error(`could not save the video: ${messageOf(error)}; the raw recording stays in ${recDir}${voice}`);
		}
	};

	const attempt = run().then(
		() => undefined,
		(error: unknown) => error,
	);
	const winner = await Promise.race([attempt, stopped]);
	clearTimeout(timer);
	clearInterval(watchList);
	if (listError !== undefined) end = { outcome: "error", error: listError };
	else if (winner === "stopped") end = { outcome: "stopped" };
	else if (winner !== undefined) {
		const error = winner;
		end = { outcome: "error", error: refusedPlan ?? hideListed(messageOf(error), job.phiSites) };
		if (error instanceof SetupRefusedError || error instanceof EnvRefusedError) {
			refusal = error.exitCode;
			console.error(error.message);
		} else console.log(`demo ${job.slug}: ${end.error}`);
	}

	for (const context of opened) if (!closing.has(context)) await close(context);
	if (session) await closes(session.close());
	if (!keepRaw) rmSync(recDir, { recursive: true, force: true });
	if (end.outcome !== "done" && !keepRaw) rmSync(voiceFile, { force: true });

	const result: DemoResult = {
		slug: job.slug,
		outcome: end.outcome,
		mode: "video",
		steps: job.script.steps.length,
		...(finished.video ? { video: finished.video } : {}),
		encoded: finished.encoded,
		audio: finished.audio,
		...(finished.video && startOffsetMs !== undefined ? { startOffsetMs } : {}),
		plan: job.planPath,
		startedAt,
		endedAt: new Date().toISOString(),
		...(end.error ? { error: end.error } : {}),
	};
	writeResult(result, job.dir);
	if (refusal !== undefined) return refusal;
	return end.outcome === "error" ? 1 : 0;
}

/** Plays a job. The list comes from the reader of the caller, and a list or a profile in the job is dropped. A list or a plan that cannot be read is the result of the run. */
export async function servePlayer(json: string, readList: () => PhiList): Promise<number> {
	const { profile: _ignored, ...argv } = JSON.parse(json) as PlayerArgv & { profile?: string };
	const startedAt = new Date().toISOString();
	let list: PhiList;
	let phiSites: readonly string[];
	let script: TourScript;
	try {
		list = readList();
		script = await loadScript(argv.planPath);
		phiSites = liveSites(list);
	} catch (cause) {
		const error = messageOf(cause);
		console.error(`demo ${argv.slug}: ${error}`);
		writeResult({ slug: argv.slug, outcome: "error", mode: "video", steps: 0, encoded: false, audio: "none", plan: argv.planPath, startedAt, endedAt: new Date().toISOString(), error }, argv.dir);
		return 1;
	}
	return runPlayer({ ...argv, script, phiSites }, { list });
}
