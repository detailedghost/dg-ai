import { phiHostsMissing } from "@dg/common";
import { collectLayout, PROTOTYPE_CHROME_SELECTOR, settleAnimations } from "../layout/fingerprint";
import { addressText, hidingListed, phiOrigin } from "../pw/core/phi";
import { phiBlock } from "../utils/phi-block";
import { proveBlock } from "../utils/phi-probe";
import { readPhiSites } from "../utils/phi-config";
import { load as loadState, type StorageState, visibleState } from "../pw/core/states";
import { resolveBrowserBinary, sandboxDisabled } from "../utils/cdp-harness";
import {
	menuIsOpen,
	pageMarkedScrolled,
	StaleListError,
	withCaptureQuery,
	type Capturer,
	type CaptureRequest,
	type CaptureShot,
} from "./capture-model";
import { isLoopbackHost, isLoopbackUrl } from "./urls";
import { loadCompanion } from "../install/companion";

function isLoopbackOrigin(origin: string): boolean {
	return URL.canParse(origin) && isLoopbackUrl(new URL(origin));
}

/** The loopback-only part of a saved state, in the shape newContext takes. */
export function loopbackStorageState(state: StorageState, sites: readonly string[]) {
	const saved = visibleState(state, sites);
	return {
		cookies: (saved.cookies ?? []).filter((cookie) => isLoopbackHost(cookie.domain ?? "")),
		origins: (saved.origins ?? [])
			.filter((origin) => isLoopbackOrigin(origin.origin))
			.map((origin) => ({ origin: origin.origin, localStorage: origin.localStorage ?? [] })),
	};
}

const STABLE_BROWSERS = ["google-chrome", "google-chrome-stable"];

/** Prefer the CDP harness browsers, then Chrome stable, which can screenshot without an extension. */
export function resolveVerifyBrowser(): string {
	try {
		return resolveBrowserBinary();
	} catch {
		for (const name of STABLE_BROWSERS) {
			const found = Bun.which(name);
			if (found) return found;
		}
		throw new Error(
			"verify capture needs a Chromium-family browser on PATH, or pass --engine=http. Set DG_VERIFY_BROWSER to a binary.",
		);
	}
}

