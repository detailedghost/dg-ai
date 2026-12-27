import { PHI_HIDDEN, phiAddress } from "@dg/common";

export { PHI_HIDDEN, phiAddress };

export const PHI_BROWSER_FAILED = `pw --ext failed in the browser (details ${PHI_HIDDEN}).`;

/** The one reply for a target that a hidden page does not have, or has more than once. */
export const PHI_TARGET_LOST = `The target did not match exactly one element (details ${PHI_HIDDEN}).`;

/** The refusal for a ref that no longer leads to an element. */
export const refNotFound = (ref: string | undefined, hidden: boolean): string => (hidden ? PHI_TARGET_LOST : `Ref ${ref} not found. Run dg pw --ext snapshot again.`);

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
