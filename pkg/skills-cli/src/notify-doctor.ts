import { describeError } from "@dg/common";
import { NOTICES_ON_COMMAND, noticesEnabled } from "@dg/common/node/notice-switch";
import { noticeToolCheck } from "./doctor/checks";
import { type DoctorCheck, fail, ok, warn } from "./doctor/types";

const switchCheck: DoctorCheck = {
	id: "notify-switch",
	run(ctx) {
		try {
			return noticesEnabled(ctx.env, ctx.paths)
				? ok("dg notify notices are on")
				: warn(`dg notify notices are turned off. To turn them on: ${NOTICES_ON_COMMAND}`);
		} catch (error) {
			if (typeof (error as NodeJS.ErrnoException).code !== "string") return fail(describeError(error), "dg config edit");
			return {
				status: "fail",
				detail: `${describeError(error)}. Repair the link or permissions of ${ctx.paths.configTomlPath}`,
			};
		}
	},
};

export const notifyChecks: DoctorCheck[] = [
	switchCheck,
	noticeToolCheck("no desktop notice tool is available, so dg notify prints off"),
];
