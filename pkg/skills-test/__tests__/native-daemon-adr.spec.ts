import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { lintCommand } from "../../skills-cli/src/adr/lint";
import { loadRecords, matchCovers, type AdrRecord } from "../../skills-cli/src/adr/records";
import { REPO_ROOT } from "./test-support";

setDefaultTimeout(60_000);

const records = loadRecords(REPO_ROOT);
const byNumber = (number: string): AdrRecord => {
	const record = records.find((r) => r.number === number);
	if (!record) throw new Error(`no record ${number}`);
	return record;
};
const NATIVE = "native/src/Dg.Daemon/";
const both = (record: AdrRecord): string => `${record.adrText ?? ""}\n${record.decisionText ?? ""}`;

describe("ADR 0070 The daemon runs native", () => {
	test("exists as a paired record that links 0058 and 0067", () => {
		const record = byNumber("0070");
		expect(record.title).toBe("The daemon runs native");
		expect(record.adrText).not.toBeNull();
		expect(record.decisionText).not.toBeNull();
		for (const text of [record.adrText, record.decisionText] as string[]) {
			expect(text).toContain("0058-dg-moves-to-c-nativeaot-in-stages.md");
			expect(text).toContain("0067-the-phone-listener-runs-native.md");
		}
	});

	test("states the gate, the stamp, the breaker, the v16 schema rule and the 30 MB budget", () => {
		const text = both(byNumber("0070"));
		for (const word of ["DG_DAEMON_NATIVE", "stamp", "breaker", "v16", "30 MB", "0018"]) expect(text).toContain(word);
	});

	test("states the change to decision 0018 and leaves 0018 a Deprecated record with a link", () => {
		const old = byNumber("0018");
		expect(old.status).toBe("Deprecated");
		for (const text of [old.adrText, old.decisionText] as string[]) {
			expect(text).toContain("superseded in part by 0070");
			expect(text).toContain("0070-the-daemon-runs-native.md");
		}
	});

	test("ADR 0058 names the host type and the DaemonCommands.Create pattern, not the AddX extension", () => {
		const text = both(byNumber("0058"));
		expect(text).toContain("0070");
		expect(text).toContain("DaemonCommands.Create(");
		expect(byNumber("0058").decisionText).not.toContain("AddX(this IServiceCollection)");
	});

	test("is listed in the ADR table of contents and the decision index", async () => {
		expect(await Bun.file(join(REPO_ROOT, "docs/adr/toc.md")).text()).toContain("0070");
		expect(await Bun.file(join(REPO_ROOT, ".agents/decisions/README.md")).text()).toContain("| 0070 |");
	});
});

describe("dg adr relevant for the native daemon", () => {
	const relevant = (file: string): string[] => matchCovers(records, [file], REPO_ROOT).map((r) => r.number);

	test("lists 0070 and 0002 for DaemonCommands.cs", () => {
		const numbers = relevant(`${NATIVE}DaemonCommands.cs`);
		expect(numbers).toContain("0070");
		expect(numbers).toContain("0002");
	});

	test.each(["0002", "0004", "0018", "0039", "0043"])("decision %s covers a native/src/Dg.Daemon path", (number) => {
		const covered = byNumber(number).covers.filter((c) => c.startsWith(NATIVE));
		expect(covered.length).toBeGreaterThan(0);
	});

	test("lists the Deprecated card 0018 and the Proposed card 0039 for a path each covers", () => {
		for (const [number, status] of [["0018", "Deprecated"], ["0039", "Proposed"]] as const) {
			const record = byNumber(number);
			expect(record.status).toBe(status);
			const pattern = record.covers.find((c) => c.startsWith(NATIVE)) as string;
			const concrete = pattern.replaceAll("**", "x/y.cs").replaceAll("*", "x");
			expect(relevant(concrete)).toContain(number);
		}
	});
});

describe("dg adr lint --all", () => {
	test("passes over the repository records", async () => {
		expect(await lintCommand(["--all"])).toBe(0);
	});
});
