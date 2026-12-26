import { isPhiSite, type TourScript } from "@dg/common";
import { readDgToml } from "@dg/common/node";

export const DEMO_PHI_UNREADABLE =
	"demo: config.toml could not be read, so dg cannot tell which sites are PHI. Fix config.toml, then run the command again.";

export class DemoPhiRefusedError extends Error {
	constructor(url: string) {
		super(
			`demo: ${origin(url)} is listed in [pw] phi_sites in config.toml; a recording of it is refused. Local mode has no PHI allowance. Record with --ext, where the person can allow it in the extension popup.`,
		);
	}
}

function origin(url: string): string {
	try {
		return new URL(url).origin;
	} catch {
		return "that site";
	}
}

export const configuredPhiSites = (): readonly string[] => readDgToml(process.env).pw.phi_sites;

export function listedUrl(url: string | undefined, sites: readonly string[]): boolean {
	if (!url || sites.length === 0) return false;
	try {
		return isPhiSite(url, sites);
	} catch {
		return false;
	}
}

/** The first address of the plan, its steps or its setup that is on a listed site. */
export function listedInPlan(script: TourScript, sites: readonly string[]): string | undefined {
	const urls = [script.startUrl, ...script.steps.map((step) => step.navigate), ...(script.setup?.steps ?? []).map((step) => step.navigate)];
	return urls.find((url): url is string => listedUrl(url, sites));
}
