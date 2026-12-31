import { describe, expect, it } from "bun:test";
import { phiCookieListed } from "../src/utils/phi-cookie";

describe("phiCookieListed", () => {
	const sites = ["https://ehr.example.org"];

	it("reads the host of a cookie that names a url and no domain", () => {
		expect(phiCookieListed({ url: "https://ehr.example.org/chart" }, sites)).toBe(true);
		expect(phiCookieListed({ url: "https://other.example.com/" }, sites)).toBe(false);
	});

	it("reads the domain", () => {
		expect(phiCookieListed({ domain: ".example.org" }, sites)).toBe(true);
		expect(phiCookieListed({ domain: "other.example.com" }, sites)).toBe(false);
	});

	it("lists no host-only cookie of an unlisted parent host, which a browser never sends to the listed host", () => {
		expect(phiCookieListed({ domain: "example.org" }, sites)).toBe(false);
		expect(phiCookieListed({ url: "https://example.org/" }, sites)).toBe(false);
		expect(phiCookieListed({ domain: "ehr.example.org" }, sites)).toBe(true);
		expect(phiCookieListed({ domain: "app.ehr.example.org" }, sites)).toBe(true);
	});

	it("counts a cookie whose host cannot be told as listed", () => {
		expect(phiCookieListed({ url: "not an address" }, sites)).toBe(true);
		expect(phiCookieListed({}, sites)).toBe(true);
	});

	it("lists nothing for an empty list", () => {
		expect(phiCookieListed({ url: "not an address" }, [])).toBe(false);
	});
});
