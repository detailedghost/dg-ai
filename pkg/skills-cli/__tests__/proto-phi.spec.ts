import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scrapePrototype } from "../src/proto/cli";

const message = (caught: Error) => caught.message;

describe("dg proto --ext leaves the PHI decision to the extension", () => {
	test("sends a scrape for any address on to the request, with no check of its own", async () => {
		const error = await scrapePrototype("https://chart.phi.test/record", { session: "no-such-session" }).then(() => "", message);

		expect(error).not.toContain("phi_sites");
		expect(error).not.toContain("PHI");
	});

	test("never reads the PHI list of config.toml in the prototype code", () => {
		const dir = join(import.meta.dir, "..", "src", "proto");
		const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));

		expect(files.length).toBeGreaterThan(0);
		for (const name of files) expect(readFileSync(join(dir, name), "utf8")).not.toMatch(/phi_sites|isPhiSite|phiSites|readDgToml/);
	});
});
