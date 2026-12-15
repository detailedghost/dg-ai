import { describe, expect, test } from "bun:test";
import { readRepoFile } from "./test-support";

const read = (path: string): string => readRepoFile(...path.split("/"));
const OPT_OUT = "DG_DAEMON_NATIVE=0";

describe("the user docs say how the native daemon runs and how to opt out", () => {
	test.each(["docs/jobs-and-services.md", "docs/chat.md", "docs/install.md", "docs/config.md"])("%s names the opt-out", (path) => {
		const text = read(path);
		expect(text).toContain(OPT_OUT);
		expect(text).toContain("daemon.native");
	});
});

describe("docs/DEVELOPER.md build order", () => {
	test("runs the page build, then the daemon fixtures, then the dotnet build", () => {
		const text = read("docs/DEVELOPER.md");
		const pages = text.indexOf("bun pkg/pages/build.ts");
		const fixtures = text.indexOf("bun scripts/daemon-fixtures.ts");
		const dotnet = text.indexOf("dotnet build", fixtures);
		expect(pages).toBeGreaterThan(-1);
		expect(fixtures).toBeGreaterThan(pages);
		expect(dotnet).toBeGreaterThan(fixtures);
	});
});

describe("docs/lean-baseline.md", () => {
	test("has a native daemon row", () => {
		expect(read("docs/lean-baseline.md").split("\n").some((line) => line.startsWith("|") && /native daemon/i.test(line))).toBe(true);
	});
});

describe("docs/runbooks/native-daemon.md", () => {
	const text = (): string => read("docs/runbooks/native-daemon.md");

	test.each([
		OPT_OUT,
		"daemon.native",
		"DG_FRONT=0",
		"/proc",
		"native-starts.json",
		"native-prestart.json",
		"exit 78",
		"exit 127",
		"libe_sqlite3",
		"TZ",
		"stop --force",
		"budget-lower",
		"dg doctor",
		"legacy folder",
	])("covers %s", (word) => {
		expect(text()).toContain(word);
	});

	test("has one line in the runbook index", () => {
		const lines = read("docs/runbooks/INDEX.md").split("\n").filter((line) => line.includes("native-daemon.md"));
		expect(lines).toHaveLength(1);
	});
});

describe(".agents/school/engineering.md", () => {
	test("has one dated line on the dg binary copied alone", () => {
		const lines = read(".agents/school/engineering.md").split("\n").filter((line) => /^- \[\d{4}-\d{2}-\d{2}\]/.test(line) && line.includes("libe_sqlite3"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("dg-core");
		expect(lines[0]).toContain("/proc/<pid>/exe");
	});

	test("stays within 100 lines", () => {
		expect(read(".agents/school/engineering.md").split("\n").length).toBeLessThanOrEqual(101);
	});
});
