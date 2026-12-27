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
