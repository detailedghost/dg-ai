import { describe, expect, test } from "bun:test";
import { HttpStatusError } from "../../../../src/pw/core/http-status";
import handler from "../../../../src/pw/commands/goto/run";
import spec from "../../../../src/pw/commands/goto/spec";
import {
	argsFor,
	FakePage,
	fakeCtx,
	useTempScratch,
} from "../../../../src/pw/test-support";

const scratch = useTempScratch();

describe("goto spec", () => {
	test("requires a url", () => {
		expect(() => argsFor(spec)).toThrow("Missing argument: <url>");
		expect(argsFor(spec, "https://a.test").positionals).toEqual([
			"https://a.test",
		]);
	});
});

describe("goto handler", () => {
	test("navigates to the normalized url and asks for a snapshot", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const result = await handler(ctx, argsFor(spec, "example.com"));
		expect(page.calls).toEqual([
			'goto https://example.com {"waitUntil":"load"}',
		]);
		expect(result).toEqual({
			code: 'await page.goto("https://example.com");',
			snapshot: true,
		});
	});

	test("a goto that throws after the main document answered 429 carries the status", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const answer = (status: number, frame: unknown, navigation: boolean) => ({
			status: () => status,
			frame: () => frame,
			request: () => ({ isNavigationRequest: () => navigation }),
		});
		page.gotoEmits = [answer(200, {}, true), answer(404, page.main, false), answer(302, page.main, true), answer(429, page.main, true)];
		page.gotoError = new Error("page.goto: Timeout 30000ms exceeded.");
		const error = await handler(ctx, argsFor(spec, "example.com")).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(HttpStatusError);
		expect((error as HttpStatusError).status).toBe(429);
		expect((error as Error).message).toBe("page.goto: Timeout 30000ms exceeded.");
		expect(page.listeners.get("response")?.size).toBe(0);
	});

	test("a goto that throws with no answer for the main document rethrows the same error", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const failure = new Error("page.goto: net::ERR_CONNECTION_REFUSED at http://example.com/");
		page.gotoError = failure;
		await expect(handler(ctx, argsFor(spec, "example.com"))).rejects.toBe(failure);
	});

	test("cuts a text fragment directive from the address before it navigates", async () => {
		const { ctx, page } = fakeCtx(scratch.dir);
		const result = await handler(ctx, argsFor(spec, "https://a.test/chart#:~:text=Ali"));
		expect(page.calls).toEqual(['goto https://a.test/chart {"waitUntil":"load"}']);
		expect(result.code).toBe('await page.goto("https://a.test/chart");');
	});

	test("opens a tab first when the context has no open tabs", async () => {
		const { ctx, context } = fakeCtx(scratch.dir);
		context.pages().length = 0;
		const created = new FakePage();
		(context as unknown as { newPage(): Promise<unknown> }).newPage =
			async () => {
				context.pages().push(created as never);
				return created;
			};
		await handler(ctx, argsFor(spec, "example.com"));
		expect(created.calls).toEqual([
			'goto https://example.com {"waitUntil":"load"}',
		]);
	});
});
