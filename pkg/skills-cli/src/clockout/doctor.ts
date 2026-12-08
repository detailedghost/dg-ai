import { allowRuleCheck, skillFilesCheck, toolCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const clockoutChecks: DoctorCheck[] = [
	skillFilesCheck(["clockout"]),
	toolCheck({ tool: "gh" }, { required: false, why: "the commit and pull request evidence needs an authenticated gh" }),
	allowRuleCheck("clockout"),
];
