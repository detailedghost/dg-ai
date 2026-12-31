import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveDgPaths } from "@dg/common/node/dg-paths";
import { main } from "../../src/pw/cli";
import { clientEnv, startFakeDaemon, useTempEnv, useTempScratch } from "../../src/pw/test-support";

useTempScratch();
useTempEnv("DG_HOME");

const breakConfig = (): void => {
	const file = resolveDgPaths({ env: process.env }).configTomlPath;
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, "[pw\nphi_sites = ");
};

const blockConfig = (): void => void mkdirSync(resolveDgPaths({ env: process.env }).configTomlPath, { recursive: true });

describe("pw close while config.toml cannot be read", () => {
	test.each([
		["does not parse", breakConfig],
		["fails in the file system", blockConfig],
	])("closes the browser when the file %s", async (_name, spoil) => {
		spoil();
		const daemon = await startFakeDaemon("web", {}, () => ({ text: "", exitCode: 0 }));
		try {
			const env = clientEnv();
			expect(await main(["-s=web", "close"], env)).toBe(0);
			expect(env.stdout.join("\n")).toContain("closed");
			expect(env.stderr).toEqual([]);
		} finally {
			daemon.dispose();
		}
	});

	test("still refuses every other verb with the config error", async () => {
		breakConfig();
		const env = clientEnv();
		expect(await main(["-s=web", "snapshot"], env)).toBe(1);
		expect(env.stderr.join("\n")).toMatch(/config/i);
	});
});
