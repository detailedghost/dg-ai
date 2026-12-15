import { describe, expect, it } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHelpFixtures } from "../../../../scripts/daemon-help-fixtures";
import { DAEMON_FIXTURE_DIR } from "../../../../scripts/daemon-fixtures";
import { buildProgram } from "../../src/main";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const TREE_PATH = join(ROOT, "pkg", "common", "data", "daemon-command-tree.json");
const COMPLETION_TREE_PATH = join(ROOT, "pkg", "dg-daemon", "src", "completion-tree.json");
const HELP_DIR = join(DAEMON_FIXTURE_DIR, "help");

type Argument = { name: string; required: boolean; variadic: boolean; choices?: string[]; description?: string };
type Option = {
	short?: string;
	long: string;
	valueName?: string;
	valueRequired?: boolean;
	repeatable: boolean;
	negatable: boolean;
	description: string;
	default?: unknown;
};
type Node = {
	name: string;
	aliases: string[];
	description: string;
	hidden: boolean;
	arguments: Argument[];
	options: Option[];
	commands: Node[];
};
type Case = {
	name: string;
	argv: string[];
	stdoutColumns?: number | null;
	stderrColumns?: number | null;
	stdout: string;
	stderr: string;
	exit: number;
};
type Golden = {
	name: string;
	argv: string[];
	path: string[];
	args: string[];
	options: Record<string, { value: unknown; source: "cli" | "default" }>;
	rawArgs: string[];
	dashDashIndex: number;
};

const tree = (): Node => JSON.parse(readFileSync(TREE_PATH, "utf8")) as Node;

const fixtureFiles = (): string[] =>
	existsSync(HELP_DIR)
		? readdirSync(HELP_DIR).filter((name) => name.endsWith(".json") && name !== "manifest.json" && name !== "parse.json")
		: [];

const cases = (): Case[] =>
	fixtureFiles().flatMap((file) => (JSON.parse(readFileSync(join(HELP_DIR, file), "utf8")) as { cases: Case[] }).cases);

const goldens = (): Golden[] =>
	existsSync(join(HELP_DIR, "parse.json")) ? (JSON.parse(readFileSync(join(HELP_DIR, "parse.json"), "utf8")) as { cases: Golden[] }).cases : [];

function nodes(node: Node, path: string[] = []): { path: string[]; node: Node }[] {
	return [{ path, node }, ...node.commands.flatMap((child) => nodes(child, [...path, child.name]))];
}

const find = (path: string[]): Node => {
	const found = nodes(tree()).find((entry) => entry.path.join(" ") === path.join(" "));
	if (!found) throw new Error(`no node ${path.join(" ")}`);
	return found.node;
};

const argvKey = (argv: string[]): string => JSON.stringify(argv);
const hasArgv = (argv: string[]): boolean => cases().some((item) => argvKey(item.argv) === argvKey(argv));

describe("daemon-command-tree.json", () => {
	it("holds the program name, its description and one node for each command of buildProgram", async () => {
		const program = await buildProgram();

		expect(tree().name).toBe("dg daemon");
		expect(tree().description).toBe(program.description());
		expect(tree().commands.filter((node) => node.name !== "help").map((node) => node.name)).toEqual(program.commands.map((command) => command.name()));
	});

	it("gives every node the same keys", () => {
		for (const { node } of nodes(tree())) {
			expect(Object.keys(node).sort()).toEqual(["aliases", "arguments", "commands", "description", "hidden", "name", "options"]);
		}
	});

	it("holds the implicit help command with an optional command argument in each group", () => {
		for (const path of [[], ["job"], ["autostart"], ["origin"], ["sessions"]]) {
			const help = find(path).commands.find((node) => node.name === "help");
			expect(help?.arguments).toMatchObject([{ name: "command", required: false, variadic: false }]);
		}
		expect(find(["status"]).commands).toEqual([]);
	});

	it("records the short and long flag, the value, the default and the description of job logs --lines", () => {
		const lines = find(["job", "logs"]).options.find((option) => option.long === "--lines");

		expect(lines).toMatchObject({
			short: "-n",
			long: "--lines",
			valueName: "n",
			valueRequired: true,
			repeatable: false,
			negatable: false,
			description: "how many lines to print",
			default: "40",
		});
	});

	it("marks a collecting option as repeatable and a plain flag as taking no value", () => {
		const add = find(["job", "add"]);

		expect(add.options.find((option) => option.long === "--env")).toMatchObject({ repeatable: true, valueName: "NAME" });
		expect(add.options.find((option) => option.long === "--continuous")).toMatchObject({ repeatable: false, negatable: false });
		expect(add.options.find((option) => option.long === "--continuous")?.valueName).toBeUndefined();
	});

	it("records a variadic optional argument and an argument with choices", () => {
		expect(find(["job", "add"]).arguments).toMatchObject([{ name: "command", required: false, variadic: true }]);
		expect(find(["completion"]).arguments).toMatchObject([{ name: "shell", required: true, variadic: false, choices: ["bash", "zsh", "fish"] }]);
	});

	it("names no command or option that completion-tree.json does not name, and no more", () => {
		type Completion = { commands?: Completion[]; options?: { flags: string[] }[]; name: string };
		const completion = JSON.parse(readFileSync(COMPLETION_TREE_PATH, "utf8")) as Completion;
		const shape = (node: Completion | Node): unknown => ({
			name: node.name,
			commands: [...(node.commands ?? [])].filter((child) => child.name !== "help").map(shape).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
		});

		expect(shape(tree())).toEqual(shape(completion));
	});
});

