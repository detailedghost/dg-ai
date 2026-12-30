import { phiHostListed, phiListedHosts, phiSpellings } from "@dg/common";
import type { BrowserContext, Request } from "playwright-core";
import { canaryHost, isAddress, parentSites, sisterHostBlocked, type SisterBlock } from "./phi-block";

export const PROBE_TIMEOUT_MS = 10_000;
const PROBE_BATCH = 32;
const NAME_BLOCKED = "net::ERR_NAME_NOT_RESOLVED";
const PORT_CLOSED = "net::ERR_CONNECTION_REFUSED";

export const PROXY_BLOCK_ERROR = (hosts: readonly string[]): string =>
	`dg could not prove that this browser stays off the sites in [pw] phi_sites (${hosts.join(", ")}): a request to a name below them was not stopped by the browser's name block. A proxy that the browser takes from the system, a PAC file or another setting is the likely cause. dg bypasses a proxy from the environment ($http_proxy and similar) for listed hosts and checks the result; it cannot bypass any other proxy. Next: use a network with no such proxy, or use pw --ext.`;

export const FLAG_MISSING_ERROR = `dg could not prove that this browser applied the name block for the sites in [pw] phi_sites: a name that the block maps to a closed local port did not meet that port, so the browser may have run without the --host-resolver-rules flag or ignored it. Next: start the browser through dg without a wrapper in $DG_BROWSER, or use pw --ext.`;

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

/** True for the upgrade to https that the browser makes itself for a site with HSTS. It asks no server, so it has no server address. Another redirect is the answer of a proxy. */
export const isOwnUpgrade = (from: string, to: string, server: string | undefined): boolean => !server && from.startsWith("http:") && to === from.replace("http:", "https:");

export const ANSWERED = "answered by a server";
const UNKNOWN_SERVER = { ipAddress: "unknown", port: 0 };

export type ProbeTarget = { host: string; url: string };

/** The addresses to load: a nonce name below each listed host, the exact host on port 5 (a port that Chromium allows and no web server uses, so a proxy that takes it asks for a closed port and never for a page), and the flag canary. */
export function probeTargets(sites: readonly string[], nonce: string): { targets: ProbeTarget[]; canary: string } {
	const targets = phiListedHosts(sites).flatMap((host) =>
		probeNames(host, nonce).flatMap(({ name, port, path }) => (["http", "https"] as const).map((scheme) => ({ host, url: `${scheme}://${name}${port}${path}` }))),
	);
	return { targets, canary: `http://${canaryHost(sites)}/` };
}

/** Throws when a probe of a listed host did not end in a name error (a proxy or a PAC file took it), or when the canary did not meet the closed port that the flag maps it to (no flag, or no proof of it). */
export function probeVerdict(sites: readonly string[], nonce: string, errors: ReadonlyMap<string, string>, open: (url: string) => boolean = () => false): void {
	const { targets, canary } = probeTargets(sites, nonce);
	if (errors.get(canary) === NAME_BLOCKED) throw new Error(FLAG_MISSING_ERROR);
	const unproven = [...new Set(targets.filter((target) => !open(target.url) && errors.get(target.url) !== NAME_BLOCKED).map((target) => target.host))];
	if (unproven.length > 0) throw new Error(PROXY_BLOCK_ERROR(unproven));
	if (errors.get(canary) !== PORT_CLOSED) throw new Error(FLAG_MISSING_ERROR);
}

export const probeUrls = (sites: readonly string[], nonce: string): string[] => {
	const { targets, canary } = probeTargets(sites, nonce);
	return [canary, ...targets.map((target) => target.url)];
};

export const PROBE_BATCH_SIZE = PROBE_BATCH;
export const PROBE_FETCH = (urls: string[]): Promise<unknown> =>
	Promise.all(urls.map((url) => fetch(url, { mode: "no-cors", credentials: "omit", cache: "no-store" }).then(() => undefined, () => undefined)));

/** Loads the addresses in batches and stops when `waitMs` for all of them is over; the verdict then fails, because the rest has no answer. */
export async function runProbes(urls: readonly string[], load: (batch: string[]) => Promise<unknown>, waitMs = PROBE_TIMEOUT_MS): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<true>((resolve) => (timer = setTimeout(() => resolve(true), waitMs)));
	try {
		for (let at = 0; at < urls.length; at += PROBE_BATCH)
			if (await Promise.race([load(urls.slice(at, at + PROBE_BATCH)).then(() => false), late])) return;
	} finally {
		clearTimeout(timer);
	}
}

/** Loads names that the block must stop, with no credentials, and requires a name error for each, so a proxy or a setting that skips the flag, or a browser that ignores the flag, fails the start. */
export async function proveBlock(context: BrowserContext, listed: readonly string[], sisters?: SisterBlock): Promise<void> {
	const sites = [...listed, ...(sisters ? parentSites(sisters) : [])];
	if (phiListedHosts(sites).length === 0) return;
	const canary = canaryHost(sites);
	const open = (url: string): boolean => {
		const { hostname } = new URL(url);
		return sisters !== undefined && hostname !== canary && !phiHostListed(hostname, listed) && !sisterHostBlocked(hostname, sisters);
	};
	const nonce = Math.random().toString(36).slice(2, 8);
	const urls = probeUrls(sites, nonce).filter((url) => !open(url));
	const page = await context.newPage();
	const errors = new Map<string, string>();
	const answered = new Set<string>();
	const redirects: Promise<void>[] = [];
	const checkRedirect = async (request: Request, from: Request): Promise<void> => {
		const server = await from.response().then((response) => response?.serverAddr()).catch(() => UNKNOWN_SERVER);
		if (!isOwnUpgrade(from.url(), request.url(), server?.ipAddress)) answered.add(firstAddress(request));
	};
	page.on("request", (request) => {
		const from = request.redirectedFrom();
		if (from) redirects.push(checkRedirect(request, from));
	});
	page.on("requestfailed", (request) => errors.set(firstAddress(request), request.failure()?.errorText ?? ""));
	try {
		await page.goto("about:blank");
		await runProbes(urls, async (batch) => {
			await page.evaluate(PROBE_FETCH, batch);
			await Promise.all(redirects);
		});
	} finally {
		await page.close().catch(() => undefined);
	}
	for (const url of answered) errors.set(url, ANSWERED);
	probeVerdict(sites, nonce, errors, open);
}
