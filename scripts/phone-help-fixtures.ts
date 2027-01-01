import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { buildProgram } from "../pkg/dg-agent/src/main";
import { compareDir, groupCases, isGroup, nodeOf, nodes, optionOf, recordAll, render, type Spec, type TreeNode, verbCases, WIDTHS } from "./daemon-help-fixtures";

const ROOT = join(import.meta.dir, "..");
const ENTRY = join(ROOT, "pkg", "dg-agent", "src", "index.ts");
const TREE_PATH = join(ROOT, "pkg", "common", "data", "phone-command-tree.json");
const HELP_DIR = join(ROOT, "pkg", "common", "fixtures", "phone", "help");
const WORD = "phone";
const OWN_FILES = new Set(["vault", "group", "contacts"]);

export type PhoneHelpOptions = { check: boolean; treePath?: string; fixtureDir?: string; program?: () => Promise<Command> };

export function phoneTreeOf(program: Command): TreeNode {
	const phone = program.commands.find((command) => command.name() === WORD);
	if (!phone) throw new Error(`phone-help-fixtures: the ${program.name()} program has no ${WORD} command`);
	return {
		name: program.name(),
		aliases: [],
		description: program.description(),
		hidden: false,
		arguments: [],
		options: program.options.map((option) => optionOf(option as never, program.name())),
		commands: [nodeOf(phone, `${program.name()} ${WORD}`)],
	};
}

const plain = (name: string, argv: string[]): Spec => ({ name, argv, stdoutColumns: null, stderrColumns: null });

const NAMED: readonly (readonly [string, string[]])[] = [
	["phone nosuch", [WORD, "nosuch"]],
	["phone help command", [WORD, "help"]],
	["phone help command for text", [WORD, "help", "text"]],
	["phone help command for an unknown name", [WORD, "help", "bogus"]],
	["phone contacts help command for rename", [WORD, "contacts", "help", "rename"]],
	["phone session option before an unknown option", [WORD, "-s", "x", "--bogus"]],
	["phone session option with help", [WORD, "-s", "x", "--help"]],
	["phone text session option with no handle", [WORD, "text", "-s", "x"]],
	["phone open on-message option with no value", [WORD, "open", "--on-message"]],
	["phone listen on-message option with no value", [WORD, "listen", "--on-message"]],
];

const STDERR_WIDTH: readonly (readonly [string, string[]])[] = [
	["phone with no verb", [WORD]],
	["phone nosuch", [WORD, "nosuch"]],
	["phone text with no handle", [WORD, "text"]],
];

export function phoneSpecs(tree: TreeNode): Spec[] {
	const phone = tree.commands[0] as TreeNode;
	const specs: Spec[] = [];
	for (const { path, node } of nodes(phone)) {
		const full = [WORD, ...path];
		const label = full.join(" ");
		for (const flag of ["--help", "-h"]) {
			specs.push(plain(`${label} ${flag}`, [...full, flag]));
			for (const width of WIDTHS) specs.push({ ...plain(`${label} ${flag} at stdout width ${width}`, [...full, flag]), stdoutColumns: width });
		}
		if (path.at(-1) === "help") continue;
		const cases = isGroup(node) ? groupCases(full, node).filter((spec) => !(node.action && spec.name.endsWith(" with no verb"))) : verbCases(full, node);
		specs.push(...cases);
	}
	for (const [name, argv] of NAMED) specs.push(plain(name, argv));
	for (const [name, argv] of STDERR_WIDTH) {
		for (const width of WIDTHS) specs.push({ ...plain(`${name} at stderr width ${width}`, argv), stderrColumns: width });
	}
	const seen = new Set<string>();
	return specs.filter((spec) => {
		const key = `${JSON.stringify(spec.argv)} ${spec.stdoutColumns} ${spec.stderrColumns}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

const fileOf = (spec: Spec): string => (OWN_FILES.has(spec.argv[1] ?? "") ? `${spec.argv[1]}.json` : "root.json");

const stale = (what: string): number => {
	console.error(`stale phone help fixtures: ${what}; run bun scripts/phone-help-fixtures.ts`);
	return 1;
};

export async function runPhoneHelpFixtures(options: PhoneHelpOptions): Promise<number> {
	const treePath = options.treePath ?? TREE_PATH;
	const fixtureDir = options.fixtureDir ?? HELP_DIR;
	const tree = phoneTreeOf(await (options.program ?? buildProgram)());
	const treeText = render(tree);
	if (options.check && (!existsSync(treePath) || readFileSync(treePath, "utf8") !== treeText)) return stale(treePath);
	if (!options.check) writeFileSync(treePath, treeText);

	const cases = await recordAll(phoneSpecs(tree), ENTRY);
	const grouped = new Map<string, typeof cases>();
	for (const item of cases) grouped.set(fileOf(item), [...(grouped.get(fileOf(item)) ?? []), item]);
	const files: Record<string, string> = {};
	for (const [name, items] of grouped) files[name] = render({ cases: items });

	const changed = compareDir(fixtureDir, files, options.check);
	if (changed.length > 0) return stale(changed.join(", "));
	console.log(`${options.check ? "phone help fixtures up to date" : "wrote"} (${cases.length} cases)`);
	return 0;
}

if (import.meta.main) {
	process.exit(await runPhoneHelpFixtures({ check: process.argv.includes("--check") }));
}
