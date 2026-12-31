import { describe, expect, test } from "bun:test";
import { SSMS_LISTED_ERROR, ssmsPhiRefusal } from "../src/ssms/cli";

describe("ssms and the PHI site list", () => {
	test.each([["https://messages.google.com"], ["https://google.com"], ["http://messages.google.com:8080"]])("refuses to open the browser when %s is listed", (site) => {
		expect(ssmsPhiRefusal([site])).toBe(SSMS_LISTED_ERROR);
	});

	test.each([[[]], [["https://ehr.example.org"]], [["https://mail.google.com"]]])("opens the browser when the list is %j", (sites) => {
		expect(ssmsPhiRefusal(sites)).toBeUndefined();
	});
});
