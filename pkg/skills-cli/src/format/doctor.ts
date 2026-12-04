import { allowRuleCheck, anyToolCheck, skillFilesCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const formatChecks: DoctorCheck[] = [
	skillFilesCheck(["format"]),
	anyToolCheck(
		"tool-clipboard",
		["powershell.exe", "osascript", "pbcopy", "wl-copy", "xclip"].map((tool) => ({ tool })),
		{ required: false, why: "no clipboard backend is available, so use --print" },
	),
	allowRuleCheck("format"),
];
