import { describe, expect, it } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPLETION_SHELLS, completionScript } from "@dg/common/completion";
import { runCommandsFixtures } from "../../../../scripts/daemon-commands-fixtures";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const DATA_DIR = join(ROOT, "pkg", "common", "data");
const COMMANDS_DIR = join(DAEMON_FIXTURE_DIR, "commands");
const AUTOSTART_DIR = join(DAEMON_FIXTURE_DIR, "autostart");
const PREFIXES = ["lifecycle-", "autostart-", "completion-", "job-"];

const REQUIRED = [
	"status-no-daemon",
	"status-silent-daemon",
	"status-nested-empty-array-and-non-ascii",
	"start-live-daemon",
	"start-live-daemon-json",
	"start-live-daemon-other-version",
	"start-wsl-nat",
	"stop-pid-not-signalable",
	"stop-dead-pid",
	"stop-silent-without-force",
	"stop-force-win32",
	"restart-started-line",
	"autostart-wsl-task-xml",
	"autostart-unmanaged-hand-over-hint",
	"autostart-unmanaged-stop-first-hint",
	"autostart-program-missing",
	"autostart-unit-current",
	"origin-show-none",
	"origin-clear",
	"sessions-clear-0",
	"sessions-clear-1",
	"sessions-clear-2",
	"completion-bash",
	"completion-zsh",
	"completion-fish",
];

type Case = { name: string; argv: string[]; expect: { stdout: string; stderr: string; exit: number } };
type UnitCase = { name: string; kind: string; bytesBase64?: string; text?: string };

const commandFiles = (): string[] => (existsSync(COMMANDS_DIR) ? readdirSync(COMMANDS_DIR).filter((name) => name.endsWith(".json")) : []);
const cases = (): Case[] =>
	commandFiles().flatMap((file) => (JSON.parse(readFileSync(join(COMMANDS_DIR, file), "utf8")) as { cases: Case[] }).cases);

function stage(): { dir: string; commands: string; autostart: string; data: string } {
	const dir = mkdtempSync(join(tmpdir(), "dg-commands-fixtures-"));
	const commands = join(dir, "commands");
	const autostart = join(dir, "autostart");
	const data = join(dir, "data");
	cpSync(COMMANDS_DIR, commands, { recursive: true });
	cpSync(AUTOSTART_DIR, autostart, { recursive: true });
	cpSync(DATA_DIR, data, { recursive: true });
	return { dir, commands, autostart, data };
}

describe("pkg/common/data/dg-completion files", () => {
	it.each([...COMPLETION_SHELLS])("holds completionScript(%s, dg) byte for byte", (shell) => {
		expect(readFileSync(join(DATA_DIR, `dg-completion.${shell}`), "utf8")).toBe(completionScript(shell, "dg"));
	});
});

