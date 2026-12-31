import { readInput } from "../../core/files";
import { unfilteredCode } from "../../core/phi";
import type { Ctx, DaemonHandler } from "../../core/spec";
import { parseStorageState, type StoredOrigin, visibleState } from "../../core/states";

async function restoreOrigin(ctx: Ctx, stored: StoredOrigin): Promise<void> {
	const page = await ctx.context.newPage();
	try {
		await page.route(
			(url) => url.origin === stored.origin,
			(route) =>
				route.fulfill({
					contentType: "text/html",
					body: "<!doctype html><title>pw</title>",
				}),
		);
		await page.goto(`${stored.origin}/`);
		await page.evaluate((items) => {
			for (const item of items) localStorage.setItem(item.name, item.value);
		}, stored.localStorage ?? []);
	} finally {
		await page.close();
	}
}

/** Playwright code that restores the same cookies and localStorage from the file. */
export function stateLoadCode(file: string, origins: StoredOrigin[]): string {
	const lines = [
		`const state = JSON.parse(await fs.promises.readFile(${JSON.stringify(file)}, "utf8"));`,
		"await page.context().addCookies(state.cookies ?? []);",
	];
	for (const stored of origins) {
		const origin = JSON.stringify(stored.origin);
		lines.push(
			"{",
			"\tconst tab = await page.context().newPage();",
			"\ttry {",
			`\t\tawait tab.goto(${JSON.stringify(`${stored.origin}/`)});`,
			`\t\tconst items = state.origins.find((o) => o.origin === ${origin}).localStorage;`,
			"\t\tawait tab.evaluate((list) => { for (const item of list) localStorage.setItem(item.name, item.value); }, items);",
			"\t} finally {",
			"\t\tawait tab.close();",
			"\t}",
			"}",
		);
	}
	return lines.join("\n");
}

const stateLoad: DaemonHandler = async (ctx, args) => {
	const file = args.positionals[0] as string;
	const state = visibleState(parseStorageState(await readInput(ctx.clientCwd, file), file), ctx.listedSites, ctx.hiddenCookie);
	const cookies = state.cookies ?? [];
	const origins = (state.origins ?? []).filter(
		(stored) => (stored.localStorage?.length ?? 0) > 0 && !ctx.closedSister?.(stored.origin),
	);
	if (cookies.length > 0) await ctx.context.addCookies(cookies);
	const previous = ctx.context.pages().includes(ctx.page())
		? ctx.page()
		: undefined;
	for (const stored of origins) await restoreOrigin(ctx, stored);
	if (previous)
		ctx.selectTab(Math.max(0, ctx.context.pages().indexOf(previous)));
	const skipped = (state.origins ?? []).some(
		(stored) => (stored.indexedDB?.length ?? 0) > 0,
	);
	const note = skipped ? " IndexedDB was not restored." : "";
	return {
		result: `Loaded ${cookies.length} cookies, ${origins.length} origins with localStorage.${note}`,
		...unfilteredCode(ctx, stateLoadCode(file, origins)),
		snapshot: true,
	};
};

export default stateLoad;
