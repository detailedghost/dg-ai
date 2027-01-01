import { isBrowserPage, PHI_RULES_MAX_BYTES, phiHostListed, phiHostRules, phiListedHosts, phiPageAddress, phiRulesTooLong, phiSpellings } from "@dg/common";
import type { TourScript } from "@dg/common";

const PROXY_VARIABLES = new Set(["http_proxy", "https_proxy", "all_proxy", "ftp_proxy", "socks_server", "auto_proxy"]);

const CANARY_ENDINGS = [".invalid", ".test", ".example", ""];

/** The name that proves the flag: a reserved one that no entry of the list covers, because a listed name gets no answer. */
export function canaryHost(sites: readonly string[]): string {
	for (const ending of CANARY_ENDINGS)
		for (let count = 0; count <= sites.length; count++) {
			const name = `dg-flag-canary${count || ""}${ending}`;
			if (!phiHostListed(name, sites)) return name;
		}
	throw new Error("[pw] phi_sites leaves no name free that can prove the block.");
}

/** The parent domains whose hosts stay closed while a listed site is open, with the open listed sites and the single hosts that the person said Yes for. */
export type SisterBlock = { parents: readonly string[]; openSites: readonly string[]; openHosts: readonly string[] };

const NO_SISTERS: SisterBlock = { parents: [], openSites: [], openHosts: [] };
const under = (host: string, parent: string): boolean => host === parent || host.endsWith(`.${parent}`);
const plainHost = (host: string): string => host.toLowerCase().replace(/\.+$/, "");

/** The parent domains as site keys, for the code that takes a site list. */
export const parentSites = ({ parents }: SisterBlock): string[] => parents.map((parent) => `https://${parent}`);

export function sisterHostBlocked(host: string, { parents, openSites, openHosts }: SisterBlock): boolean {
	const name = plainHost(host);
	return parents.some((parent) => under(name, parent)) && !phiHostListed(name, openSites) && !openHosts.includes(name);
}

/** The origin of an address on a closed sister host, or undefined. */
export function sisterOrigin(address: string, block: SisterBlock | undefined): string | undefined {
	if (!block || block.parents.length === 0) return undefined;
	try {
		const { hostname, origin, protocol, host } = new URL(phiPageAddress(address));
		if (!sisterHostBlocked(hostname, block)) return undefined;
		return origin === "null" ? `${protocol}//${host}` : origin;
	} catch {
		return undefined;
	}
}

/** An EXCLUDE rule wins over every MAP rule, so a host that a listed site still blocks never gets one, and a subdomain wildcard never spans a blocked listed host. */
function sisterRules(sites: readonly string[], block: SisterBlock): string[] {
	const exclude = (host: string): string[] => phiSpellings(host).map((form) => `EXCLUDE ${form}`);
	const blocked = phiListedHosts(sites);
	const open = [
		...phiListedHosts(block.openSites).flatMap((host) => (phiHostListed(host, sites) ? [] : [...exclude(host), ...(blocked.some((other) => under(other, host)) ? [] : exclude(`*.${host}`))])),
		...block.openHosts.flatMap((host) => (phiHostListed(host, sites) ? [] : exclude(host))),
	];
	return block.parents.length === 0 ? [] : [...phiHostRules(parentSites(block)), ...open];
}

export type PhiBlock = { sites: readonly string[]; args: string[]; env: Record<string, string> };

export const LIST_CHANGED_ERROR =
	"A host joined [pw] phi_sites while this recording ran, and this browser has no block for it, so the recording stopped and no video was kept. Next: start the recording again.";

export function phiLaunchArgs(sites: readonly string[], sisters: SisterBlock = NO_SISTERS): string[] {
	const tooLong = phiRulesTooLong(sites);
	if (tooLong) throw new Error(`[pw] phi_sites ${tooLong}. Next: shorten the list in config.toml.`);
	const rules = [...phiHostRules(sites), ...sisterRules(sites, sisters)];
	if (rules.join(",").length > PHI_RULES_MAX_BYTES) throw new Error("[pw] phi_sites and the sites that share a login with an allowed one need more browser rules than one launch flag holds. Next: shorten the list in config.toml.");
	return rules.length > 0 ? [`--host-resolver-rules=${[...rules, `MAP ${canaryHost([...sites, ...parentSites(sisters)])} 127.0.0.1:1`].join(",")}`] : [];
}

const hasProxy = (env: NodeJS.ProcessEnv): boolean =>
	Object.entries(env).some(([name, value]) => Boolean(value) && PROXY_VARIABLES.has(name.toLowerCase()));

/** The environment for a browser that dg starts: a proxy from the environment skips every listed host, so the name block sees it. */
export function phiLaunchEnv(sites: readonly string[], env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	if (sites.length === 0 || !hasProxy(env)) return env;
	const skipped = phiListedHosts(sites).flatMap((host) => {
		const forms = phiSpellings(host);
		return isAddress(host) ? forms : forms.flatMap((form) => [form, `.${form}`]);
	});
	const existing = [env["no_proxy"], env["NO_PROXY"]].filter(Boolean);
	const merged = [...existing, ...skipped, canaryHost(sites)].join(",");
	return { ...env, no_proxy: merged, NO_PROXY: merged };
}

export function phiBlock(sites: readonly string[], env: NodeJS.ProcessEnv = process.env, sisters: SisterBlock = NO_SISTERS): PhiBlock {
	const launchEnv = Object.entries(phiLaunchEnv([...sites, ...parentSites(sisters)], env)).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]));
	return { sites, args: phiLaunchArgs(sites, sisters), env: Object.fromEntries(launchEnv) };
}

export const isAddress = (host: string): boolean => host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host);

/** The refusal for a tour whose start address or navigate step is on a listed host or is a page of the browser itself, or undefined. A step resolves against the address before it, as the recorder does. */
export function phiPlanRefusal(script: Pick<TourScript, "startUrl" | "steps" | "setup">, sites: readonly string[]): string | undefined {
	if (sites.length === 0) return undefined;
	const steps = [...(script.setup?.steps ?? []), ...script.steps];
	const addresses = [script.startUrl, ...steps.flatMap((step) => (step.navigate ? [step.navigate] : []))];
	let base = script.startUrl;
	for (const address of addresses) {
		let target: URL;
		try {
			target = new URL(address, base);
		} catch {
			return "The plan holds an address that dg cannot read, so the demo browser does not open it while [pw] phi_sites is not empty.";
		}
		base = target.href;
		if (isBrowserPage(target.href)) return "The plan opens a page of the browser itself, so the demo browser does not open it while [pw] phi_sites is not empty.";
		let origin: string | undefined;
		try {
			const inner = new URL(phiPageAddress(target.href));
			if (phiHostListed(inner.hostname, sites)) origin = inner.origin;
		} catch {}
		if (origin) return `${origin} is listed in [pw] phi_sites, so the demo browser does not open it.`;
	}
	return undefined;
}
