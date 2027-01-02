import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { CHAT_JOBS_PATH, DgCliError } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import { redirectingDaemon } from "../../../common/__tests__/utils/redirect-daemon";
import { callDaemon } from "../../src/commands/job-support";
import { cleanupDgHome, freshDgHome } from "../utils/daemon-harness";

const cleanups: (() => void)[] = [];
const saved: Record<string, string | undefined> = {};
let dgHome: string;

beforeEach(() => {
	dgHome = freshDgHome();
	cleanups.push(() => cleanupDgHome(dgHome));
	for (const key of ["DG_HOME", "DG_PORT"]) saved[key] = process.env[key];
	process.env.DG_HOME = dgHome;
	process.env.DG_PORT = "1";
});

afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

describe("callDaemon", () => {
	it.each(["GET", "POST"] as const)("refuses a redirect on %s and sends the owner token nowhere else", async (method) => {
		const fake = redirectingDaemon(resolveDgPaths({ env: { DG_HOME: dgHome } }));
		cleanups.push(fake.stop);

		const failure = await callDaemon(CHAT_JOBS_PATH, method).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as Error).message).toContain("redirect");
		expect(fake.daemonPaths).toContain(CHAT_JOBS_PATH);
		expect(fake.trapRequests).toEqual([]);
	});
});
