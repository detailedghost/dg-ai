import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CHAT_SESSIONS_LOCAL_PATH,
	DgCliError,
	OWNER_TOKEN_HEADER,
} from "../src/index";
import {
	createJobCredentialClient,
	type DgPaths,
	fetchDaemon,
	mintPageCode,
	resolveCliSession,
	resolveDgPaths,
} from "../src/node/index";
import { redirectingDaemon } from "./utils/redirect-daemon";

let dgHome: string;
let paths: DgPaths;
const saved: Record<string, string | undefined> = {};
const stops: (() => void)[] = [];

beforeEach(() => {
	dgHome = mkdtempSync(join(tmpdir(), "dg-daemon-fetch-"));
	paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	for (const key of ["DG_HOME", "DG_PORT"]) saved[key] = process.env[key];
	process.env.DG_HOME = dgHome;
	process.env.DG_PORT = "1";
});

afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(dgHome, { recursive: true, force: true });
});

function daemon(options?: Parameters<typeof redirectingDaemon>[1]) {
	const fake = redirectingDaemon(paths, options);
	stops.push(fake.stop);
	return fake;
}

describe("fetchDaemon", () => {
	it("sends the owner token and the loopback Host to the daemon", async () => {
		const seen: Record<string, string | null>[] = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				seen.push({
					path: new URL(request.url).pathname,
					host: request.headers.get("host"),
					owner: request.headers.get(OWNER_TOKEN_HEADER),
					type: request.headers.get("content-type"),
				});
				return Response.json({ ok: true });
			},
		});
		stops.push(() => server.stop(true));
		const port = server.port as number;

		const response = await fetchDaemon(port, "/x", {
			owner: "fixture-owner",
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});

		expect(response.status).toBe(200);
		expect(seen).toEqual([
			{
				path: "/x",
				host: `127.0.0.1:${port}`,
				owner: "fixture-owner",
				type: "application/json",
			},
		]);
	});

	it("sends no owner header when no owner token is given", async () => {
		const owners: (string | null)[] = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				owners.push(request.headers.get(OWNER_TOKEN_HEADER));
				return new Response("ok");
			},
		});
		stops.push(() => server.stop(true));

		await fetchDaemon(server.port as number, "/x");

		expect(owners).toEqual([null]);
	});

	it.each([301, 302, 303, 307, 308])(
		"refuses a %d redirect and sends nothing to its target",
		async (status) => {
			const fake = daemon({ status });

			const failure = await fetchDaemon(fake.handle.port, "/x", {
				owner: fake.owner,
			}).catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(DgCliError);
			expect((failure as Error).message).toContain("redirect");
			expect((failure as Error).message).not.toContain(fake.owner);
			expect(fake.trapRequests).toEqual([]);
		},
	);
});

describe("owner-token callers in common refuse a redirect", () => {
	it("job credentials client", async () => {
		const fake = daemon();

		const failure = await createJobCredentialClient({ paths, job: "bot" })
			.set("bot/x", "fixture-value")
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as Error).message).toContain("redirect");
		expect(fake.trapRequests).toEqual([]);
	});

	it("page code", async () => {
		const fake = daemon();

		const failure = await mintPageCode({
			port: fake.handle.port,
			sessionId: "s1",
		}).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as Error).message).toContain("redirect");
		expect(fake.trapRequests).toEqual([]);
	});

	it("CLI session lookup", async () => {
		const fake = daemon();

		const failure = await resolveCliSession(undefined, paths, {}).catch(
			(error: unknown) => error,
		);

		expect(failure).toBeInstanceOf(DgCliError);
		expect(fake.daemonPaths).toContain(CHAT_SESSIONS_LOCAL_PATH);
		expect(fake.trapRequests).toEqual([]);
	});
});
