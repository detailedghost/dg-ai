import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { describeError } from "@dg/common";
import { dbMigrateEnabled } from "@dg/common/node";
import { allowRuleCheck } from "../doctor/checks";
import { toolVersion, whichBinary } from "../doctor/probes";
import type { CheckResult, DoctorCheck, DoctorContext } from "../doctor/types";
import { ok, warn } from "../doctor/types";

const AGE_HELP = "install age 1.4.0 or later, or set DG_AGE_DIR to an absolute folder that holds age and age-keygen";
const IDENTITY_WORDS = { env: "DG_AGE_IDENTITY", keychain: "OS keychain", file: "file", none: "none" } as const;

function ageBinary(ctx: DoctorContext): string | null {
	const dir = ctx.env.DG_AGE_DIR;
	if (dir && isAbsolute(dir)) return existsSync(join(dir, "age")) ? join(dir, "age") : null;
	return dir ? null : whichBinary("age", ctx.env);
}

async function dbMigrationCheck(ctx: DoctorContext): Promise<CheckResult> {
	let gate: boolean;
	try {
		gate = dbMigrateEnabled(ctx.paths, ctx.env);
	} catch (error) {
		return warn(`db.migrate cannot be read: ${describeError(error)}`, "fix or unset DG_DB_MIGRATE, or fix config.toml");
	}
	const { atLeastMin, credLiveAt, dgDbPath, identityLocation, parseAgeVersion } = await import("@dg/dg-daemon/dgdb");
	const live = credLiveAt(dgDbPath(ctx.paths));
	const binary = ageBinary(ctx);
	const found = binary === null ? null : toolVersion(binary);
	const version = found === null ? undefined : parseAgeVersion(found);
	const ageOk = version !== undefined && atLeastMin(version);
	const where = IDENTITY_WORDS[identityLocation(ctx.paths, ctx.env)];
	const detail = `db.migrate ${gate ? "on" : "off"}; cred_live ${live ? "yes" : "no"}; ${found === null ? "age not found" : `age ${found}`}; identity ${where}`;
	return gate && !live && !ageOk ? warn(detail, AGE_HELP) : { status: "info", detail };
}

async function ageRecipientsCheck(ctx: DoctorContext): Promise<CheckResult> {
	const { readRecipients, recipientsPath, wrappedDekExists } = await import("@dg/dg-daemon/dgdb");
	const file = recipientsPath(ctx.paths);
	if (!existsSync(file) || !wrappedDekExists(ctx.paths)) return ok("no data key is wrapped to a single recipient");
	return readRecipients(file).length === 1
		? warn(
				"dg.db holds a data key wrapped to one age recipient, so a lost identity loses every field and every backup",
				`add a second age1pq1 recipient, held off this host, to ${file}, then run dg backup init`,
			)
		: ok("dg.db holds a data key wrapped to more than one age recipient");
}

/** Reports the age key, the credential move gate and the recovery recipient. It reads no secret. */
export const backupChecks: DoctorCheck[] = [
	allowRuleCheck("backup"),
	{ id: "db-migration", run: dbMigrationCheck },
	{ id: "age-recipients", run: ageRecipientsCheck },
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
