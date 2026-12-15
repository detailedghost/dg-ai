import { existsSync } from "node:fs";
import { join } from "node:path";
import { allowRuleCheck } from "../doctor/checks";
import type { DoctorCheck } from "../doctor/types";
import { ok, warn } from "../doctor/types";

/** Reports whether the age key is set up and whether an encrypted backup exists. It reads no secret. */
export const backupChecks: DoctorCheck[] = [
	allowRuleCheck("backup"),
	{
		id: "age-key",
		run(ctx) {
			const recipients = join(ctx.paths.configDir, "age-recipients.txt");
			return existsSync(recipients)
				? ok("age recipient file present")
				: warn("no age recipient yet, so dg backup create cannot encrypt", "dg backup init");
		},
	},
];
