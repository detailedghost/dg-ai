import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR } from "../../../scripts/phone-fixtures";
import { namesFixtureFiles } from "../../../scripts/phone-names-fixtures";

describe("phone name discovery fixtures", () => {
	test("the shared fixtures match what the Bun discovery returns today", async () => {
		const files = await namesFixtureFiles();

		expect(Object.keys(files).sort()).toEqual(["names/discovery.json", "names/rules.json"]);
		for (const [name, content] of Object.entries(files)) {
			expect(readFileSync(join(FIXTURE_DIR, name), "utf8")).toBe(content);
		}
	});
});
