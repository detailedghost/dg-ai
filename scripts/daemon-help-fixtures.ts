import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Argument, Command, Option } from "commander";
import { buildProgram } from "../pkg/dg-daemon/src/main";
import { DAEMON_FIXTURE_DIR } from "./daemon-fixtures";

const ROOT = join(import.meta.dir, "..");
const ENTRY = join(ROOT, "pkg", "dg-daemon", "src", "index.ts");
const TREE_PATH = join(ROOT, "pkg", "common", "data", "daemon-command-tree.json");
const COMPLETION_TREE_PATH = join(ROOT, "pkg", "dg-daemon", "src", "completion-tree.json");
const HELP_DIR = join(DAEMON_FIXTURE_DIR, "help");
const FIXTURE_VERSION = "9.9.9-fixture";
export const WIDTHS = [40, 120] as const;
const CONCURRENCY = 8;

type TreeArgument = { name: string; required: boolean; variadic: boolean; choices?: string[]; description?: string; default?: string };
type TreeOption = {
	short?: string;
	long: string;
	valueName?: string;
	valueRequired?: boolean;
	repeatable: boolean;
	negatable: boolean;
	description: string;
	default?: string;
};
export type TreeNode = {
	name: string;
	aliases: string[];
	description: string;
	hidden: boolean;
	arguments: TreeArgument[];
	options: TreeOption[];
	commands: TreeNode[];
	action?: true;
};
export type Spec = { name: string; argv: string[]; stdoutColumns: number | null; stderrColumns: number | null };
export type Case = Spec & { stdout: string; stderr: string; exit: number };
type Walked = Command & {
	_hidden: boolean;
	_aliases: string[];
	_lifeCycleHooks: Record<string, unknown[]>;
	_getHelpCommand(): Command | null;
	_actionHandler: unknown;
	registeredArguments: readonly Argument[];
	options: readonly Option[];
	rawArgs: string[];
};
type WalkedOption = Option & { parseArg?: (value: string, previous: unknown) => unknown };
type WalkedArgument = Argument & { parseArg?: unknown; argChoices?: string[] };

export type HelpFixtureOptions = {
	check: boolean;
	treePath?: string;
	fixtureDir?: string;
	completionTreePath?: string;
	program?: () => Promise<Command>;
};

export const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

const unsupported = (where: string, what: string): never => {
	throw new Error(`daemon-help-fixtures: ${where} uses ${what}, which the native parser does not support`);
};

function collects(option: WalkedOption): boolean {
	const parse = option.parseArg;
	if (parse === undefined) return false;
	return JSON.stringify(parse("a", undefined)) === '["a"]' && JSON.stringify(parse("b", ["a"])) === '["a","b"]';
}

export function optionOf(option: WalkedOption, where: string): TreeOption {
	if (!option.long) unsupported(where, `the short-only option ${option.flags}`);
	if (option.optional && !option.required) unsupported(where, `the optional value of ${option.flags}`);
	if (option.negate) unsupported(where, `the negatable option ${option.flags}`);
	if (option.mandatory) unsupported(where, `the mandatory option ${option.flags}`);
	if (option.argChoices) unsupported(where, `the choices of ${option.flags}`);
	if (option.envVar !== undefined || option.presetArg !== undefined) unsupported(where, `the env or preset of ${option.flags}`);
	if (option.defaultValue !== undefined && typeof option.defaultValue !== "string") unsupported(where, `a non-string default of ${option.flags}`);
	if (option.parseArg !== undefined && !collects(option)) unsupported(where, `a custom parser of ${option.flags}`);
	const valueName = option.required ? /<(.+)>$/.exec(option.flags)?.[1] : undefined;
	const tree: TreeOption = {
		...(option.short ? { short: option.short } : {}),
		long: option.long as string,
		...(valueName !== undefined ? { valueName, valueRequired: true } : {}),
		repeatable: collects(option) || Boolean(option.variadic),
		negatable: false,
		description: option.description,
		...(option.defaultValue !== undefined ? { default: option.defaultValue as string } : {}),
	};
	const flags = `${tree.short ? `${tree.short}, ` : ""}${tree.long}${valueName !== undefined ? ` <${valueName}>` : ""}`;
	if (flags !== option.flags) unsupported(where, `the flags form '${option.flags}'`);
	return tree;
}

