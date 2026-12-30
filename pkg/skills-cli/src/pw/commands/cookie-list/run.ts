import { stringFlag } from "../../core/args";
import { formatCookie, visibleCookies } from "../../core/cookies";
import { unfilteredCode } from "../../core/phi";
import type { DaemonHandler } from "../../core/spec";

const cookieList: DaemonHandler = async (ctx, args) => {
	const domain = stringFlag(args, "domain");
	const path = stringFlag(args, "path");
	const cookies = visibleCookies(await ctx.context.cookies(), ctx.listedSites, ctx.hiddenCookie).filter(
		(cookie) =>
			(!domain || cookie.domain.includes(domain)) &&
			(!path || cookie.path.startsWith(path)),
	);
	return {
		result:
			cookies.length === 0
				? "No cookies found"
				: cookies.map(formatCookie).join("\n"),
		...unfilteredCode(ctx, "await page.context().cookies();"),
	};
};

export default cookieList;
