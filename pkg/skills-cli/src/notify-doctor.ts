import { describeError } from "@dg/common";
import { readDgTomlFor } from "@dg/common/node/dg-toml";
import { noticeToolCheck } from "./doctor/checks";
import { type DoctorCheck, fail, ok, warn } from "./doctor/types";
import { NOTICES_ON_COMMAND, noticesEnabledIn } from "./notify";

const switchCheck: DoctorCheck = {
	id: "notify-switch",
	run(ctx) {
		try {
			const config = readDgTomlFor(ctx.paths, { env: ctx.env, homeDir: ctx.home });
			return noticesEnabledIn(config)
				? ok("dg notify notices are on")
				: warn(`dg notify notices are turned off. To turn them on: ${NOTICES_ON_COMMAND}`);
		} catch (error) {
			return fail(describeError(error), "dg config edit");
		}
	},
};

export const notifyChecks: DoctorCheck[] = [
	switchCheck,
	noticeToolCheck("no desktop notice tool is available, so dg notify prints off"),
];
