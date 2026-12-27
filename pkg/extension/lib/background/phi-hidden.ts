import { PHI_HIDDEN, phiAddress } from "@dg/common";

export { PHI_HIDDEN, phiAddress };

export const PHI_BROWSER_FAILED = `pw --ext failed in the browser (details ${PHI_HIDDEN}).`;

/** True when the address before a browser error or the address of the tab now is hidden, or when either cannot be told. */
export async function hiddenAround(before: string | undefined, live: () => Promise<{ url?: string }>, hides: (url: string) => Promise<boolean>): Promise<boolean> {
	const after = await live().catch(() => undefined);
	for (const url of [before, after?.url]) if (url === undefined || (await hides(url).catch(() => true))) return true;
	return false;
}

export const PHI_FLAGGED_DURING = "The person flagged this site as PHI while the request ran, so the reply was dropped.";

/** The last check before an injection: the site is allowed, a page that was open to the agent when the request began still is, and the frame it acts in is not hidden. */
export function openGuard({ hidden, hides, frameHidden, allowed, notAllowed }: { hidden: boolean; hides(): Promise<boolean>; frameHidden?(): Promise<boolean>; allowed(): Promise<boolean>; notAllowed: string }): { holds(): Promise<boolean>; heldError(): string } {
	let error = notAllowed;
	return {
		holds: async () => {
			if ((!hidden && (await hides().catch(() => true))) || (await frameHidden?.())) {
				error = PHI_FLAGGED_DURING;
				return false;
			}
			return allowed();
		},
		heldError: () => error,
	};
}
