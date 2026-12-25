import { PHI_HIDDEN } from "@dg/common";

export { PHI_HIDDEN };

export const PHI_BROWSER_FAILED = `pw --ext failed in the browser (details ${PHI_HIDDEN}).`;

/** A PHI page's address cut to its origin, so no path, query, fragment or user part reaches the agent. */
export function phiAddress(url: string | undefined): string {
	try {
		return new URL(url as string).origin;
	} catch {
		return `(${PHI_HIDDEN})`;
	}
}

export const PHI_FLAGGED_DURING = "The person flagged this site as PHI while the request ran, so the reply was dropped.";
