import { formatCookieDetail, visibleCookies } from "../../core/cookies";
import { unfilteredCode } from "../../core/phi";
import type { DaemonHandler } from "../../core/spec";

const cookieGet: DaemonHandler = async (ctx, args) => {
	const name = args.positionals[0] as string;
	const cookie = visibleCookies(await ctx.context.cookies(), ctx.listedSites, ctx.hiddenCookie).find(
		(candidate) => candidate.name === name,
	);
	return {
		result: cookie ? formatCookieDetail(cookie) : `Cookie '${name}' not found`,
		...unfilteredCode(ctx, "await page.context().cookies();"),
	};
};

export default cookieGet;
