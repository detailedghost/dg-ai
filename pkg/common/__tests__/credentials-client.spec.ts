import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CHAT_HEALTH_PATH,
	CHAT_PROTOCOL_VERSION,
	CLI_GRANT_PREFIX_HEADER,
	CLI_GRANT_TOKEN_HEADER,
	CLI_SESSION_ID_HEADER,
	CLI_SESSION_TOKEN_HEADER,
	OWNER_TOKEN_HEADER,
	validateCredentialsCliRequest,
} from "@dg/common";
import {
	createCredentialClient,
	type DgPaths,
	ensureOwnerToken,
	readPidFile,
	resolveCliSession,
	resolveDgPaths,
	writeCredentialGrantToken,
	writePidFileAtomic,
	writeSessionToken,
} from "@dg/common/node";

const sessionId = "fixture-credentials-session";
const token = "fixture-credentials-token";
const grantToken = "fixture-grant-token";
let dgHome: string;
let paths: DgPaths;
let savedToken: string | undefined;

beforeEach(() => {
	dgHome = mkdtempSync(join(tmpdir(), "dg-credentials-client-"));
	paths = resolveDgPaths({ env: { DG_HOME: dgHome } });
	savedToken = process.env.DG_SESSION_TOKEN;
	delete process.env.DG_SESSION_TOKEN;
});

afterEach(() => {
	if (savedToken !== undefined) process.env.DG_SESSION_TOKEN = savedToken;
	rmSync(dgHome, { recursive: true, force: true });
});

function fixtureDaemon(store: Map<string, string>) {
	const requests: Record<string, unknown>[] = [];
	let healthChecks = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request, server) {
			if (new URL(request.url).pathname === CHAT_HEALTH_PATH) {
				healthChecks += 1;
				return Response.json({ instanceId: "fixture-credentials-daemon" });
			}
			const sessionOk =
				request.headers.get(CLI_SESSION_ID_HEADER) === sessionId &&
				request.headers.get(CLI_SESSION_TOKEN_HEADER) === token;
			const grantOk =
				request.headers.get(CLI_GRANT_PREFIX_HEADER) === "consumer" &&
				request.headers.get(CLI_GRANT_TOKEN_HEADER) === grantToken;
			if (!sessionOk && !grantOk)
				return new Response("unauthorized", { status: 401 });
			if (server.upgrade(request)) return;
			return new Response("upgrade required", { status: 400 });
		},
		websocket: {
			message(socket, message) {
				const frame = JSON.parse(String(message)) as Record<string, string> & {
					grant?: unknown;
				};
				requests.push(frame);
				let value: unknown = null;
				if (frame.operation === "set") store.set(frame.name, frame.value);
				if (frame.operation === "get" && store.has(frame.name))
					value = {
						value: store.get(frame.name),
						meta: {},
						updatedAt: "2026-01-01T00:00:00.000Z",
					};
				if (frame.operation === "list")
					value = [...store.keys()].map((name) => ({
						name,
						meta: {},
						updatedAt: "2026-01-01T00:00:00.000Z",
					}));
				if (frame.operation === "delete") value = store.delete(frame.name);
				if (frame.operation === "grant")
					value = { prefix: frame.prefix, path: "/fixture/path" };
				if (frame.operation === "grant-list") value = [];
				if (frame.operation === "approval-sign") value = "c".repeat(64);
				if (frame.operation === "approval-verify") value = frame.mac === "c".repeat(64);
				if (frame.operation === "intake")
					value = {
						url: "http://127.0.0.1:1/secret#code=fixture-code",
						expiresAt: "2030-01-01T00:00:00.000Z",
					};
				socket.send(
					JSON.stringify({
						type: "cli-credentials-result",
						sessionId: frame.grant ? "transport-error" : sessionId,
						requestId: frame.requestId,
						ok: true,
						value,
					}),
				);
			},
		},
	});
	writePidFileAtomic(paths, {
		pid: process.pid,
		port: server.port!,
		instanceId: "fixture-credentials-daemon",
		versions: { package: "1.0.0", protocol: CHAT_PROTOCOL_VERSION },
	});
	writeSessionToken(paths, sessionId, {
		sessionId,
		token,
		cwd: dgHome,
		agentIdentity: "fixture-model",
	});
	return { requests, healthChecks: () => healthChecks, stop: () => server.stop(true) };
}

