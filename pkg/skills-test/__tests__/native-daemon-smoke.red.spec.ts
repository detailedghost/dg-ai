import { describe, expect, test } from "bun:test";
import { checkDaemonImage } from "../../../scripts/native-daemon-smoke";

describe("checkDaemonImage on a case-insensitive Windows image name", () => {
	test("accepts an upper-case dg.exe in the native step", () => {
		expect(checkDaemonImage("DG.EXE", "native")).toBeNull();
	});

	test("accepts an upper-case dg-core.exe in the DG_DAEMON_NATIVE=0 step", () => {
		expect(checkDaemonImage("DG-CORE.EXE", "bun")).toBeNull();
	});
});
