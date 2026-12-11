import { describe, expect, it } from "bun:test";
import { windowsZoneId } from "../src/windows-zone";

describe("windowsZoneId", () => {
	it.each([
		["America/New_York", "Eastern Standard Time"],
		["America/Los_Angeles", "Pacific Standard Time"],
		["Europe/London", "GMT Standard Time"],
		["Asia/Tokyo", "Tokyo Standard Time"],
		["Europe/Kiev", "FLE Standard Time"],
		["America/Buenos_Aires", "Argentina Standard Time"],
		["Asia/Calcutta", "India Standard Time"],
		["UTC", "UTC"],
	])("maps %s to %s", (iana, windows) => {
		expect(windowsZoneId(iana)).toBe(windows);
	});

	it("falls back to UTC for a zone that is not in the table", () => {
		expect(windowsZoneId("Antarctica/Troll")).toBe("UTC");
	});

	it("falls back to UTC for an empty name", () => {
		expect(windowsZoneId("")).toBe("UTC");
	});
});