function argumentOf(argument: WalkedArgument, where: string): TreeArgument {
	if (argument.defaultValue !== undefined && typeof argument.defaultValue !== "string") unsupported(where, `a non-string default of argument ${argument.name()}`);
	if (argument.defaultValueDescription) unsupported(where, `a default description of argument ${argument.name()}`);
	if (argument.parseArg !== undefined && !argument.argChoices) unsupported(where, `a custom parser of argument ${argument.name()}`);
	return {
		name: argument.name(),
		required: argument.required,
		variadic: argument.variadic,
		...(argument.argChoices ? { choices: [...argument.argChoices] } : {}),
		...(argument.description ? { description: argument.description } : {}),
		...(argument.defaultValue !== undefined ? { default: argument.defaultValue as string } : {}),
	};
}

export function nodeOf(command: Command, where: string): TreeNode {
	const walked = command as Walked;
	if (walked.summary()) unsupported(where, "a summary");
	if ((walked as unknown as { _usage?: string })._usage) unsupported(where, "a custom usage");
	const commands = walked.commands.map((child) => nodeOf(child, `${where} ${child.name()}`));
	const help = walked._getHelpCommand();
	if (help) commands.push(nodeOf(help, `${where} help`));
	return {
		name: walked.name(),
		aliases: [...walked._aliases],
		description: walked.description(),
		hidden: walked._hidden,
		arguments: walked.registeredArguments.map((argument) => argumentOf(argument as WalkedArgument, where)),
		options: walked.options.map((option) => optionOf(option as WalkedOption, where)),
		commands,
		...(commands.length > 0 && walked._actionHandler ? { action: true as const } : {}),
	};
}

export const treeOf = (program: Command): TreeNode => nodeOf(program, program.name());

type Shape = { name: string; options: string[]; commands: Shape[] };
type CompletionNode = { name: string; options?: { flags: string[] }[]; commands?: CompletionNode[] };

const byName = (a: Shape, b: Shape): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

const treeShape = (node: TreeNode): Shape => ({
	name: node.name,
	options: node.options.flatMap((option) => (option.short ? [option.long, option.short] : [option.long])).sort(),
	commands: node.commands.filter((child) => child.name !== "help").map(treeShape).sort(byName),
});

const completionShape = (node: CompletionNode): Shape => ({
	name: node.name,
	options: (node.options ?? []).flatMap((option) => option.flags).sort(),
	commands: (node.commands ?? []).map(completionShape).sort(byName),
});

export function nodes(node: TreeNode, path: string[] = []): { path: string[]; node: TreeNode }[] {
	return [{ path, node }, ...node.commands.flatMap((child) => nodes(child, [...path, child.name]))];
}

export const isGroup = (node: TreeNode): boolean => node.commands.length > 0;

function nearMiss(word: string): string {
	return word.length > 3 ? word.slice(0, -1) : `${word}${word.at(-1)}`;
}

