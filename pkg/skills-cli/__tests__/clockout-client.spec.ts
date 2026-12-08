import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { createClient } from "../src/clockout/client";
import { API_KEY, WEEK, attempt, backend, entry, exactPlan, fullWeek, posted, run, workDir, writePlan } from "./clockout-fixtures";

let root: string;

beforeEach(() => {
	root = workDir();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("clockout client errors", () => {
	test("a 401 error names the status and path template and not the key", async () => {
		const { error } = await attempt("verify", { week: WEEK }, root, { state: backend({ failGet: { "/user": 401 } }) });

		expect(error?.message).toBe("Clockify GET /user failed with status 401");
		expect(error?.message).not.toContain(API_KEY);
	});

	test("a 500 error omits the response body and every id", async () => {
		const state = backend({ failGet: { "/workspaces/ws-1/user/user-1/time-entries": 500 } });
		const { error } = await attempt("verify", { week: WEEK }, root, { state });

		expect(error?.message).toBe("Clockify GET /workspaces/:id/user/:id/time-entries failed with status 500");
		expect(error?.message).not.toContain(API_KEY);
		expect(error?.message).not.toContain("ws-1");
	});

	test("a GET retries a bounded number of times on a server error", async () => {
		const state = backend({ failGet: { "/user": 500 } });
		await attempt("verify", { week: WEEK }, root, { state });

		expect(state.calls.filter((call) => call.path === "/user")).toHaveLength(3);
	});

	test("a GET does not retry a client error", async () => {
		const state = backend({ failGet: { "/user": 401 } });
		await attempt("verify", { week: WEEK }, root, { state });

		expect(state.calls.filter((call) => call.path === "/user")).toHaveLength(1);
	});

	test("a network failure is reported without the underlying message", async () => {
		const client = createClient({
			baseUrl: "https://api.clockify.me/api/v1",
			apiKey: API_KEY,
			retries: 0,
			fetch: async () => {
				throw new Error(`socket closed for ${API_KEY}`);
			},
		});

		await expect(client.getUser()).rejects.toThrow("Clockify GET /user failed with a network error");
	});

	test("a GET retries when the body stream drops after the headers", async () => {
		let calls = 0;
		const client = createClient({
			baseUrl: "https://api.clockify.me/api/v1",
			apiKey: API_KEY,
			retryDelayMs: 0,
			fetch: async () => {
				calls += 1;
				if (calls === 1)
					return new Response(
						new ReadableStream({
							start(controller) {
								controller.error(new Error(`dropped ${API_KEY}`));
							},
						}),
					);
				return new Response(JSON.stringify({ id: "u", activeWorkspace: "w" }));
			},
		});

		await expect(client.getUser()).resolves.toEqual({ id: "u", activeWorkspace: "w" });
		expect(calls).toBe(2);
	});

	test("a POST whose body stream drops is not retried and hides the cause", async () => {
		let calls = 0;
		const client = createClient({
			baseUrl: "https://api.clockify.me/api/v1",
			apiKey: API_KEY,
			retryDelayMs: 0,
			fetch: async () => {
				calls += 1;
				return new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error(`dropped ${API_KEY}`));
						},
					}),
				);
			},
		});

		const error = await client.createTimeEntry("w", { start: "a", end: "b", projectId: "p", billable: false }).catch((caught: Error) => caught);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe("Clockify POST /workspaces/:id/time-entries failed with a network error");
		expect(calls).toBe(1);
	});

	test("refuses a base URL that is not https", () => {
		expect(() => createClient({ baseUrl: "http://api.clockify.me/api/v1", apiKey: API_KEY })).toThrow("https");
	});

	test("a POST that fails once is not retried", async () => {
		const state = backend({ failPostAt: 1 });
		const { error } = await attempt("apply", { plan: writePlan(root, exactPlan()), confirm: true }, root, { state });

		expect(error).toBeDefined();
		expect(posted(state)).toHaveLength(1);
	});

	test("reads time entries page by page until a short page", async () => {
		const day = "2026-03-10";
		const many = Array.from({ length: 201 }, (_, index) =>
			entry(`m-${index}`, `${day}T10:00:00Z`, `${day}T10:01:00Z`),
		);
		const state = backend({ entries: many });
		const { out } = await run("verify", { week: WEEK }, root, { state });

		const pages = state.calls
			.filter((call) => call.path.endsWith("/time-entries") && call.query.get("in-progress") === null)
			.map((call) => call.query.get("page"));
		expect(pages).toEqual(["1", "2"]);
		const days = (out[0] as { days: { date: string; entries: number }[] }).days;
		expect(days.find((item) => item.date === day)?.entries).toBe(201);
	});

	test("verify counts a full week as exact", async () => {
		const { out } = await run("verify", { week: WEEK }, root, { state: backend({ entries: fullWeek() }) });

		expect(out[0]).toMatchObject({ totalHours: 40, exact: true });
	});
});
