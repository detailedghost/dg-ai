import { describe, expect, test } from "bun:test";
import { DG_TOML_DEFAULTS, DG_TOML_SECTIONS } from "../../common/src/node/dg-toml";
import { readRepoFile } from "./test-support";

const DOC = readRepoFile("docs", "config.md");

const PATTERN_KEYS = [
	"hooks.<id>.<setting>",
	"refs.default_repo",
	"refs.aliases.<name>",
	"inbox.<group>.<setting>",
	"plugins.<name>.enabled",
	"plugins.<name>.source",
	"plugins.<name>.settings",
	"meta.migrated",
];

describe("docs/config.md", () => {
	test("names every section of the schema", () => {
		for (const section of DG_TOML_SECTIONS) expect([section, DOC.includes(`\`${section}.`)]).toEqual([section, true]);
	});

	test("names every key of the schema", () => {
		for (const key of [...Object.keys(DG_TOML_DEFAULTS), ...PATTERN_KEYS]) expect([key, DOC.includes(`\`${key}\``)]).toEqual([key, true]);
	});

	test("has one daemon.native row that names the env values, DG_FRONT, the breaker and the one-shot", () => {
		const rows = DOC.split("\n").filter((line) => line.startsWith("| `daemon."));

		expect(rows).toHaveLength(1);
		const [row = ""] = rows;
		expect(row).toContain("`daemon.native`");
		expect(row).toContain("boolean");
		expect(row).toContain("`true`");
		for (const text of ["DG_DAEMON_NATIVE=0", "DG_DAEMON_NATIVE=1", "DG_FRONT=0"]) expect([text, row.includes(text)]).toEqual([text, true]);
		expect(row.toLowerCase()).toContain("breaker");
		expect(row.toLowerCase()).toContain("one-shot");
	});

	test("has one db.migrate row that names the env var, the default, the age identity need, the one-shot and the runbook", () => {
		const rows = DOC.split("\n").filter((line) => line.startsWith("| `db."));

		expect(rows).toHaveLength(1);
		const [row = ""] = rows;
		expect(row).toContain("`db.migrate`");
		expect(row).toContain("boolean");
		expect(row.split("|").map((cell) => cell.trim())[3]).toBe("`true`");
		for (const text of ["DG_DB_MIGRATE", "age identity", "dg daemon __prestart", "runbooks/dg-db.md", "credentials.db"]) {
			expect([text, row.includes(text)]).toEqual([text, true]);
		}
		for (const text of ["age 1.4.0", "age or later", "needs age and"]) expect([text, row.includes(text)]).toEqual([text, false]);
	});

	test("has one pw.blood row that names the type, the default, the variable and the install rule", () => {
		const rows = DOC.split("\n").filter((line) => line.startsWith("| `pw.blood`"));

		expect(rows).toHaveLength(1);
		const [row = ""] = rows;
		const cells = row.split("|").map((cell) => cell.trim());
		expect(cells[2]).toBe("boolean");
		expect(cells[3]).toBe("`true`");
		for (const text of ["DG_PW_BLOOD", "--scratch", "--browser=chromium", "Blood Browser", "dg does not download Blood Browser"]) {
			expect([text, row.includes(text)]).toEqual([text, true]);
		}
		const lines = DOC.split("\n");
		expect(lines.findIndex((line) => line.startsWith("| `pw.blood`"))).toBe(lines.findIndex((line) => line.startsWith("| `pw.phi_sites`")) + 1);
	});

	test.each([
		["tray.style", "dg"],
		["tray.motion", "full"],
	])("has one %s row that says this release only reads it", (key, fallback) => {
		const rows = DOC.split("\n").filter((line) => line.startsWith(`| \`${key}\``));

		expect(rows).toHaveLength(1);
		const [row = ""] = rows;
		const cells = row.split("|").map((cell) => cell.trim());
		expect(cells[2]).toBe("string");
		expect(cells[3]).toBe(`\`${fallback}\``);
		for (const text of ["taskbar ghost", "dg config set does not write it", "[tray]"]) expect([text, row.includes(text)]).toEqual([text, true]);
	});

	test("lists the tray rows directly after pw.blood", () => {
		const keys = DOC.split("\n").filter((line) => line.startsWith("| `")).map((line) => line.split("`")[1]);

		expect(keys.slice(keys.indexOf("pw.blood"), keys.indexOf("pw.blood") + 3)).toEqual(["pw.blood", "tray.style", "tray.motion"]);
	});

	test("says where each old file went and where its backup is", () => {
		const backups = [
			"<config>/config.json.pre-toml",
			"<config>/cli-only.pre-toml",
			"~/.config/browser-batch/config.json.pre-toml",
			"<state>/inbox/config/organizer.config.json.pre-toml",
			"<config>/ssms/config.yaml.pre-toml",
		];
		for (const backup of backups) expect([backup, DOC.includes(`\`${backup}\``)]).toEqual([backup, true]);
	});
});