export function verbCases(path: string[], node: TreeNode): Spec[] {
	const at = (suffix: string[], label: string): Spec => ({
		name: `${path.join(" ")} ${label}`,
		argv: [...path, ...suffix],
		stdoutColumns: null,
		stderrColumns: null,
	});
	const required = node.arguments.filter((argument) => argument.required).map(() => "x");
	const cases: Spec[] = [at(["--bogus"], "unknown option"), at(["--hel"], "near-miss help option")];
	const first = node.options[0];
	if (first) cases.push(at([...required, nearMiss(first.long)], "near-miss option"));
	if (required.length > 0) cases.push(at([], "missing argument"));
	if (!node.arguments.some((argument) => argument.variadic)) {
		const filled = node.arguments.map((argument) => argument.choices?.[0] ?? "x");
		cases.push(at([...filled, "extra"], "excess argument"));
	}
	for (const option of node.options.filter((entry) => entry.valueRequired)) {
		cases.push(at([...required, option.long], `option ${option.long} with no value`));
		if (option.short) cases.push(at([...required, option.short], `option ${option.short} with no value`));
	}
	return cases;
}

export function groupCases(path: string[], node: TreeNode): Spec[] {
	const label = path.length === 0 ? "root" : path.join(" ");
	const first = node.commands.find((child) => !child.hidden && child.name !== "help" && child.name.length >= 3) as TreeNode;
	return [
		{ name: `${label} with no verb`, argv: [...path], stdoutColumns: null, stderrColumns: null },
		{ name: `${label} unknown command`, argv: [...path, "zzqqxx"], stdoutColumns: null, stderrColumns: null },
		{ name: `${label} near-miss command`, argv: [...path, nearMiss(first.name)], stdoutColumns: null, stderrColumns: null },
		{ name: `${label} unknown option`, argv: [...path, "--bogus"], stdoutColumns: null, stderrColumns: null },
	];
}

const NAMED: readonly (readonly [string, string[]])[] = [
	["help command", ["help"]],
	["help command for job logs", ["help", "job", "logs"]],
	["help command for an unknown name", ["help", "bogus"]],
	["job help command for logs", ["job", "help", "logs"]],
	["root unknown --json", ["--json"]],
	["serve with an argument", ["serve", "x"]],
	["version alone", ["--version"]],
	["version with an argument", ["--version", "x"]],
	["short version flag", ["-V"]],
	["version inside job", ["job", "--version"]],
	["completion with no shell", ["completion"]],
	["completion with an unknown shell", ["completion", "nope"]],
	["job logs empty lines value", ["job", "logs", "--lines="]],
	["job logs lines with no value after the name", ["job", "logs", "x", "--lines"]],
	["job logs short help after the flag group", ["job", "logs", "-fh"]],
	["status short help before an excess argument", ["status", "-h", "extra"]],
	["job help flag before the verb", ["job", "--help", "logs"]],
	["prestart with an argument", ["__prestart", "x"]],
];

const STDERR_WIDTH: readonly (readonly [string, string[]])[] = [
	["job with no verb", ["job"]],
	["job logs unknown option", ["job", "logs", "--bogus"]],
	["help command for an unknown name", ["help", "bogus"]],
];

