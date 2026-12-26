import { describe, expect, test } from "bun:test";
import handler from "../../../../src/pw/commands/tab-new/run";
import spec from "../../../../src/pw/commands/tab-new/spec";
import {
	argsFor,
	fakeCtx,
	useTempScratch,
} from "../../../../src/pw/test-support";

const scratch = useTempScratch();

describe("tab-new", () => {
	test("opens a blank tab and selects it", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		const created = new (page.constructor as new () => typeof page)();
		context.returns["newPage"] = created;
		const result = await handler(ctx, argsFor(spec));
		expect(page.calls).toContain("context.newPage []");
		expect(result.code).toBe("page = await page.context().newPage();");
		expect(result.snapshot).toBe(true);
	});

	test("cuts a text fragment directive from the address of the new tab", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		const created = new (page.constructor as new () => typeof page)();
		context.returns["newPage"] = created;
		const result = await handler(ctx, argsFor(spec, "https://a.test/chart#:~:text=Ali"));
		expect(created.calls).toEqual(['goto https://a.test/chart {"waitUntil":"load"}']);
		expect(result.code).toContain('page.goto("https://a.test/chart")');
	});

	test("navigates the new tab to the normalized url", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		const created = new (page.constructor as new () => typeof page)();
		context.returns["newPage"] = created;
		const result = await handler(ctx, argsFor(spec, "example.com"));
		expect(created.calls).toEqual([
			'goto https://example.com {"waitUntil":"load"}',
		]);
		expect(result.code).toBe(
			'page = await page.context().newPage();\nawait page.goto("https://example.com");',
		);
	});
});

describe("tab-new selection", () => {
	test("makes the new tab the current page", async () => {
		const { ctx, page, context } = fakeCtx(scratch.dir);
		const created = new (page.constructor as new () => typeof page)();
		context.returns["newPage"] = created;
		context.pages().push(created as never);
		await handler(ctx, argsFor(spec));
		expect(ctx.page()).toBe(created as never);
	});
});
