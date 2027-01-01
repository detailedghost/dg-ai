import { describe, expect, test } from "bun:test";
import handler, {
	renderRequest,
} from "../../../../src/pw/commands/network/run";
import spec from "../../../../src/pw/commands/network/spec";
import {
	argsFor,
	fakeCtx,
	useTempScratch,
} from "../../../../src/pw/test-support";

const scratch = useTempScratch();

type Fake = {
	url: string;
	method?: string;
	type?: string;
	status?: number;
	statusText?: string;
	failure?: string;
	body?: string;
	headers?: Record<string, string>;
};

const fake = (item: Fake) =>
	({
		url: () => item.url,
		method: () => item.method ?? "GET",
		resourceType: () => item.type ?? "document",
		failure: () => (item.failure ? { errorText: item.failure } : null),
		existingResponse: () =>
			item.status
				? { status: () => item.status, statusText: () => item.statusText ?? "OK" }
				: null,
		postData: () => item.body ?? null,
		headers: () => item.headers ?? {},
	}) as never;

const requests = [
	fake({ url: "https://a.test/", status: 200 }),
	fake({ url: "https://a.test/logo.png", type: "image", status: 200 }),
	fake({
		url: "https://a.test/api/users",
		type: "fetch",
		status: 200,
		method: "post",
		body: "{}",
	}),
	fake({ url: "https://a.test/missing.js", type: "script", status: 404 }),
	fake({
		url: "https://a.test/blocked",
		type: "fetch",
		failure: "net::ERR_BLOCKED",
	}),
];

const run = (...argv: string[]) => {
	let cleared = 0;
	const { ctx } = fakeCtx(scratch.dir, undefined, {
		requests: () => requests,
		clearRequests: () => void cleared++,
	});
	return handler(ctx, argsFor(spec, ...argv)).then((result) => ({
		result: result.result as string,
		cleared: () => cleared,
	}));
};

describe("renderRequest", () => {
	test("shows method, url, and response status", () => {
		expect(renderRequest(requests[2] as never, false, false)).toBe(
			"[POST] https://a.test/api/users => [200] OK",
		);
	});

	test("adds the body and headers on request", () => {
		const request = fake({
			url: "https://a.test/x",
			status: 200,
			body: "b",
			headers: { a: "1" },
		});
		expect(renderRequest(request, true, true)).toBe(
			"[GET] https://a.test/x => [200] OK\n  Request headers:\n    a: 1\n  Request body: b",
		);
	});
});

describe("the cookie header of a request", () => {
	test.each([
		[["https://ehr.clinic.example"], false],
		[[], true],
	])("with the list %j it shows its value: %p", async (phiSites, shown) => {
		const sent = fake({ url: "https://a.test/x", type: "fetch", status: 200, headers: { cookie: "sso=EXPIRED-SHARED", accept: "*/*" } });
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [sent] });
		const { result } = await handler({ ...ctx, phiSites }, argsFor(spec, "--request-headers"));
		expect(String(result).includes("EXPIRED-SHARED")).toBe(shown);
		expect(result).toContain("accept: */*");
	});
});

describe("a listed address in the outcome or the method of an unlisted request", () => {
	test.each([
		{ status: 404, statusText: "see https://ehr.test/chart/jane" },
		{ failure: "failed at https://ehr.test/chart/jane" },
		{ status: 404, method: "ehr.test" },
	])("is hidden for %j", async (outcome) => {
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [fake({ url: "https://a.test/x", type: "fetch", ...outcome })] });
		const { result } = await handler({ ...ctx, phiSites: ["https://ehr.test"] }, argsFor(spec));
		expect(result).toContain("https://a.test/x");
		expect(String(result).toLowerCase()).not.toMatch(/jane|ehr/);
	});
});

describe("a listed address in the headers or the body of an unlisted request", () => {
	test("is hidden, also when it is percent-encoded", async () => {
		const sent = fake({ url: "https://a.test/x", type: "fetch", status: 200, body: "next=https%3A%2F%2Fehr.test%2Fchart%2Fjane&name=O'Connor jane", headers: { referer: "https://a.test/go?next=https://ehr.test/chart/jane" } });
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [sent] });
		const { result } = await handler({ ...ctx, phiSites: ["https://ehr.test"] }, argsFor(spec, "--request-headers", "--request-body"));
		expect(result).not.toContain("jane");
		expect(result).toContain("https://a.test/x");
		expect(result).toContain("Request body: (hidden: PHI site)");
	});
});