describe("the identity check of a daemon", () => {
	const claim = (pid: number, instanceId: string) => {
		const handle = readPidFile(paths)!;
		writePidFileAtomic(paths, { ...handle, pid, instanceId });
	};

	it.each([1, process.pid])("serves a grant when the health answer of process id %d names the recorded instance", async (pid) => {
		const daemon = fixtureDaemon(new Map([["consumer/key", "value"]]));
		writeCredentialGrantToken(paths, "consumer", grantToken);
		claim(pid, "fixture-credentials-daemon");
		const client = createCredentialClient({ paths, grant: { prefix: "consumer" } });
		try {
			expect((await client.get("consumer/key"))?.value).toBe("value");
		} finally {
			client.close();
			daemon.stop();
		}
	});

	it.each([1, process.pid])("gives process id %d no grant token and no session when its health answer names another instance", async (pid) => {
		const daemon = fixtureDaemon(new Map([["consumer/key", "value"]]));
		writeCredentialGrantToken(paths, "consumer", grantToken);
		claim(pid, "another-instance");
		const client = createCredentialClient({ paths, grant: { prefix: "consumer" } });
		try {
			await expect(client.get("consumer/key")).rejects.toThrow("dg daemon is not running");
			await expect(resolveCliSession(sessionId, paths)).rejects.toThrow("no live dg daemon pid file was found");
			expect(daemon.requests).toEqual([]);
		} finally {
			client.close();
			daemon.stop();
		}
	});

	it("asks a daemon for its identity once when a session connects", async () => {
		const daemon = fixtureDaemon(new Map([["consumer/key", "value"]]));
		const client = createCredentialClient({ paths, session: sessionId });
		try {
			expect((await client.get("consumer/key"))?.value).toBe("value");
			expect(daemon.healthChecks()).toBe(1);
		} finally {
			client.close();
			daemon.stop();
		}
	});

	it("connects a session to the daemon whose identity it confirmed, even if the pid file changes meanwhile", async () => {
		const daemon = fixtureDaemon(new Map([["consumer/key", "value"]]));
		const confirmed = readPidFile(paths)!;
		writePidFileAtomic(paths, { ...confirmed, port: 1, instanceId: "swapped-in-later" });

		const resolved = await resolveCliSession(sessionId, paths, {}, { verifiedHandle: confirmed });

		expect(resolved.port).toBe(confirmed.port);
		daemon.stop();
	});

	it("gives a session no connection when the health answer names another instance", async () => {
		const daemon = fixtureDaemon(new Map([["consumer/key", "value"]]));
		claim(process.pid, "another-instance");
		const client = createCredentialClient({ paths, session: sessionId });
		try {
			await expect(client.get("consumer/key")).rejects.toThrow("dg daemon is not running");
			expect(daemon.requests).toEqual([]);
		} finally {
			client.close();
			daemon.stop();
		}
	});

	it("gets no grant token when only the target of a redirect names the recorded instance", async () => {
		const dg = fixtureDaemon(new Map());
		const target = readPidFile(paths)!.port;
		const seen: string[] = [];
		const other = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				const { pathname } = new URL(request.url);
				seen.push(pathname);
				return pathname === CHAT_HEALTH_PATH
					? Response.redirect(`http://127.0.0.1:${target}${CHAT_HEALTH_PATH}`, 307)
					: new Response("", { status: 401 });
			},
		});
		writeCredentialGrantToken(paths, "consumer", grantToken);
		writePidFileAtomic(paths, { ...readPidFile(paths)!, pid: 1, port: other.port! });
		const client = createCredentialClient({ paths, grant: { prefix: "consumer" } });
		try {
			await expect(client.get("consumer/key")).rejects.toThrow("dg daemon is not running");
			expect(seen).toEqual([CHAT_HEALTH_PATH]);
		} finally {
			client.close();
			other.stop(true);
			dg.stop();
		}
	});

	it("does not take the owner token to the target of a redirect", async () => {
		const seen: (string | null)[] = [];
		const target = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				seen.push(request.headers.get(OWNER_TOKEN_HEADER));
				return Response.json({ sessions: [] });
			},
		});
		const source = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => Response.redirect(`http://127.0.0.1:${target.port}/`, 307),
		});
		ensureOwnerToken(paths);
		writePidFileAtomic(paths, {
			pid: process.pid,
			port: source.port!,
			instanceId: "fixture-credentials-daemon",
			versions: { package: "1.0.0", protocol: CHAT_PROTOCOL_VERSION },
		});
		try {
			await expect(resolveCliSession(sessionId, paths)).rejects.toThrow();
			expect(seen).toEqual([]);
		} finally {
			source.stop(true);
			target.stop(true);
		}
	});

	it("counts process id 0 as no daemon", async () => {
		const daemon = fixtureDaemon(new Map());
		writePidFileAtomic(paths, { ...readPidFile(paths)!, pid: 0 });
		try {
			await expect(resolveCliSession(sessionId, paths)).rejects.toThrow("no live dg daemon pid file was found");
		} finally {
			daemon.stop();
		}
	});
});

