import { allowRuleCheck, extensionChecks } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";

export const snipeChecks: DoctorCheck[] = [...extensionChecks, allowRuleCheck("snipe")];
