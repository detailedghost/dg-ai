import { phiHostListed, phiListedHosts, phiSpellings } from "@dg/common";
import type { BrowserContext, Request } from "playwright-core";
import { CANARY_HOST, isAddress, parentSites, sisterHostBlocked, type SisterBlock } from "./phi-block";

const PROBE_TIMEOUT_MS = 8_000;
const PROBE_BATCH = 32;
const NAME_BLOCKED = "net::ERR_NAME_NOT_RESOLVED";

export const PROXY_BLOCK_ERROR = (hosts: readonly string[]): string =>
	`dg could not prove that this browser stays off the sites in [pw] phi_sites (${hosts.join(", ")}): a request to a name below them was not stopped by the browser's name block. A proxy that the browser takes from the system, a PAC file or another setting is the likely cause. dg bypasses a proxy from the environment ($http_proxy and similar) for listed hosts and checks the result; it cannot bypass any other proxy. Next: use a network with no such proxy, or use pw --ext.`;

export const FLAG_MISSING_ERROR = `dg could not prove that this browser applied the name block for the sites in [pw] phi_sites: a name that the block maps to a closed local port still gave a name error, so the browser ran without the --host-resolver-rules flag or ignored it. Next: start the browser through dg without a wrapper in $DG_BROWSER, or use pw --ext.`;

const EXACT_PORT = 5;

const probeNames = (host: string, nonce: string): { name: string; port: string; path: string }[] =>
	isAddress(host)
		? phiSpellings(host).map((name) => ({ name, port: `:${EXACT_PORT}`, path: "/" }))
		: phiSpellings(host).flatMap((form) => [
				{ name: `dg-probe-${nonce}.${form}`, port: "", path: "/" },
				{ name: form, port: `:${EXACT_PORT}`, path: `/dg-probe-${nonce}` },
			]);

const firstAddress = (request: Request): string => {
	let first = request;
	for (let next = first.redirectedFrom(); next; next = first.redirectedFrom()) first = next;
	return first.url();
};

export type ProbeTarget = { host: string; url: string };

/** The addresses to load: a nonce name below each listed host, the exact host on port 5 (a port that Chromium allows and no web server uses, so a proxy that takes it asks for a closed port and never for a page), and the flag canary. */
export function probeTargets(sites: readonly string[], nonce: string): { targets: ProbeTarget[]; canary: string } {
	const targets = phiListedHosts(sites).flatMap((host) =>
		probeNames(host, nonce).flatMap(({ name, port, path }) => (["http", "https"] as const).map((scheme) => ({ host, url: `${scheme}://${name}${port}${path}` }))),
	);
	return { targets, canary: `http://${CANARY_HOST}/` };
}

/** Throws when the canary ended in a name error (no flag) or a probe of a listed host did not (a proxy or a PAC file took it). */
export function probeVerdict(sites: readonly string[], nonce: string, errors: ReadonlyMap<string, string>, open: (url: string) => boolean = () => false): void {
	const { targets, canary } = probeTargets(sites, nonce);
	if (errors.get(canary) === NAME_BLOCKED) throw new Error(FLAG_MISSING_ERROR);
	const unproven = [...new Set(targets.filter((target) => !open(target.url) && errors.get(target.url) !== NAME_BLOCKED).map((target) => target.host))];
	if (unproven.length > 0) throw new Error(PROXY_BLOCK_ERROR(unproven));
}

export const probeUrls = (sites: readonly string[], nonce: string): string[] => {
	const { targets, canary } = probeTargets(sites, nonce);
	return [canary, ...targets.map((target) => target.url)];
};

export const PROBE_BATCH_SIZE = PROBE_BATCH;
export const PROBE_WAIT_MS = PROBE_TIMEOUT_MS;
export const PROBE_FETCH = (urls: string[]): Promise<unknown> =>
	Promise.all(urls.map((url) => fetch(url, { mode: "no-cors", credentials: "omit", cache: "no-store" }).then(() => undefined, () => undefined)));

/** Loads names that the block must stop, with no credentials, and requires a name error for each, so a proxy or a setting that skips the flag, or a browser that ignores the flag, fails the start. */
export async function proveBlock(context: BrowserContext, listed: readonly string[], sisters?: SisterBlock): Promise<void> {
	const sites = [...listed, ...(sisters ? parentSites(sisters) : [])];
	if (phiListedHosts(sites).length === 0) return;
	const open = (url: string): boolean => {
		const { hostname } = new URL(url);
		return sisters !== undefined && hostname !== CANARY_HOST && !phiHostListed(hostname, listed) && !sisterHostBlocked(hostname, sisters);
	};
	const nonce = Math.random().toString(36).slice(2, 8);
	const urls = probeUrls(sites, nonce).filter((url) => !open(url));
	const page = await context.newPage();
	const errors = new Map<string, string>();
	page.on("requestfailed", (request) => errors.set(firstAddress(request), request.failure()?.errorText ?? ""));
	try {
		await page.goto("about:blank");
		for (let at = 0; at < urls.length; at += PROBE_BATCH) {
			await Promise.race([
				page.evaluate(PROBE_FETCH, urls.slice(at, at + PROBE_BATCH)),
				new Promise<void>((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS)),
			]);
		}
	} finally {
		await page.close().catch(() => undefined);
	}
	probeVerdict(sites, nonce, errors, open);
}
