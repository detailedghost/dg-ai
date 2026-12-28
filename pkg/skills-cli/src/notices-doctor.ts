import type { DoctorCheck } from "./doctor/types";
import { fail, ok } from "./doctor/types";

export const noticesChecks: DoctorCheck[] = [
	{
		id: "embedded-text",
		async run() {
			const { NOTICES } = await import("./notices");
			return NOTICES.includes("## Linked libraries")
				? ok("the license notices are built into dg")
				: fail("the built-in license notices lack the Linked libraries section", "dg update");
		},
	},
];
