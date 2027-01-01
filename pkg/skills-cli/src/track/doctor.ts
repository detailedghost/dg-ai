import { allowRuleCheck, skillFilesCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const trackChecks: DoctorCheck[] = [
	skillFilesCheck(["track"]),
	allowRuleCheck("track"),
];
