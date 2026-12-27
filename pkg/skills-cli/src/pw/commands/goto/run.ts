import type { Response } from "playwright-core";
import { HttpStatusError } from "../../core/http-status";
import type { DaemonHandler } from "../../core/spec";
import { normalizeUrl } from "../../core/url";

const goto: DaemonHandler = async (ctx, args) => {
	const url = normalizeUrl(args.positionals[0] as string);
	const page =
		ctx.context.pages().length === 0 ? await ctx.context.newPage() : ctx.page();
	let answered: number | undefined;
	const onResponse = (response: Response): void => {
		if (response.frame() === page.mainFrame() && response.request().isNavigationRequest()) answered = response.status();
	};
	page.on("response", onResponse);
	try {
		const response = await page.goto(url, { waitUntil: "load" });
		return { code: `await page.goto(${JSON.stringify(url)});`, snapshot: true, status: response?.status() };
	} catch (error) {
		if (answered !== undefined && error instanceof Error) throw new HttpStatusError(error.message, answered, { cause: error });
		throw error;
	} finally {
		page.off("response", onResponse);
	}
};

export default goto;
