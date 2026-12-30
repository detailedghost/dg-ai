export type PhiAllowanceLevel = "capture" | "all";
export type PhiAllowanceChoice = PhiAllowanceLevel | "off";

export const PHI_ALLOWANCE_MSG = {
	get: "dg-phi-allowance:get",
	set: "dg-phi-allowance:set",
} as const;

export type PhiAllowanceView = {
	origin: string | undefined;
	phi: boolean;
	level: PhiAllowanceLevel | undefined;
	/** The saved choice, or whether the site is PHI, could not be read. */
	unknown?: true;
};

export const PHI_ALLOWANCE_LABELS: Record<PhiAllowanceChoice, string> = {
	off: "Off",
	capture: "Recording and prototypes only",
	all: "Everything",
};

export const PHI_ALLOWANCE_ENDS = "Ends when you turn it off, when an agent session ends, after Stop or Revoke, and when the browser restarts or the extension reloads.";