describe("createCredentialClient", () => {
	it("sets, gets, lists and deletes over the authenticated CLI socket", async () => {
		const daemon = fixtureDaemon(new Map());
		const client = createCredentialClient({ paths, session: sessionId });
		try {
			await client.set("consumer/example", "fixture-client-value", {
				provider: "example",
			});
			expect((await client.get("consumer/example"))?.value).toBe(
				"fixture-client-value",
			);
			expect(await client.get("consumer/missing")).toBeUndefined();
			expect((await client.list()).map((entry) => entry.name)).toEqual([
				"consumer/example",
			]);
			expect(await client.delete("consumer/example")).toBe(true);
			expect(daemon.requests[0]).toMatchObject({
				type: "cli-credentials-request",
				operation: "set",
				meta: { provider: "example" },
			});
		} finally {
			client.close();
			daemon.stop();
		}
	});

	it("rejects secret-like meta before anything reaches the daemon", async () => {
		const daemon = fixtureDaemon(new Map());
		const client = createCredentialClient({ paths, session: sessionId });
		try {
			await expect(
				client.set("consumer/example", "fixture-value", {
					accessToken: "fixture-value",
				}),
			).rejects.toThrow(/secret/);
			expect(daemon.requests).toEqual([]);
		} finally {
			client.close();
			daemon.stop();
		}
	});

	describe("approval operations", () => {
		const fields = ["demo", "skill", "src", "commit", "v", "t", "t"];

		it("signs and verifies over the session socket with no key name in the frame", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				const mac = await client.approvalSign("approval", fields);
				expect(mac).toBe("c".repeat(64));
				expect(await client.approvalVerify("approval", fields, mac)).toBe(true);
				expect(await client.approvalVerify("approval", fields, "d".repeat(64))).toBe(false);
				expect(daemon.requests[0]).toMatchObject({ operation: "approval-sign", purpose: "approval", fields });
				expect(daemon.requests[1]).toMatchObject({ operation: "approval-verify", mac });
				expect(daemon.requests[0]).not.toHaveProperty("name");
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("rejects a field with a NUL byte before anything reaches the daemon", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				await expect(client.approvalSign("approval", [...fields.slice(1), "a\u0000b"])).rejects.toThrow(/NUL/);
				expect(daemon.requests).toEqual([]);
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("rejects a wrong field count for the purpose before anything reaches the daemon", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				await expect(client.approvalSign("statcache", fields)).rejects.toThrow(/exactly 3/);
				expect(daemon.requests).toEqual([]);
			} finally {
				client.close();
				daemon.stop();
			}
		});
	});

	describe("intake", () => {
		it("sends the name and meta without any value and returns the page url and expiry", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				const intake = await client.intake("db/pg1", { engine: "postgresql" });

				expect(intake).toEqual({
					url: "http://127.0.0.1:1/secret#code=fixture-code",
					expiresAt: "2030-01-01T00:00:00.000Z",
				});
				expect(daemon.requests).toHaveLength(1);
				expect(daemon.requests[0]).toMatchObject({
					type: "cli-credentials-request",
					operation: "intake",
					name: "db/pg1",
					meta: { engine: "postgresql" },
				});
				expect(daemon.requests[0]).not.toHaveProperty("value");
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("folds the name to lowercase like set does", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				await client.intake("DB/PG1", {});

				expect(daemon.requests[0]?.name).toBe("db/pg1");
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("rejects a bad name and secret-like meta before anything reaches the daemon", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({ paths, session: sessionId });
			try {
				await expect(client.intake("bad name", {})).rejects.toThrow(/credential name/);
				await expect(
					client.intake("db/pg1", { password: "fixture-value" }),
				).rejects.toThrow(/secret/);
				expect(daemon.requests).toEqual([]);
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("does not accept a value on the intake frame", () => {
			const frame = {
				type: "cli-credentials-request",
				requestId: "r1",
				operation: "intake",
				name: "db/pg1",
				meta: {},
			};

			expect(validateCredentialsCliRequest(frame).operation).toBe("intake");
			expect(() =>
				validateCredentialsCliRequest({ ...frame, value: "fixture-value" }),
			).toThrow(/value is not supported/);
			expect(() =>
				validateCredentialsCliRequest({ ...frame, meta: undefined }),
			).toThrow();
		});
	});

	it("names the start command when no daemon pid file exists", async () => {
		const client = createCredentialClient({ paths, session: sessionId });
		await expect(client.list()).rejects.toThrow(
			"dg daemon is not running; start it with dg agent start",
		);
	});

	it("names the start command when the pid file points at a stopped daemon", async () => {
		const daemon = fixtureDaemon(new Map());
		daemon.stop();
		const client = createCredentialClient({ paths, session: sessionId });
		await expect(client.list()).rejects.toThrow(/dg daemon is not running/);
	});

	it("passes grant, revoke and grant-list through", async () => {
		const daemon = fixtureDaemon(new Map());
		const client = createCredentialClient({ paths, session: sessionId });
		try {
			expect(await client.grant("consumer")).toEqual({
				prefix: "consumer",
				path: "/fixture/path",
			});
			expect(await client.listGrants()).toEqual([]);
			await client.revoke("consumer");
			expect(daemon.requests.map((frame) => frame.operation)).toEqual([
				"grant",
				"grant-list",
				"revoke",
			]);
		} finally {
			client.close();
			daemon.stop();
		}
	});

	describe("with a grant", () => {
		it("reads the token file and authenticates the socket and every frame with it", async () => {
			const daemon = fixtureDaemon(
				new Map([["consumer/example", "fixture-granted"]]),
			);
			writeCredentialGrantToken(paths, "consumer", grantToken);
			const client = createCredentialClient({
				paths,
				grant: { prefix: "consumer" },
			});
			try {
				expect(
					await client.resolveCredential("consumer/example"),
				).toEqual({ value: "fixture-granted", source: "store" });
				expect(daemon.requests[0].grant).toEqual({
					prefix: "consumer",
					token: grantToken,
				});
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("explains a missing grant file and still falls back to env", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({
				paths,
				grant: { prefix: "consumer" },
				env: { EXAMPLE_KEY: "fixture-env" },
			});
			try {
				await expect(client.list()).rejects.toThrow(
					"no credential grant for consumer; run dg credentials grant consumer",
				);
				expect(
					await client.resolveCredential("consumer/example", {
						env: ["EXAMPLE_KEY"],
					}),
				).toMatchObject({ source: "env", envName: "EXAMPLE_KEY" });
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("names a refused grant when the daemon is live", async () => {
			const daemon = fixtureDaemon(new Map());
			writeCredentialGrantToken(paths, "consumer", "stale-fixture-token");
			const client = createCredentialClient({
				paths,
				grant: { prefix: "consumer" },
			});
			try {
				await expect(client.list()).rejects.toThrow(/refused the credential grant/);
			} finally {
				client.close();
				daemon.stop();
			}
		});
	});

	describe("resolveCredential", () => {
		it("prefers the store and reports the source", async () => {
			const daemon = fixtureDaemon(
				new Map([["consumer/example", "fixture-stored"]]),
			);
			const client = createCredentialClient({
				paths,
				session: sessionId,
				env: { EXAMPLE_KEY: "fixture-env" },
			});
			try {
				expect(
					await client.resolveCredential("consumer/example", {
						env: ["EXAMPLE_KEY"],
					}),
				).toEqual({ value: "fixture-stored", source: "store" });
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("falls back to the first non-empty env var on a store miss", async () => {
			const daemon = fixtureDaemon(new Map());
			const client = createCredentialClient({
				paths,
				session: sessionId,
				env: { EMPTY_KEY: "", EXAMPLE_KEY: "fixture-env" },
			});
			try {
				expect(
					await client.resolveCredential("consumer/example", {
						env: ["MISSING_KEY", "EMPTY_KEY", "EXAMPLE_KEY"],
					}),
				).toEqual({
					value: "fixture-env",
					source: "env",
					envName: "EXAMPLE_KEY",
				});
				expect(
					await client.resolveCredential("consumer/example"),
				).toBeUndefined();
			} finally {
				client.close();
				daemon.stop();
			}
		});

		it("uses env when the daemon is not running, and surfaces the error otherwise", async () => {
			const withEnv = createCredentialClient({
				paths,
				session: sessionId,
				env: { EXAMPLE_KEY: "fixture-env" },
			});
			expect(
				await withEnv.resolveCredential("consumer/example", {
					env: ["EXAMPLE_KEY"],
				}),
			).toMatchObject({ source: "env" });
			const withoutEnv = createCredentialClient({
				paths,
				session: sessionId,
				env: {},
			});
			await expect(
				withoutEnv.resolveCredential("consumer/example", {
					env: ["EXAMPLE_KEY"],
				}),
			).rejects.toThrow(/dg daemon is not running/);
		});
	});
});
