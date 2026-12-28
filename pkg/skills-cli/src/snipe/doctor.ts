import { allowRuleCheck, anyToolCheck, extensionChecks, skillFilesCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const snipeChecks: DoctorCheck[] = [
	skillFilesCheck(["snipe"]),
	...extensionChecks,
	anyToolCheck(
		"tool-notice",
		["notify-send", "osascript", "powershell.exe"].map((tool) => ({ tool })),
		{ required: false, why: "no desktop notice tool is available, so a run sends only the phone alert" },
	),
	allowRuleCheck("snipe"),
];
