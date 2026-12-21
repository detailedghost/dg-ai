import { allowRuleCheck, anyToolCheck, extensionChecks } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const snipeChecks: DoctorCheck[] = [
	...extensionChecks,
	anyToolCheck(
		"tool-notice",
		["notify-send", "osascript", "powershell.exe"].map((tool) => ({ tool })),
		{ required: false, why: "no desktop notice tool is available, so a run sends only the phone alert" },
	),
	allowRuleCheck("snipe"),
];
