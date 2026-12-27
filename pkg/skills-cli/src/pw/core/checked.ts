import type { Locator, Page } from "playwright-core";
import { listedNow, mayLookAgain } from "./phi";
import type { DaemonHandler } from "./spec";
import { locatorCode, resolveTarget } from "./targets";

const isOne = async (locator: Locator): Promise<boolean> => (await locator.count().catch(() => 0)) === 1;

const pageGone = (page: Page, error: unknown): boolean => page.isClosed() || (error instanceof Error && error.message.includes("Target crashed"));

type Focusable = { focus?(): void; blur?(): void };

/** Runs in the page. Puts the focus on the box, clicked or not, so later keys do not tell if it was clicked. */
const settleFocus = (boxes: unknown[]): void => {
	(globalThis as unknown as { document: { activeElement: Focusable | null } }).document.activeElement?.blur?.();
	(boxes[0] as Focusable | undefined)?.focus?.();
};

/** The handler of check and uncheck. On a listed site it gives one reply, so a box that cannot change does not tell its state. Playwright acts only on a box in the other state, so a failure after the wait would tell it too. */
export const setChecked =
	(verb: "check" | "uncheck"): DaemonHandler =>
	async (ctx, args) => {
		const page = ctx.page();
		const before = listedNow(ctx) !== undefined;
		const target = args.positionals[0] as string;
		const locator = await resolveTarget(page, target);
		if (before) await locator.click({ trial: true });
		await locator[verb]().catch(async (error: unknown) => {
			const noBox = error instanceof Error && error.message.includes("Not a checkbox or radio button");
			if (noBox || pageGone(page, error) || (!before && !(listedNow(ctx) && mayLookAgain(ctx, target) && (await isOne(locator))))) throw error;
		});
		const listed = before || listedNow(ctx) !== undefined;
		if (listed && mayLookAgain(ctx, target)) await locator.evaluateAll(settleFocus).catch(() => undefined);
		return {
			code: `await ${locatorCode(locator)}.${verb}();`,
			snapshot: true,
			...(listed ? { result: `Tried to ${verb}. A PHI site does not say if the box was clicked or changed.` } : {}),
		};
	};
