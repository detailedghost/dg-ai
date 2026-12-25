export const PHI_HIDDEN = "hidden: PHI site";

/** A PHI page's address cut to its origin, so no path, query, fragment or user part reaches the agent. */
export function phiAddress(url: string | undefined): string {
	try {
		return new URL(url as string).origin;
	} catch {
		return `(${PHI_HIDDEN})`;
	}
}
