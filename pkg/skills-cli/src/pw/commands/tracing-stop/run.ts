import { publishPrivate } from "../../core/files";
import { resolveOutput, timestampedName } from "../../core/response";
import { TRACE_DISCARDED_ERROR } from "../../core/phi-guard";
import type { DaemonHandler } from "../../core/spec";

const tracingStop: DaemonHandler = async (ctx) => {
	if (ctx.state.traceDiscarded) {
		if (!ctx.state.tracing) ctx.state.traceDiscarded = undefined;
		throw new Error(TRACE_DISCARDED_ERROR);
	}
	if (!ctx.state.tracing) throw new Error("Tracing is not started. Run: pw tracing-start");
	const file = resolveOutput(ctx.outputDir, timestampedName("trace", "zip"));
	await publishPrivate(file, async (staging) => {
		await ctx.context.tracing.stop({ path: staging });
		ctx.state.tracing = false;
		if (ctx.state.traceDiscarded || ctx.listMoved?.()) throw new Error(TRACE_DISCARDED_ERROR);
	});
	return {
		result: `- [Trace](${file})`,
		code: `await page.context().tracing.stop({ path: ${JSON.stringify(file)} });`,
	};
};

export default tracingStop;
