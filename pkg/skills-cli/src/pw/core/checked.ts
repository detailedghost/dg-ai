import type { Locator } from "playwright-core";
import { listedNow } from "./phi";
import type { DaemonHandler } from "./spec";
import { locatorCode, resolveTarget } from "./targets";

/** False when the failure has nothing to do with the state of a box: no single box was found, or the page is gone. */
async function mayTellState(locator: Locator, error: unknown): Promise<boolean> {
	if (error instanceof Error && error.message.includes("Not a checkbox or radio button")) return false;
	return (await locator.count().catch(() => 0)) === 1;
}

/** The handler of check and uncheck. On a listed site it gives one reply, so a box that cannot change does not tell its state. */
export const setChecked =
	(verb: "check" | "uncheck"): DaemonHandler =>
	async (ctx, args) => {
		const page = ctx.page();
		const before = listedNow(ctx) !== undefined;
		const locator = await resolveTarget(page, args.positionals[0] as string);
		await locator[verb]().catch(async (error: unknown) => {
			if ((!before && !listedNow(ctx)) || !(await mayTellState(locator, error))) throw error;
		});
		const listed = before || listedNow(ctx) !== undefined;
		return {
			code: `await ${locatorCode(locator)}.${verb}();`,
			snapshot: true,
			...(listed ? { result: `Sent ${verb}. A PHI site does not say if the box changed.` } : {}),
		};
	};