describe("network on a restricted session", () => {
	const secret = fake({
		url: "https://mail.proton.me/api/core/v4/users",
		type: "fetch",
		status: 200,
		body: "{\"Password\":\"x\"}",
		headers: {
			cookie: "AUTH-abc=secret",
			authorization: "Bearer secret",
			"x-pm-uid": "uid-1",
			"x-pm-appversion": "web-mail@5",
			"x-pm-locale": "en_US",
		},
	});
	const restrictedRun = (...argv: string[]) => {
		const { ctx } = fakeCtx(scratch.dir, undefined, {
			requests: () => [secret],
			clearRequests: () => undefined,
		});
		return handler(
			{ ...ctx, restricted: true },
			argsFor(spec, ...argv),
		).then((result) => result.result as string);
	};

	test("lists only the allowed Proton headers and never a body", async () => {
		const text = await restrictedRun("--request-headers", "--request-body");
		expect(text).toBe(
			[
				"[GET] https://mail.proton.me/api/core/v4/users => [200] OK",
				"  Request headers:",
				"    x-pm-uid: uid-1",
				"    x-pm-appversion: web-mail@5",
				"    x-pm-locale: en_US",
			].join("\n"),
		);
		expect(text).not.toContain("secret");
	});
});

describe("network", () => {
	test("hides successful static resources by default", async () => {
		const { result } = await run();
		expect(result).toBe(
			[
				"[POST] https://a.test/api/users => [200] OK",
				"[GET] https://a.test/missing.js => [404] OK",
				"[GET] https://a.test/blocked => [FAILED] net::ERR_BLOCKED",
			].join("\n"),
		);
	});

	test("--static lists everything", async () => {
		expect((await run("--static")).result.split("\n")).toHaveLength(5);
	});

	test("--filter returns only matching urls", async () => {
		expect((await run("--static", "--filter=/api/")).result).toBe(
			"[POST] https://a.test/api/users => [200] OK",
		);
	});

	test("rejects an invalid expression with a usage error", async () => {
		await expect(run("--filter=(")).rejects.toThrow("Invalid --filter '('");
	});

	test("says so when nothing matches and clears on request", async () => {
		const outcome = await run("--filter=zzz", "--clear");
		expect(outcome.result).toBe("No network requests");
		expect(outcome.cleared()).toBe(1);
	});
});

describe("network while the list is not empty, also for an entry that the person allowed", () => {
	const login = fake({
		url: "https://ehr.clinic.example/api/session",
		type: "fetch",
		status: 200,
		body: "password=TOP-SECRET",
		headers: { Cookie: "hs=SESSION-VALUE", Authorization: "Bearer BEARER-VALUE", "Proxy-Authorization": "Basic PROXY-VALUE", accept: "application/json" },
	});
	const listedRun = (...argv: string[]) => {
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [login], clearRequests: () => undefined });
		return handler({ ...ctx, phiSites: [], listedSites: ["https://ehr.clinic.example"] }, argsFor(spec, ...argv));
	};

	test("shows a value only for a permitted header name, and every other name as hidden", async () => {
		const custom = { "x-auth-token": "CUSTOM-TOKEN", "x-api-key": "API-KEY", "X-CSRF-Token": "CSRF-TOKEN", referer: "https://ehr.clinic.example/?t=REFERER-TOKEN", accept: "text/html", "content-type": "text/plain" };
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [Object.assign(Object.create(login), { headers: () => custom })], clearRequests: () => undefined });
		const text = (await handler({ ...ctx, phiSites: [], listedSites: ["https://ehr.clinic.example"] }, argsFor(spec, "--request-headers", "--static"))).result as string;
		expect(text).toContain("accept: text/html");
		expect(text).toContain("content-type: text/plain");
		expect(text).toContain("x-auth-token: (hidden");
		for (const value of ["CUSTOM-TOKEN", "API-KEY", "CSRF-TOKEN", "REFERER-TOKEN"]) expect(text).not.toContain(value);
	});

	test("hides the values of cookie, authorization and proxy-authorization and keeps the permitted headers", async () => {
		const text = (await listedRun("--request-headers", "--static")).result as string;
		expect(text).toContain("accept: application/json");
		for (const value of ["SESSION-VALUE", "BEARER-VALUE", "PROXY-VALUE"]) expect(text).not.toContain(value);
		expect(text.toLowerCase()).not.toMatch(/^\s*(cookie|authorization|proxy-authorization): (?!\(hidden)/m);
	});

	test("refuses the request body and prints no body", async () => {
		const outcome = await listedRun("--request-body");
		expect(outcome.error).toContain("--request-body is refused");
		expect(JSON.stringify(outcome)).not.toContain("TOP-SECRET");
	});

	test("still shows the headers of a session with an empty list", async () => {
		const { ctx } = fakeCtx(scratch.dir, undefined, { requests: () => [login], clearRequests: () => undefined });
		const text = (await handler(ctx, argsFor(spec, "--request-headers", "--request-body"))).result as string;
		expect(text).toContain("SESSION-VALUE");
		expect(text).toContain("TOP-SECRET");
	});
});
