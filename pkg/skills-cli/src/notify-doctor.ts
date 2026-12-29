import { noticeToolCheck } from "./doctor/checks";
import type { DoctorCheck } from "./doctor/types";

export const notifyChecks: DoctorCheck[] = [noticeToolCheck("no desktop notice tool is available, so dg notify prints off")];
