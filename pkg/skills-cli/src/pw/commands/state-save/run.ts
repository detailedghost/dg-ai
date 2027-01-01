import { visibleState } from "../../core/states";
import { writePrivate } from "../../core/files";
import { resolveOutput, timestampedName } from "../../core/response";
import { assertListKept, unfilteredCode } from "../../core/phi";
import type { DaemonHandler } from "../../core/spec";

const stateSave: DaemonHandler = async (ctx, args) => {
	const file = resolveOutput(
		ctx.outputDir,
		args.positionals[0] ?? timestampedName("storage-state", "json"),
	);
	const state = visibleState(await ctx.context.storageState({ indexedDB: true }), ctx.listedSites, ctx.hiddenCookie);
	assertListKept(ctx);
	writePrivate(file, `${JSON.stringify(state, null, 2)}\n`);
	return {
		result: `- [Storage state](${file})`,
		...unfilteredCode(ctx, `await page.context().storageState({ path: ${JSON.stringify(file)}, indexedDB: true });`),
	};
};

export default stateSave;
