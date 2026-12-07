import { afterEach, describe, expect, it } from "bun:test";
import { resolveCliSession, resolveDgPaths } from "@dg/common/node";
import {
	cleanupDgHome,
	killDaemonByPidFile,
	registerSession,
	sessionCredentials,
	startWithSession,
} from "../utils/daemon-harness";
import { readSessionList } from "../utils/session-list";

let dgHome: string;

afterEach(() => {
	killDaemonByPidFile(dgHome);
	cleanupDgHome(dgHome);
});

describe("session friendly names on a live daemon", () => {
	it("hands back a friendly name when a session registers", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;

		expect(started.bootstrap.friendlyName).toMatch(/^[a-z]+-[a-z]+(-\d+)?$/);
	});

	it("gives two sessions different names", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;

		const second = await registerSession(started.port);

		expect(second.friendlyName).not.toBe(started.bootstrap.friendlyName);
	});

	it("lists the name next to the id in the session list", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;
		const credentials = await sessionCredentials(dgHome, started.bootstrap.sessionId);

		const listed = await readSessionList(started.port, credentials);

		expect(listed).toContainEqual(
			expect.objectContaining({
				sessionId: started.bootstrap.sessionId,
				friendlyName: started.bootstrap.friendlyName,
			}),
		);
	});

	it("lets the CLI resolve a session by its friendly name", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;
		await registerSession(started.port);
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });

		const resolved = await resolveCliSession(started.bootstrap.friendlyName, paths, {});

		expect(resolved.sessionId).toBe(started.bootstrap.sessionId);
		expect(resolved.friendlyName).toBe(started.bootstrap.friendlyName);
	});

	it("lets DG_SESSION_ID hold a friendly name", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;
		const second = await registerSession(started.port);
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });

		const resolved = await resolveCliSession(undefined, paths, {
			DG_SESSION_ID: second.friendlyName,
		});

		expect(resolved.sessionId).toBe(second.sessionId);
	});

	it("still resolves a session by its id", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });

		const resolved = await resolveCliSession(started.bootstrap.sessionId, paths, {});

		expect(resolved.sessionId).toBe(started.bootstrap.sessionId);
	});

	it("rejects a name no live session holds", async () => {
		const started = await startWithSession();
		dgHome = started.dgHome;
		const paths = resolveDgPaths({ env: { DG_HOME: dgHome } });

		await expect(resolveCliSession("no-such-name", paths, {})).rejects.toThrow(
			/no usable session no-such-name/,
		);
	});
});
