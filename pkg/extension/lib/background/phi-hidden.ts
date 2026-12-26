import { PHI_HIDDEN, phiAddress } from "@dg/common";

export { PHI_HIDDEN, phiAddress };

export const PHI_BROWSER_FAILED = `pw --ext failed in the browser (details ${PHI_HIDDEN}).`;

export const PHI_CHANGED_DURING = "The page turned PHI while the request ran (the person flagged the site, the tab moved to a PHI site, or an allowance ended), so the reply was dropped.";