/** True when a screenshot browser is on PATH. Missing browsers skip, they do not fail. */
export function verifyBrowserAvailable(): boolean {
	try {
		resolveVerifyBrowser();
		return true;
	} catch {
		return false;
	}
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Launch playwright-core against a local Chromium and screenshot one viewport at a time. */
export async function openPlaywrightCapturer(options?: {
	noSandbox?: boolean;
	executablePath?: string;
}): Promise<Capturer> {
	const { chromium } = await loadCompanion("pw");
	const executablePath = options?.executablePath ?? resolveVerifyBrowser();
	const noSandbox = options?.noSandbox ?? sandboxDisabled();
	const block = phiBlock(readPhiSites());
	const browser = await chromium.launch({
		executablePath,
		headless: true,
		args: [
			"--disable-dev-shm-usage",
			...(noSandbox ? ["--no-sandbox", "--disable-gpu"] : []),
			...block.args,
		],
		env: block.env,
	});
	try {
		const probe = await browser.newContext();
		try {
			await proveBlock(probe, block.sites);
		} finally {
			await probe.close().catch(() => undefined);
		}
	} catch (error) {
		await browser.close().catch(() => undefined);
		throw error;
	}
	const listKept = (): boolean => {
		try {
			return !phiHostsMissing(block.sites, readPhiSites());
		} catch {
			return false;
		}
	};
	const checkList = (): void => {
		if (!listKept()) throw new StaleListError();
	};
	const shoot = async (request: CaptureRequest): Promise<CaptureShot> => {
		checkList();
		const saved = request.stateName ? loadState(request.stateName) : undefined;
		const context = await browser.newContext({
			...(saved ? { storageState: loopbackStorageState(saved, block.sites) } : {}),
			viewport: { width: request.width, height: request.height },
			deviceScaleFactor: 1,
			colorScheme: request.theme,
			extraHTTPHeaders: request.headers,
			ignoreHTTPSErrors: true,
		});
		try {
			if (request.cookies.length > 0) {
				const pageUrl = new URL(request.url);
				await context.addCookies(
					request.cookies.map((cookie) => ({
						name: cookie.name,
						value: cookie.value,
						url: `${pageUrl.protocol}//${pageUrl.host}`,
					})),
				);
			}
			const refused: string[] = [];
			await context.route("**/*", async (route) => {
				const url = route.request().url();
				if (!listKept()) return route.abort("blockedbyclient");
				if (!isLoopbackUrl(new URL(url)) || phiOrigin(url, block.sites)) {
					refused.push(addressText(url, block.sites));
					return route.abort("blockedbyclient");
				}
				if (!route.request().isNavigationRequest()) return route.continue();
				const response = await route.fetch({ maxRedirects: 0 }).catch(() => undefined);
				if (!response) return route.abort("connectionfailed");
				const location = REDIRECTS.has(response.status()) ? response.headers().location : undefined;
				if (location && (!isLoopbackUrl(new URL(location, url)) || phiOrigin(new URL(location, url).href, block.sites))) {
					refused.push(addressText(new URL(location, url).href, block.sites));
					return route.abort("blockedbyclient");
				}
				return route.fulfill({ response });
			});
			await context.routeWebSocket(/.*/, (socket) => {
				if (listKept() && isLoopbackOrigin(socket.url().replace(/^ws/, "http"))) socket.connectToServer();
				else socket.close();
			});
			const page = await context.newPage();
			if (request.signIn) {
				const signInPath = new URL(request.signIn).pathname;
				await page.goto(request.signIn, { waitUntil: "commit", timeout: 10_000 }).catch(() => {
					throw new Error("verify sign-in page did not load");
				});
				await page
					.waitForURL((url) => url.pathname !== signInPath, { waitUntil: "load", timeout: 10_000 })
					.catch(() => {
						throw new Error("verify sign-in page did not redirect");
					});
				if (!isLoopbackUrl(new URL(page.url()))) throw new Error("verify sign-in left the machine");
				refused.length = 0;
			}
			const target = withCaptureQuery(request.url, request.theme, request.state);
			const response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 10_000 }).catch((error) => {
				if (refused.length > 0) throw new Error(`verify refused a request to ${refused[0]}`);
				throw error;
			});
			if (!isLoopbackUrl(new URL(page.url()))) throw new Error(`verify refused a navigation to ${page.url()}`);
			if (response && !response.ok()) throw new Error(`verify capture HTTP ${response.status()} for ${page.url()}`);
			let menuFound = false;
			if (request.state === "scrolled")
				await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
			if (request.state === "menu") {
				const control = page.locator(request.menuSelector).first();
				if (await control.isVisible()) {
					await control.click();
					menuFound = true;
				}
			}
			if (request.fingerprintRoot) {
				await page.waitForSelector(request.fingerprintRoot, { state: "attached", timeout: 5_000 }).catch(() => undefined);
				await page.evaluate(() => document.fonts.ready).catch(() => undefined);
				await page.evaluate(settleAnimations, { root: request.fingerprintRoot, timeoutMs: 2_000 }).catch(() => undefined);
			}
			const fingerprint = request.fingerprintRoot
				? await page.evaluate(collectLayout, {
						root: request.fingerprintRoot,
						chrome: PROTOTYPE_CHROME_SELECTOR,
					})
				: undefined;
			const png = new Uint8Array(await page.screenshot({ type: "png", fullPage: false }));
			const html = await page.content();
			const scrollY = await page.evaluate(() => window.scrollY);
			checkList();
			return {
				png,
				html,
				finalUrl: page.url(),
				menuFound: request.state === "menu" && (menuFound || menuIsOpen(html)),
				scrolled: request.state === "scrolled" && (scrollY > 0 || pageMarkedScrolled(html)),
				engine: "playwright",
				...(fingerprint ? { fingerprint } : {}),
			};
		} finally {
			try {
				await context.close();
			} finally {
				checkList();
			}
		}
	};
	return {
		async shot(request) {
			let stale: StaleListError | undefined;
			try {
				return await hidingListed(block.sites, () =>
					shoot(request).catch((error) => {
						if (error instanceof StaleListError) stale = error;
						throw error;
					}),
				);
			} catch (error) {
				throw stale ?? error;
			}
		},
		async close() {
			await browser.close();
		},
	};
}
