import { isBrowserPage, phiHostListed, phiHostRules, phiListedHosts, phiPageAddress, phiRulesTooLong, phiSpellings } from "@dg/common";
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

export type PhiBlock = { sites: readonly string[]; args: string[]; env: Record<string, string> };

export const LIST_CHANGED_ERROR =
	"A host joined [pw] phi_sites while this recording ran, and this browser has no block for it, so the recording stopped and no video was kept. Next: start the recording again.";

export function phiLaunchArgs(sites: readonly string[]): string[] {
	const tooLong = phiRulesTooLong(sites);
	if (tooLong) throw new Error(`The browser did not start: [pw] phi_sites ${tooLong}. Next: the person makes the list in config.toml shorter.`);
	const rules = phiHostRules(sites);
	return rules.length > 0 ? [`--host-resolver-rules=${[...rules, `MAP ${canaryHost(sites)} 127.0.0.1:1`].join(",")}`] : [];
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

export function phiBlock(sites: readonly string[], env: NodeJS.ProcessEnv = process.env): PhiBlock {
	const launchEnv = Object.entries(phiLaunchEnv(sites, env)).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]));
	return { sites, args: phiLaunchArgs(sites), env: Object.fromEntries(launchEnv) };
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
