import { PHI_HIDDEN, phiAddress } from "@dg/common";

export { PHI_HIDDEN, phiAddress };

export const PHI_BROWSER_FAILED = `pw --ext failed in the browser (details ${PHI_HIDDEN}).`;

/** The one reply for a target that a hidden page does not have, or has more than once. */
export const PHI_TARGET_LOST = `The target did not match exactly one element (details ${PHI_HIDDEN}).`;

/** The refusal for a ref that no longer leads to an element. */
export const refNotFound = (ref: string | undefined, hidden: boolean): string => (hidden ? PHI_TARGET_LOST : `Ref ${ref} not found. Run dg pw --ext snapshot again.`);

export const REVOKED_DURING = "The person revoked this site or tool while the request ran, so nothing more ran and the reply was dropped. Retry to ask again.";

export const PHI_CHANGED_DURING = "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.";
