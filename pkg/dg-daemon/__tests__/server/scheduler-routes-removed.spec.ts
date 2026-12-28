import { afterEach, describe, expect, it } from "bun:test";
import { DG_CHROME_EXTENSION_ORIGIN } from "@dg/common";
import {
	bootServe,
	cleanupDgHome,
	createCleanupSlot,
	ownerTokenHeader,
	stopServe,
} from "../utils/daemon-harness";

const EXTENSION_ORIGIN = DG_CHROME_EXTENSION_ORIGIN;

const cleanupSlot = createCleanupSlot();

afterEach(() => cleanupSlot.run());

async function boot(): Promise<number> {
	const { dgHome, port, proc } = await bootServe();
	cleanupSlot.set(async () => {
		await stopServe(proc);
		cleanupDgHome(dgHome);
	});
	return port;
}

describe("retired scheduler routes", () => {
	it.each([
		["POST", "/jobs/job-1/run"],
		["GET", "/feed"],
		["POST", "/feed/read-all"],
		["POST", "/feed/item-1/read"],
	])("answers %s %s with 404", async (method, path) => {
		const port = await boot();

		const response = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: {
				Host: `127.0.0.1:${port}`,
				Origin: EXTENSION_ORIGIN,
				...ownerTokenHeader(port),
			},
		});

		expect(response.status).toBe(404);
	});
});
