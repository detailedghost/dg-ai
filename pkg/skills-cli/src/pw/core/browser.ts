import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { wslChromiumArgs } from "@dg/common/node";
import type { Browser, BrowserContext, BrowserType } from "playwright-core";
import { MIN_BUN } from "./bun-version";
import { phiBlock } from "../../utils/phi-block";
import { sharedLogin } from "../../utils/phi-cookie";
import { downloadedChromium, markerPath } from "./downloaded";
import {
	browserOverride,
	findInstalledChromium,
	searchedLocations,
	windowsPrefixes,
} from "../../utils/find-browser";
import type { BrowserName, SessionRecord } from "./registry";
import { parseStorageState, visibleState } from "./states";
import { closeWindowsBrowser } from "./windows";
import { loadCompanion } from "../../install/companion";

export type LaunchSpec = Omit<SessionRecord, "pid" | "startedAt"> & {
	storageState?: string;
	executablePath?: string;
};

export type SystemChannel = "chrome" | "msedge";

export type LaunchPick =
	| { channel: SystemChannel }
	| { executablePath: string };

export type LaunchSeams = {
	override?(): string | null;
	system(channel: SystemChannel): boolean;
	installed?(): string | null;
	downloaded(): string | null;
};

export class BrowserMissingError extends Error {
	readonly exitCode = 3;

	constructor(tried: string[] = triedLocations()) {
		super(
			[
				"No Chromium-family browser found. Tried:",
				...tried.map((location) => `  ${location}`),
				"Set DG_BROWSER to a browser executable path, or ask the user, then run: dg pw install-browser (downloads about 150 MB)",
			].join("\n"),
		);
	}
}

const CHANNEL_PATHS: Record<
	SystemChannel,
	Partial<Record<NodeJS.Platform, string>>
> = {
	chrome: {
		linux: "/opt/google/chrome/chrome",
		darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		win32: "\\Google\\Chrome\\Application\\chrome.exe",
	},
	msedge: {
		linux: "/opt/microsoft/msedge/msedge",
		darwin: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		win32: "\\Microsoft\\Edge\\Application\\msedge.exe",
	},
};

function channelExecutables(channel: SystemChannel): string[] {
	const location = CHANNEL_PATHS[channel][process.platform];
	if (!location) return [];
	if (process.platform !== "win32") return [location];
	return windowsPrefixes().map((prefix) => path.join(prefix, location));
}

function triedLocations(): string[] {
	return [
		"DG_BROWSER (unset)",
		...channelExecutables("chrome").map((file) => `Chrome: ${file}`),
		...channelExecutables("msedge").map((file) => `Edge: ${file}`),
		...searchedLocations(),
		`install-browser download: ${markerPath()}`,
	];
}

export function systemBrowserPresent(
	channel: SystemChannel,
	exists: (file: string) => boolean = existsSync,
): boolean {
	return channelExecutables(channel).some((file) => exists(file));
}

const DEFAULT_SEAMS: LaunchSeams = {
	override: () => browserOverride(),
	system: systemBrowserPresent,
	installed: () => findInstalledChromium(),
	downloaded: () => downloadedChromium()?.executablePath ?? null,
};

/** A Chromium-family executable to launch without a Chrome or Edge channel. */
export function chromiumExecutable(
	seams: Omit<LaunchSeams, "system"> = DEFAULT_SEAMS,
): string | null {
	return seams.override?.() ?? seams.installed?.() ?? seams.downloaded();
}

export function pickLaunch(seams: LaunchSeams = DEFAULT_SEAMS): LaunchPick {
	const override = seams.override?.();
	if (override) return { executablePath: override };
	for (const channel of ["chrome", "msedge"] as const)
		if (seams.system(channel)) return { channel };
	const executablePath = seams.installed?.() ?? seams.downloaded();
	if (executablePath) return { executablePath };
	throw new BrowserMissingError();
}

export type BrowserHandle = {
	context: BrowserContext;
	closed: Promise<void>;
	close(): Promise<void>;
	/** True when the start took a shared login of a listed site out of the profile or the saved state. */
	loginWithheld?: boolean;
};

const ACTION_TIMEOUT_MS = 5_000;
const NAVIGATION_TIMEOUT_MS = 60_000;
const CDP_CONNECT_TIMEOUT_MS = 15_000;

async function engine(
	browser: BrowserName,
): Promise<{ type: BrowserType; channel?: string }> {
	const { chromium, firefox, webkit } = await loadCompanion("pw");
	switch (browser) {
		case "chrome":
		case "msedge":
			return { type: chromium, channel: browser };
		case "chromium":
			return { type: chromium };
		case "firefox":
			return { type: firefox };
		case "webkit":
			return { type: webkit };
	}
}

function finish(
	context: BrowserContext,
	closed: Promise<void>,
	close: () => Promise<void>,
): BrowserHandle {
	context.setDefaultTimeout(ACTION_TIMEOUT_MS);
	context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
	return { context, closed, close };
}

