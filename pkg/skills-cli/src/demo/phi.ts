import { phiHostListed, phiPageAddress, type TourScript } from "@dg/common";

export const DEMO_PHI_UNREADABLE =
	"demo: config.toml could not be read, so dg cannot tell which sites are PHI. Fix config.toml, then run the command again.";

export class DemoPhiRefusedError extends Error {
	/** Takes the address of a plan. A page that the run reached gives no address, because the page chose it. */
	constructor(url?: string) {
		super(
			`demo: ${url === undefined ? "a site that the recording reached" : origin(url)} is listed in [pw] phi_sites in config.toml; a recording of it is refused. Local mode has no PHI allowance. Record with --ext, where the person can allow it in the extension popup.`,
		);
	}
}

function origin(url: string): string {
	try {
		return new URL(phiPageAddress(url)).origin;
	} catch {
		return "that site";
	}
}

export function listedUrl(url: string | undefined, sites: readonly string[]): boolean {
	if (!url || sites.length === 0) return false;
	try {
		return phiHostListed(new URL(phiPageAddress(url)).hostname, sites);
	} catch {
		return false;
	}
}

/** The first address of the plan, its steps or its setup that is on a listed site. */
function listedInPlan(script: TourScript, sites: readonly string[]): string | undefined {
	const urls = [script.startUrl, ...script.steps.map((step) => step.navigate), ...(script.setup?.steps ?? []).map((step) => step.navigate)];
	return urls.find((url): url is string => listedUrl(url, sites));
}

/** Prints why the local recorder does not start this plan and gives true, or gives false. A list that cannot be read is a refusal. */
export function refuses(script: TourScript, deps: { phiSites(): readonly string[] }): boolean {
	let refusal: string | undefined;
	try {
		const listed = listedInPlan(script, deps.phiSites());
		refusal = listed && new DemoPhiRefusedError(listed).message;
	} catch {
		refusal = DEMO_PHI_UNREADABLE;
	}
	if (refusal) console.error(refusal);
	return refusal !== undefined;
}