describe("pkg/common/fixtures/daemon/commands", () => {
	it("names every file after its verb group", () => {
		expect(commandFiles().length).toBeGreaterThan(0);
		for (const file of commandFiles()) expect(PREFIXES.some((prefix) => file.startsWith(prefix))).toBe(true);
	});

	it("holds each row the contract names, once", () => {
		const names = cases().map((item) => item.name);

		for (const name of REQUIRED) expect(names).toContain(name);
		expect(new Set(names).size).toBe(names.length);
	});

	it("records the status row with a nested empty array and a non-ASCII string as JSON.stringify prints it", () => {
		const row = cases().find((item) => item.name === "status-nested-empty-array-and-non-ascii");

		expect(row?.expect.stdout).toMatch(/\[\]/);
		expect(row?.expect.stdout).toMatch(/[^\x00-\x7f]/);
		expect(row?.expect.exit).toBe(0);
	});

	it("records the wsl task row with the UTF-16 byte order mark", () => {
		const row = cases().find((item) => item.name === "autostart-wsl-task-xml") as unknown as { expect: { files: Record<string, { base64: string }> } };
		const xml = Object.values(row.expect.files).find((file) => file.base64 !== undefined);

		expect(Buffer.from(xml?.base64 ?? "", "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
	});
});

describe("pkg/common/fixtures/daemon/autostart", () => {
	const units = (): UnitCase[] =>
		existsSync(join(AUTOSTART_DIR, "autostart-units.json"))
			? (JSON.parse(readFileSync(join(AUTOSTART_DIR, "autostart-units.json"), "utf8")) as { cases: UnitCase[] }).cases
			: [];

	it("holds a unit for each platform kind and the Windows task bytes with their byte order mark", () => {
		const kinds = new Set(units().map((item) => item.kind));

		for (const kind of ["systemd", "launchd", "task", "task-bytes"]) expect(kinds.has(kind)).toBe(true);
		const bytes = units().find((item) => item.kind === "task-bytes");
		expect(Buffer.from(bytes?.bytesBase64 ?? "", "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
	});

	it("holds the argv rows of the restart and stop builders", () => {
		expect(existsSync(join(AUTOSTART_DIR, "autostart-commands.json"))).toBe(true);
	});
});

describe("scripts/daemon-commands-fixtures.ts", () => {
	it("is one entry of the scripts/daemon-fixtures.ts registry", () => {
		expect(readFileSync(join(ROOT, "scripts", "daemon-fixtures.ts"), "utf8")).toContain("daemon-commands-fixtures");
	});

	it("exits 0 on a copy of the committed files with --check", async () => {
		const staged = stage();
		try {
			const code = await runCommandsFixtures({ check: true, fixtureDir: staged.commands, autostartDir: staged.autostart, dataDir: staged.data });

			expect(code).toBe(0);
		} finally {
			rmSync(staged.dir, { recursive: true, force: true });
		}
	}, 600_000);

	it("exits 1 with --check when completionScript changes and a dg-completion data file does not", async () => {
		const staged = stage();
		try {
			const code = await runCommandsFixtures({
				check: true,
				fixtureDir: staged.commands,
				autostartDir: staged.autostart,
				dataDir: staged.data,
				completionScript: (shell, program) => `${completionScript(shell, program)}# changed\n`,
			});

			expect(code).toBe(1);
		} finally {
			rmSync(staged.dir, { recursive: true, force: true });
		}
	}, 600_000);

	it("exits 1 with --check when a data file was edited by hand", async () => {
		const staged = stage();
		try {
			writeFileSync(join(staged.data, "dg-completion.zsh"), "edited\n");

			const code = await runCommandsFixtures({ check: true, fixtureDir: staged.commands, autostartDir: staged.autostart, dataDir: staged.data });

			expect(code).toBe(1);
		} finally {
			rmSync(staged.dir, { recursive: true, force: true });
		}
	}, 600_000);

	it("writes the three data files without --check", async () => {
		const staged = stage();
		try {
			for (const shell of COMPLETION_SHELLS) rmSync(join(staged.data, `dg-completion.${shell}`));

			const code = await runCommandsFixtures({ check: false, fixtureDir: staged.commands, autostartDir: staged.autostart, dataDir: staged.data });

			expect(code).toBe(0);
			for (const shell of COMPLETION_SHELLS) expect(readFileSync(join(staged.data, `dg-completion.${shell}`), "utf8")).toBe(completionScript(shell, "dg"));
		} finally {
			rmSync(staged.dir, { recursive: true, force: true });
		}
	}, 600_000);
});

describe("native/src/Dg.Daemon/Dg.Daemon.csproj", () => {
	const project = (): string => readFileSync(join(ROOT, "native", "src", "Dg.Daemon", "Dg.Daemon.csproj"), "utf8");

	it("embeds the three completion scripts", () => {
		for (const shell of COMPLETION_SHELLS) expect(project()).toContain(`dg-completion.${shell}`);
	});

	it("names scripts/daemon-commands-fixtures.ts in the build error for a missing completion file", () => {
		expect(project()).toContain("scripts/daemon-commands-fixtures.ts");
	});
});