export async function requestBrowserClose(browser: Browser): Promise<void> {
	const session = await browser.newBrowserCDPSession().catch(() => undefined);
	await session?.send("Browser.close").catch(() => undefined);
}

async function connectCdp(spec: LaunchSpec): Promise<BrowserHandle> {
	if (!spec.cdpUrl) throw new Error("CDP session needs a cdpUrl");
	const { chromium } = await loadCompanion("pw");
	const browser = await chromium
		.connectOverCDP(spec.cdpUrl, { timeout: CDP_CONNECT_TIMEOUT_MS })
		.catch((error: unknown) => {
			if (Bun.semver.order(Bun.version, MIN_BUN) >= 0) throw error;
			const detail =
				error instanceof Error ? error.message.split("\n")[0] : String(error);
			throw new Error(
				`${detail}\nBun ${Bun.version} cannot finish a CDP WebSocket upgrade. Use Bun ${MIN_BUN} or newer.`,
			);
		});
	const context = browser.contexts()[0] ?? (await browser.newContext());
	if (context.pages().length === 0) await context.newPage();
	const closed = new Promise<void>((resolve) =>
		browser.once("disconnected", () => resolve()),
	);

	const close = async (): Promise<void> => {
		if (spec.winPid === undefined || !spec.profileDir) return browser.close();
		await requestBrowserClose(browser);
		const exit = await closeWindowsBrowser(spec.profileDir);
		if (exit.forced > 0)
			console.error(
				`Windows browser ignored Browser.close; force-stopped ${exit.forced} process(es)`,
			);
		if (exit.remaining > 0)
			throw new Error(
				`${exit.remaining} Windows browser process(es) still use ${spec.profileDir}`,
			);
	};
	return finish(context, closed, close);
}

export const NO_BLOCK_ENGINE_ERROR =
	"dg's own Firefox and WebKit browsers cannot block the sites in [pw] phi_sites. Use Chromium, Chrome or Edge.";

export const blocksSites = (browser: BrowserName): boolean =>
	browser === "chrome" || browser === "chromium" || browser === "msedge";

/** The saved state without what belongs to a listed site, and if that took out a shared login. */
function readSeed(file: string, sites: readonly string[]) {
	const saved = parseStorageState(readFileSync(file, "utf8"), file);
	const { cookies = [], origins = [] } = visibleState(saved, sites);
	return {
		state: { cookies, origins: origins.map((stored) => ({ ...stored, localStorage: stored.localStorage ?? [] })) },
		loginWithheld: (saved.cookies ?? []).some((cookie) => cookie.domain !== undefined && sharedLogin(cookie, sites)),
	};
}

export async function start(
	spec: LaunchSpec,
	sites: readonly string[],
): Promise<BrowserHandle> {
	if (spec.mode === "cdp") return connectCdp(spec);
	if (sites.length > 0 && !blocksSites(spec.browser))
		throw new Error(NO_BLOCK_ENGINE_ERROR);
	const { type, channel } = await engine(spec.browser);
	const chromiumBased = blocksSites(spec.browser);
	const block = phiBlock(sites);
	const launchOptions = {
		headless: spec.headless,
		...(channel ? { channel } : {}),
		...(spec.executablePath ? { executablePath: spec.executablePath } : {}),
		...(chromiumBased
			? { args: [...wslChromiumArgs(), ...block.args], env: block.env }
			: {}),
	};
	const viewport = spec.headless ? {} : { viewport: null };

	let context: BrowserContext;
	let closeBrowser: () => Promise<void>;
	let loginWithheld = false;
	if (spec.profileDir) {
		const { freshCache } = await import("../../utils/stored-pages");
		const { forgetSharedLogins } = await import("../../utils/stored-logins");
		const { holdProfile } = await import("../../utils/profile-lock");
		const releaseProfile = await holdProfile(spec.profileDir);
		const cache = freshCache(chromiumBased ? sites : []);
		const letGo = async (): Promise<void> => {
			cache.remove();
			await releaseProfile();
		};
		try {
			loginWithheld = chromiumBased && forgetSharedLogins(spec.profileDir, sites);
			context = await type.launchPersistentContext(spec.profileDir, {
				...launchOptions,
				...(chromiumBased ? { args: [...wslChromiumArgs(), ...block.args, ...cache.args] } : {}),
				...viewport,
			});
		} catch (error) {
			await letGo();
			throw error;
		}
		closeBrowser = () => context.close().finally(letGo);
	} else {
		const seed = spec.storageState ? readSeed(spec.storageState, sites) : undefined;
		loginWithheld = seed?.loginWithheld ?? false;
		const browser = await type.launch(launchOptions);
		try {
			context = await browser.newContext({
				...viewport,
				...(seed ? { storageState: seed.state } : {}),
			});
			await context.newPage();
		} catch (error) {
			await browser.close().catch(() => undefined);
			throw error;
		}
		closeBrowser = () => browser.close();
	}

	const closed = new Promise<void>((resolve) =>
		context.once("close", () => resolve()),
	);
	return { ...finish(context, closed, closeBrowser), loginWithheld };
}
