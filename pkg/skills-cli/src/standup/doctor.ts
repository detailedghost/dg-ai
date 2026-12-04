import { allowRuleCheck, skillFilesCheck, toolCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const standupChecks: DoctorCheck[] = [
	skillFilesCheck(["standup"]),
	toolCheck({ tool: "gh" }, { required: false, why: "the commit and pull request sections need an authenticated gh" }),
	allowRuleCheck("standup"),
];