describe("runHelpFixtures", () => {
	it("is one entry of the scripts/daemon-fixtures.ts registry and native.yml runs that script with --check", () => {
		expect(readFileSync(join(ROOT, "scripts", "daemon-fixtures.ts"), "utf8")).toContain("daemon-help-fixtures");
		expect(readFileSync(join(ROOT, ".github", "workflows", "native.yml"), "utf8")).toContain("bun scripts/daemon-fixtures.ts --check");
	});

	it("exits 1 when a Bun command description changes and the tree does not", async () => {
		const program = async () => {
			const built = await buildProgram();
			built.commands.find((command) => command.name() === "stop")?.description("stop the daemon, quickly");
			return built;
		};

		expect(await runHelpFixtures({ check: true, program })).toBe(1);
	}, 600_000);

	it("exits 1 when a Bun option is added to a verb and the tree does not", async () => {
		const program = async () => {
			const built = await buildProgram();
			built.commands.find((command) => command.name() === "status")?.option("--zzz-new", "a new flag");
			return built;
		};

		expect(await runHelpFixtures({ check: true, program })).toBe(1);
	}, 600_000);

	it("exits 1 when a command name of completion-tree.json differs from the program", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-help-completion-"));
		try {
			const copy = join(dir, "completion-tree.json");
			const text = readFileSync(COMPLETION_TREE_PATH, "utf8").replace('"name": "restart"', '"name": "restarts"');
			expect(text).not.toBe(readFileSync(COMPLETION_TREE_PATH, "utf8"));
			writeFileSync(copy, text);

			expect(await runHelpFixtures({ check: true, completionTreePath: copy })).toBe(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 600_000);

	it("exits 1 when one fixture file differs from what the Bun program prints", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-help-fixtures-"));
		try {
			cpSync(HELP_DIR, join(dir, "help"), { recursive: true });
			const file = fixtureFiles()[0] as string;
			const path = join(dir, "help", file);
			writeFileSync(path, readFileSync(path, "utf8").replace("Usage: dg daemon", "Usage: dg daemonx"));

			expect(await runHelpFixtures({ check: true, fixtureDir: join(dir, "help") })).toBe(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 600_000);

	it("exits 0 when the tree and every fixture match the Bun program", async () => {
		expect(await runHelpFixtures({ check: true })).toBe(0);
	}, 900_000);
});

describe("the help fixtures on disk", () => {
	it("hold a --help and a -h case at stdout width 40, 80 and 120 for every node of the tree", () => {
		const all = cases();
		expect(all.length).toBeGreaterThan(0);
		for (const { path } of nodes(tree())) {
			for (const flag of ["--help", "-h"]) {
				for (const width of [40, 80, 120]) {
					const found = all.some(
						(item) =>
							argvKey(item.argv) === argvKey([...path, flag]) &&
							(item.stdoutColumns === width || (width === 80 && (item.stdoutColumns ?? null) === null)),
					);
					expect({ path, flag, width, found }).toEqual({ path, flag, width, found: true });
				}
			}
		}
	});

	it("record a help case at 40 and at 120 only through a terminal on the stream that the text goes to", () => {
		for (const item of cases().filter((entry) => typeof entry.stdoutColumns === "number")) {
			expect(item.exit).toBe(0);
			expect(item.stdout.length).toBeGreaterThan(0);
		}
		for (const item of cases().filter((entry) => typeof entry.stderrColumns === "number")) {
			expect(item.exit).toBe(1);
			expect(item.stderr.length).toBeGreaterThan(0);
		}
	});

	it("hold unique case names", () => {
		const names = cases().map((item) => item.name);

		expect(new Set(names).size).toBe(names.length);
	});

	it("hold the usage errors of each verb: an unknown option, a near-miss option and a missing, an excess and a valueless argument", () => {
		const verbs = nodes(tree()).filter((entry) => entry.path.length > 0 && entry.node.commands.length === 0 && entry.path.at(-1) !== "help");
		for (const { path } of verbs) {
			const own = cases().filter((item) => item.exit === 1 && argvKey(item.argv.slice(0, path.length)) === argvKey(path));
			expect(own.some((item) => item.stderr.startsWith("error: unknown option '--"))).toBe(true);
			expect(own.some((item) => item.stderr.includes("(Did you mean --"))).toBe(true);
			if (path.join(" ") !== "job add") expect(own.some((item) => item.stderr.startsWith("error: too many arguments"))).toBe(true);
		}
		expect(cases().some((item) => item.stderr.startsWith("error: missing required argument"))).toBe(true);
		expect(cases().some((item) => item.stderr.includes("argument missing"))).toBe(true);
		expect(hasArgv(["job", "logs", "--lines="])).toBe(true);
		expect(hasArgv(["job", "logs", "x", "--lines"])).toBe(true);
		expect(hasArgv(["status", "extra"])).toBe(true);
	});

	it("hold an unknown and a near-miss command for each group", () => {
		for (const group of [[], ["job"], ["autostart"], ["origin"], ["sessions"]]) {
			const own = cases().filter((item) => item.exit === 1 && argvKey(item.argv.slice(0, group.length)) === argvKey(group));
			expect(own.some((item) => /^error: unknown command '[^']+'\n\n/.test(item.stderr))).toBe(true);
			expect(own.some((item) => /^error: unknown command '[^']+'\n\(Did you mean /.test(item.stderr))).toBe(true);
		}
	});

	it("hold the named top-level forms", () => {
		for (const argv of [
			["help"],
			["help", "job", "logs"],
			["help", "bogus"],
			["job", "help", "logs"],
			["--json"],
			["serve", "x"],
			["serve", "--help"],
			["--version"],
			["--version", "x"],
			["-V"],
			["job", "--version"],
			["completion"],
			["completion", "nope"],
		]) {
			expect({ argv, found: hasArgv(argv) }).toEqual({ argv, found: true });
		}
	});

	it("give the commander texts for the named cases", () => {
		const by = (argv: string[]) => cases().find((item) => argvKey(item.argv) === argvKey(argv)) as Case;

		expect(by(["serve", "x"])).toMatchObject({ exit: 1 });
		expect(by(["serve", "x"]).stderr.startsWith("error: too many arguments for 'serve'. Expected 0 arguments but got 1: x.\n\nUsage: dg daemon serve [options]\n")).toBe(true);
		expect(by(["serve", "--help"]).stdout.startsWith("Usage: dg daemon serve [options]\n")).toBe(true);
		expect(by(["--version"])).toMatchObject({ stdout: "9.9.9-fixture\n", stderr: "", exit: 0 });
		expect(by(["--version", "x"]).stderr.startsWith("error: unknown option '--version'\n\nUsage: dg daemon [options] [command]\n")).toBe(true);
		expect(by(["-V"]).stderr.startsWith("error: unknown option '-V'\n")).toBe(true);
		expect(by(["help", "bogus"])).toMatchObject({ exit: 1, stdout: "" });
		expect(by(["job", "logs", "--help"]).stdout.startsWith("Usage: dg daemon job logs [options] <name>\n")).toBe(true);
	});
});

describe("the parse goldens on disk", () => {
	const forms: ReadonlyArray<readonly [string, (item: Golden) => boolean]> = [
		["-- cmd args", (item) => item.argv.includes("--") && item.path.join(" ") === "job add" && item.dashDashIndex >= 0],
		["one positional source with flags", (item) => item.path.join(" ") === "job add" && item.dashDashIndex === -1 && item.args.length === 1 && Object.keys(item.options).length > 0],
		["--name=x", (item) => item.argv.some((word) => word.startsWith("--name="))],
		["repeated --env", (item) => item.argv.filter((word) => word === "--env").length >= 2 && Array.isArray(item.options.env?.value)],
		["-n3", (item) => item.argv.includes("-n3") && item.options.lines?.value === "3"],
		["-fn 5", (item) => item.argv.includes("-fn") && item.options.follow?.value === true && item.options.lines?.value === "5"],
		["--lines=5", (item) => item.argv.includes("--lines=5") && item.options.lines?.source === "cli"],
	];

	it.each(forms)("holds a golden for the %s form", (_name, matches) => {
		expect(goldens().some(matches)).toBe(true);
	});

	it("gives each option value its source, and a default its default source", () => {
		for (const item of goldens()) {
			for (const option of Object.values(item.options)) expect(["cli", "default"]).toContain(option.source);
		}
		const logs = goldens().find((item) => item.path.join(" ") === "job logs" && item.argv.includes("--lines=5"));
		expect(logs?.options.follow).toBeUndefined();
		expect(goldens().some((item) => Object.values(item.options).some((option) => option.source === "default"))).toBe(true);
	});

	it("keep the raw args as given and the index of the bare double dash", () => {
		for (const item of goldens()) {
			expect(item.rawArgs).toEqual(item.argv);
			expect(item.dashDashIndex).toBe(item.argv.indexOf("--"));
		}
	});
});
