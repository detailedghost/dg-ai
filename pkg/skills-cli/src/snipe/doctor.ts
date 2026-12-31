import { allowRuleCheck, extensionChecks, noticeToolCheck, skillFilesCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const snipeChecks: DoctorCheck[] = [
	skillFilesCheck(["snipe"]),
	...extensionChecks,
	noticeToolCheck("no desktop notice tool is available, so a run sends only the phone alert"),
	allowRuleCheck("snipe"),
];
