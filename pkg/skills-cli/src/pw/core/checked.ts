import { phiOrigin } from "./phi";
import type { DaemonHandler } from "./spec";
import { locatorCode, resolveTarget } from "./targets";

/** The handler of check and uncheck. On a listed site it gives one reply, so a box that cannot change does not tell its state. */
export const setChecked =
	(verb: "check" | "uncheck"): DaemonHandler =>
	async (ctx, args) => {
		const page = ctx.page();
		const onListed = () => phiOrigin(page.url(), ctx.phiSites) !== undefined;
		const before = onListed();
		const locator = await resolveTarget(page, args.positionals[0] as string);
		await locator[verb]().catch((error: unknown) => {
			if (!before && !onListed()) throw error;
		});
		const listed = before || onListed();
		return {
			code: `await ${locatorCode(locator)}.${verb}();`,
			snapshot: true,
			...(listed ? { result: `Sent ${verb}. A PHI site does not say if the box changed.` } : {}),
		};
	};
