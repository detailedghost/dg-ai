import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_START_PATH, DgCliError } from "@dg/common";
import { resolveDgPaths } from "@dg/common/node";
import { redirectingDaemon } from "../../common/__tests__/utils/redirect-daemon";
import { cmdStart } from "../src/start";

const cleanups: (() => void)[] = [];
const saved: Record<string, string | undefined> = {};
let dgHome: string;

beforeEach(() => {
	dgHome = mkdtempSync(join(tmpdir(), "dg-start-redirect-"));
	cleanups.push(() => rmSync(dgHome, { recursive: true, force: true }));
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

describe("dg agent start", () => {
	it("refuses a redirect on session registration and sends the owner token nowhere else", async () => {
		const fake = redirectingDaemon(resolveDgPaths({ env: { DG_HOME: dgHome } }));
		cleanups.push(fake.stop);

		const failure = await cmdStart({ json: true }, {
			spawn: () => {
				throw new Error("start must attach to the running fixture");
			},
		}).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DgCliError);
		expect((failure as Error).message).toContain("redirect");
		expect(fake.daemonPaths).toContain(CHAT_START_PATH);
		expect(fake.trapRequests).toEqual([]);
	});
});
