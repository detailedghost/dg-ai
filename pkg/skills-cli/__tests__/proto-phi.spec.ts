import { describe, expect, test } from "bun:test";
import { assertProtoSiteNotListed, scrapePrototype } from "../src/proto/cli";

const LISTED = "https://chart.phi.test/record";
const SITES = () => ["https://phi.test"];

describe("dg proto --ext on a site in pw.phi_sites", () => {
	test("refuses a scrape before any request leaves", async () => {
		const error = await scrapePrototype(LISTED, { phiSites: SITES }).then(
			() => "",
			(caught: Error) => caught.message,
		);

		expect(error).toContain("phi_sites");
		expect(error).not.toContain("requires a dg daemon session");
	});

	test("lets a site that is not listed go on to the request", async () => {
		const error = await scrapePrototype("https://plain.test/page", { phiSites: SITES, session: "no-such-session" }).then(
			() => "",
			(caught: Error) => caught.message,
		);

		expect(error).not.toContain("phi_sites");
	});

	test("refuses when the config cannot be read", () => {
		expect(() =>
			assertProtoSiteNotListed(LISTED, () => {
				throw new Error("bad toml");
			}),
		).toThrow("cannot tell which sites are PHI");
	});

	test("refuses a listed address in the plant phase too", () => {
		expect(() => assertProtoSiteNotListed(LISTED, SITES)).toThrow("is listed in [pw] phi_sites");
	});
});