function specsFor(tree: TreeNode): Spec[] {
	const specs: Spec[] = [];
	for (const { path, node } of nodes(tree)) {
		const label = path.length === 0 ? "root" : path.join(" ");
		for (const flag of ["--help", "-h"]) {
			specs.push({ name: `${label} ${flag}`, argv: [...path, flag], stdoutColumns: null, stderrColumns: null });
			for (const width of WIDTHS)
				specs.push({ name: `${label} ${flag} at stdout width ${width}`, argv: [...path, flag], stdoutColumns: width, stderrColumns: null });
		}
		if (path.at(-1) === "help") continue;
		specs.push(...(isGroup(node) ? groupCases(path, node) : verbCases(path, node)));
	}
	for (const [name, argv] of NAMED) specs.push({ name, argv, stdoutColumns: null, stderrColumns: null });
	for (const [name, argv] of STDERR_WIDTH) {
		for (const width of WIDTHS) specs.push({ name: `${name} at stderr width ${width}`, argv, stdoutColumns: null, stderrColumns: width });
	}
	const seen = new Set<string>();
	return specs.filter((spec) => {
		const key = `${JSON.stringify(spec.argv)} ${spec.stdoutColumns} ${spec.stderrColumns}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

const PRELOAD = `
const width = (name) => {
	const raw = process.env[name];
	return raw === undefined || raw === "" ? undefined : Number(raw);
};
const terminal = (stream, columns) => {
	if (columns === undefined) return;
	Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
	Object.defineProperty(stream, "columns", { value: columns, configurable: true });
	Object.defineProperty(stream, "hasColors", { value: () => false, configurable: true });
};
terminal(process.stdout, width("DG_HELP_STDOUT_COLUMNS"));
terminal(process.stderr, width("DG_HELP_STDERR_COLUMNS"));
`;

async function record(spec: Spec, scratch: string, preload: string, entry: string): Promise<Case> {
	const home = mkdtempSync(join(scratch, "home-"));
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		DG_HOME: join(home, "dg"),
		DG_PATH_FENCE: home,
		DG_PORT: "1",
		DG_BUILD_VERSION: FIXTURE_VERSION,
		...(spec.stdoutColumns !== null ? { DG_HELP_STDOUT_COLUMNS: String(spec.stdoutColumns) } : {}),
		...(spec.stderrColumns !== null ? { DG_HELP_STDERR_COLUMNS: String(spec.stderrColumns) } : {}),
	};
	const proc = Bun.spawn([process.execPath, "--preload", preload, entry, ...spec.argv], {
		env,
		cwd: ROOT,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	rmSync(home, { recursive: true, force: true });
	if (exit !== 0 && exit !== 1) throw new Error(`daemon-help-fixtures: ${spec.argv.join(" ")} exited ${exit}: ${stderr}`);
	if (exit === 0 && stdout === "") throw new Error(`daemon-help-fixtures: ${spec.argv.join(" ")} printed nothing`);
	return { ...spec, stdout, stderr, exit };
}

export async function recordAll(specs: Spec[], entry: string = ENTRY): Promise<Case[]> {
	const scratch = mkdtempSync(join(tmpdir(), "dg-help-fixtures-"));
	try {
		const preload = join(scratch, "terminal-preload.js");
		writeFileSync(preload, PRELOAD);
		const results: Case[] = new Array(specs.length);
		let next = 0;
		const worker = async () => {
			while (next < specs.length) {
				const index = next++;
				results[index] = await record(specs[index] as Spec, scratch, preload, entry);
			}
		};
		await Promise.all(Array.from({ length: CONCURRENCY }, worker));
		return results;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

const GOLDENS: readonly (readonly [string, string[]])[] = [
	["job add with a command after a bare double dash", ["job", "add", "--name", "x", "--", "cmd", "--flag", "arg"]],
	["job add with one positional source and flags", ["job", "add", "https://example.invalid/repo.git", "--continuous", "--yes"]],
	["job add with name equals", ["job", "add", "x.sh", "--name=x"]],
	["job add with repeated env", ["job", "add", "--env", "A", "--env", "B", "--credential", "c=D", "--", "echo"]],
	["job logs with glued lines", ["job", "logs", "-n3", "x"]],
	["job logs with a flag group and lines", ["job", "logs", "-fn", "5", "x"]],
	["job logs with lines equals", ["job", "logs", "--lines=5", "x"]],
	["job logs with defaults only", ["job", "logs", "x"]],
	["job add with options after a source", ["job", "add", "x.sh", "--every", "15m", "--timeout=5m", "--stop-timeout", "30s"]],
	["stop with a repeated flag", ["stop", "--force", "--force"]],
	["job status with no name", ["job", "status", "--json"]],
	["job status with a dashed name after a bare double dash", ["job", "status", "--json", "--", "-n"]],
];

async function parseGolden(program: () => Promise<Command>, name: string, argv: string[]): Promise<unknown> {
	const built = (await program()) as Walked;
	let captured: Walked | undefined;
	const visit = (command: Walked) => {
		command._lifeCycleHooks = {};
		command.exitOverride();
		command.configureOutput({ writeOut: () => {}, writeErr: () => {} });
		if (command.commands.length === 0) command.action((...args: unknown[]) => void (captured = args.at(-1) as Walked));
		for (const child of command.commands) visit(child as Walked);
	};
	visit(built);
	await built.parseAsync([...argv], { from: "user" });
	if (!captured) throw new Error(`daemon-help-fixtures: golden ${name} reached no action`);
	const path: string[] = [];
	for (let at: Command | null = captured; at?.parent; at = at.parent) path.unshift(at.name());
	const options: Record<string, { value: unknown; source: string }> = {};
	for (const option of captured.options) {
		const key = option.attributeName();
		const value = captured.getOptionValue(key);
		if (value !== undefined) options[key] = { value, source: captured.getOptionValueSource(key) as string };
	}
	return { name, argv, path, args: [...captured.args], options, rawArgs: [...built.rawArgs], dashDashIndex: argv.indexOf("--") };
}

export function compareDir(dir: string, files: Record<string, string>, check: boolean): string[] {
	if (!check) {
		mkdirSync(dir, { recursive: true });
		for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".json") && !(entry in files))) rmSync(join(dir, name));
		for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
		return [];
	}
	if (!existsSync(dir)) return [`${dir} (missing)`];
	const stale = Object.entries(files)
		.filter(([name, text]) => !existsSync(join(dir, name)) || readFileSync(join(dir, name), "utf8") !== text)
		.map(([name]) => name);
	for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".json") && !(entry in files))) stale.push(`${name} (orphan)`);
	return stale;
}

function fileOf(spec: Spec): string {
	const word = spec.argv[0];
	if (word === "job" || word === "autostart" || word === "origin" || word === "sessions") return `${word}.json`;
	return "root.json";
}

const stale = (what: string): number => {
	console.error(`stale help fixtures: ${what}; run bun scripts/daemon-help-fixtures.ts`);
	return 1;
};

export async function runHelpFixtures(options: HelpFixtureOptions): Promise<number> {
	const { check } = options;
	const treePath = options.treePath ?? TREE_PATH;
	const fixtureDir = options.fixtureDir ?? HELP_DIR;
	const program = options.program ?? buildProgram;

	const tree = treeOf(await program());
	const treeText = render(tree);
	if (check && (!existsSync(treePath) || readFileSync(treePath, "utf8") !== treeText)) return stale(treePath);

	const completion = JSON.parse(readFileSync(options.completionTreePath ?? COMPLETION_TREE_PATH, "utf8")) as CompletionNode;
	if (JSON.stringify(treeShape(tree)) !== JSON.stringify(completionShape(completion))) {
		console.error("daemon-help-fixtures: a command or option name of the program differs from pkg/dg-daemon/src/completion-tree.json");
		return 1;
	}
	if (!check) writeFileSync(treePath, treeText);

	const goldens: unknown[] = [];
	for (const [name, argv] of GOLDENS) goldens.push(await parseGolden(program, name, argv));

	const cases = await recordAll(specsFor(tree));
	const files: Record<string, string> = { "parse.json": `{"cases":[\n${goldens.map((golden) => JSON.stringify(golden)).join(",\n")}\n]}\n` };
	const grouped = new Map<string, Case[]>();
	for (const item of cases) grouped.set(fileOf(item), [...(grouped.get(fileOf(item)) ?? []), item]);
	for (const [name, items] of grouped) files[name] = render({ cases: items });

	const changed = compareDir(fixtureDir, files, check);
	if (changed.length > 0) return stale(changed.join(", "));
	if (check) console.log(`daemon help fixtures up to date (${cases.length} cases, ${goldens.length} parse goldens)`);
	else console.log(`wrote ${cases.length} help cases and ${goldens.length} parse goldens`);
	return 0;
}

if (import.meta.main) {
	process.exit(await runHelpFixtures({ check: process.argv.includes("--check") }));
}
