import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { toPlanMarkdown } from "@dg/common";
import { runVerify } from "../src/demo/cli";
import { useTempEnv } from "../src/pw/test-support";

const home = useTempEnv("DG_HOME");
const plans = useTempEnv("DG_TEST_PLANS");

const planAt = (startUrl: string): string => {
	const file = path.join(plans.dir, "plan.md");
	writeFileSync(file, toPlanMarkdown({ title: "t", startUrl, steps: [{ selector: "body", title: "a", body: "b" }] }));
	return file;
};

const configure = (text: string): void => {
	mkdirSync(path.join(home.dir, "config"), { recursive: true });
	writeFileSync(path.join(home.dir, "config", "config.toml"), text);
};

async function verifyRuns(startUrl: string, ext: boolean): Promise<boolean> {
	let ran = false;
	await runVerify(planAt(startUrl), { ext }, { verify: async () => ((ran = true), { ok: true, findings: [] }) });
	return ran;
}

describe("demo --verify with a plan on a PHI site", () => {
	test.each([false, true])("does not start a browser for a listed start address (ext: %p)", async (ext) => {
		configure('[pw]\nphi_sites = ["https://ehr.test"]\n');
		expect(await verifyRuns("https://app.ehr.test/chart", ext)).toBe(false);
	});

	test.each([false, true])("does not start a browser when the list cannot be read (ext: %p)", async (ext) => {
		configure("[pw\nphi_sites = ");
		expect(await verifyRuns("https://ok.test/", ext)).toBe(false);
	});

	test.each([false, true])("starts a browser for an open address (ext: %p)", async (ext) => {
		configure('[pw]\nphi_sites = ["https://ehr.test"]\n');
		expect(await verifyRuns("https://ok.test/", ext)).toBe(true);
	});
});
