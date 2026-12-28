import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	CHAT_JOBS_PATH,
	DG_CHROME_EXTENSION_ORIGIN,
	OWNER_TOKEN_HEADER,
} from "@dg/common";
import { readOwnerToken, resolveDgPaths } from "@dg/common/node";
import {
	bootServe,
	cleanupDgHome,
	createCleanupSlot,
	registerSession,
	stopServe,
} from "../utils/daemon-harness";
import { asContinuous } from "../utils/job-table";

const EXTENSION_ORIGIN = DG_CHROME_EXTENSION_ORIGIN;

const cleanupSlot = createCleanupSlot();

afterEach(() => cleanupSlot.run());

async function boot(declare: (dgHome: string) => unknown = () => ({})) {
	const { dgHome, port, proc } = await bootServe();
	cleanupSlot.set(async () => {
		await fetchAsExtension(port, "bot/stop", "POST");
		await stopServe(proc);
		cleanupDgHome(dgHome);
	});
	const { daemonConfigPath: configPath } = resolveDgPaths({
		env: { DG_HOME: dgHome },
	});
	bootedOwner = ownerHeaders(dgHome);
	mkdirSync(join(configPath, ".."), { recursive: true });
	writeFileSync(configPath, JSON.stringify({ jobs: asContinuous(declare(dgHome) as Record<string, unknown>) }));
	return { dgHome, port };
}

function fetchService(
	port: number,
	path: string,
	method: "GET" | "POST",
	origin?: string,
	extraHeaders: Record<string, string> = {},
): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}${CHAT_JOBS_PATH}/${path}`, {
		method,
		headers: {
			Host: `127.0.0.1:${port}`,
			...(origin ? { Origin: origin } : {}),
			...extraHeaders,
		},
	});
}

let bootedOwner: Record<string, string> = {};

function fetchAsExtension(
	port: number,
	path: string,
	method: "GET" | "POST",
): Promise<Response> {
	return fetchService(port, path, method, EXTENSION_ORIGIN, bootedOwner);
}

function ownerHeaders(dgHome: string): Record<string, string> {
	const owner = readOwnerToken(resolveDgPaths({ env: { DG_HOME: dgHome } }));
	if (owner === undefined) throw new Error("the daemon wrote no owner token");
	return { [OWNER_TOKEN_HEADER]: owner };
}

async function serviceState(port: number): Promise<string> {
	const resp = await fetchAsExtension(port, "", "GET");
	return (await resp.json()).jobs[0].state;
}

const botDecl = (cwd: string) => ({
	bot: {
		argv: [process.execPath, "-e", "setTimeout(() => process.exit(0), 120000)"],
		cwd,
	},
});

describe("GET/POST /jobs", () => {
	it("names the daemon instance beside the jobs so a client can check whose pids it reads", async () => {
		const { port } = await boot(botDecl);

		const listed = await (
			await fetchAsExtension(port, "", "GET")
		).json();
		const health = await (
			await fetch(`http://127.0.0.1:${port}/healthz`)
		).json();

		expect(listed.instanceId).toBe(health.instanceId);
		expect(Array.isArray(listed.jobs)).toBe(true);
	});

	it("lists, starts and stops a declared service for the extension", async () => {
		const { port } = await boot(botDecl);

		const listed = await fetchAsExtension(port, "", "GET");
		expect((await listed.json()).jobs[0]).toMatchObject({
			label: "bot",
			state: "stopped",
		});

		const started = await fetchAsExtension(port, "bot/start", "POST");
		expect(started.status).toBe(200);
		expect(await started.json()).toMatchObject({ state: "running" });

		const again = await fetchAsExtension(port, "bot/start", "POST");
		expect(again.status).toBe(409);

		const stopped = await fetchAsExtension(port, "bot/stop", "POST");
		expect(await stopped.json()).toMatchObject({ state: "stopped" });
	});

	it("answers 404 for a label the config does not declare", async () => {
		const { port } = await boot();
		const resp = await fetchAsExtension(port, "made-up/start", "POST");
		expect(resp.status).toBe(404);
	});

	it("refuses a browser page origin", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(
			port,
			"bot/start",
			"POST",
			"https://evil.example",
		);
		expect(resp.status).toBe(400);
		expect(await serviceState(port)).toBe("stopped");
	});

	it("answers 400 for a malformed percent-encoded label", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchAsExtension(port, "%E0%A4%A/start", "POST");
		expect(resp.status).toBe(400);
	});

	it("refuses a request whose Host is not the loopback authority", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetch(`http://127.0.0.1:${port}${CHAT_JOBS_PATH}`, {
			headers: { Host: "evil.example" },
		});
		expect(resp.status).toBe(400);
	});
});

describe("a /jobs request with the extension Origin and no owner token", () => {
	it("refuses a list", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(port, "", "GET", EXTENSION_ORIGIN);
		expect(resp.status).toBe(403);
		expect(await resp.text()).not.toContain("bot");
	});

	it("refuses a start and starts nothing", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(port, "bot/start", "POST", EXTENSION_ORIGIN);
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("stopped");
	});

	it("refuses a stop and leaves the service running", async () => {
		const { port } = await boot(botDecl);
		await fetchAsExtension(port, "bot/start", "POST");
		const resp = await fetchService(port, "bot/stop", "POST", EXTENSION_ORIGIN);
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("running");
	});

	it("serves the extension Origin that carries the owner token", async () => {
		const { dgHome, port } = await boot(botDecl);
		const resp = await fetchService(port, "", "GET", EXTENSION_ORIGIN, ownerHeaders(dgHome));
		expect(resp.status).toBe(200);
	});
});

describe("a /jobs request with no Origin", () => {
	it("refuses a list with no credential", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(port, "", "GET");
		expect(resp.status).toBe(403);
		expect(await resp.text()).not.toContain("bot");
	});

	it("refuses a start with no credential and starts nothing", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(port, "bot/start", "POST");
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("stopped");
	});

	it("refuses a stop with no credential and leaves the service running", async () => {
		const { port } = await boot(botDecl);
		await fetchAsExtension(port, "bot/start", "POST");
		const resp = await fetchService(port, "bot/stop", "POST");
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("running");
	});

	it("refuses a wrong owner token", async () => {
		const { port } = await boot(botDecl);
		const resp = await fetchService(port, "bot/start", "POST", undefined, {
			[OWNER_TOKEN_HEADER]: "not-the-owner-token",
		});
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("stopped");
	});

	it("refuses a live session token, which is not the owner credential", async () => {
		const { port } = await boot(botDecl);
		const session = await registerSession(port);
		const resp = await fetchService(port, "bot/start", "POST", undefined, {
			Authorization: `Bearer ${session.token}`,
		});
		expect(resp.status).toBe(403);
		expect(await serviceState(port)).toBe("stopped");
	});

	it("serves the owner token, which is what the job CLI sends", async () => {
		const { dgHome, port } = await boot(botDecl);
		const owner = ownerHeaders(dgHome);
		const listed = await fetchService(port, "", "GET", undefined, owner);
		expect(listed.status).toBe(200);
		const started = await fetchService(
			port,
			"bot/start",
			"POST",
			undefined,
			owner,
		);
		expect(started.status).toBe(200);
		expect(await serviceState(port)).toBe("running");
	});
});
