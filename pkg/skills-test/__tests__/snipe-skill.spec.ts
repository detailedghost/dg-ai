import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readRepoFile } from "./test-support";

const SKILL_DIR = ["plugins", "dg", "skills", "snipe"];
const SNIPE_SRC = join(REPO_ROOT, "pkg", "skills-cli", "src", "snipe");
const skill = readRepoFile(...SKILL_DIR, "SKILL.md");
const recipeRef = readRepoFile(...SKILL_DIR, "references", "recipe.md");
const runRef = readRepoFile(...SKILL_DIR, "references", "run.md");
const runbook = readRepoFile("docs", "runbooks", "snipe.md");
const shopPayRef = readRepoFile(...SKILL_DIR, "references", "shop-pay.md");
const runSource = ["run", "shop-pay", "checks"].map((name) => readFileSync(join(SNIPE_SRC, `${name}.ts`), "utf8")).join("\n");
const indexSource = readFileSync(join(SNIPE_SRC, "index.ts"), "utf8");
const sourceFiles = readdirSync(SNIPE_SRC).filter((name) => name.endsWith(".ts"));
const allSource = sourceFiles.map((name) => readFileSync(join(SNIPE_SRC, name), "utf8")).join("\n");

type TreeNode = { name: string; commands?: TreeNode[]; options?: { flags: string[] }[] };

function snipeNode(): TreeNode {
	const tree = JSON.parse(readRepoFile("pkg", "skills-cli", "src", "completion", "tree.json")) as { commands: TreeNode[] };
	return tree.commands.find((command) => command.name === "snipe") as TreeNode;
}

function treeSubcommands(): string[] {
	return (snipeNode().commands ?? []).flatMap((command) => (command.commands ? command.commands.map((sub) => `${command.name} ${sub.name}` ) : [command.name]));
}

function treeRunFlags(): string[] {
	const run = (snipeNode().commands ?? []).find((command) => command.name === "run");
	return (run?.options ?? []).flatMap((option) => option.flags).filter((flag) => flag.startsWith("--"));
}

function skillFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((entry) => {
		const path = join(dir, entry);
		return statSync(path).isDirectory() ? skillFiles(path) : [path];
	});
}

function codeSpans(text: string): string[] {
	return [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1] as string);
}

function sectionOf(text: string, heading: string): string {
	const start = text.indexOf(`\n${heading}\n`);
	if (start < 0) return "";
	const rest = text.slice(start + heading.length + 2);
	const end = rest.search(/\n## /);
	return end < 0 ? rest : rest.slice(0, end);
}

function runReasons(): Set<string> {
	const found = new Set<string>();
	for (const match of runSource.matchAll(/new Stop\("([a-z-]+)"\)/g)) found.add(match[1] as string);
	for (const match of runSource.matchAll(/reason: "([a-z-]+)"/g)) found.add(match[1] as string);
	for (const match of runSource.matchAll(/options\.mode === "stop-at-review" \? "([a-z-]+)" : "([a-z-]+)"/g)) {
		found.add(match[1] as string);
		found.add(match[2] as string);
	}
	for (const name of ["STOP_REASON", "GRANT_REASON"]) {
		const start = runSource.indexOf(`const ${name}`);
		const block = runSource.slice(start, runSource.indexOf("};", start));
		for (const match of block.matchAll(/: "([a-z-]+)"/g)) found.add(match[1] as string);
	}
	for (const match of runSource.matchAll(/\? \{ status: "[a-z-]+", reason: "([a-z-]+)" \}/g)) found.add(match[1] as string);
	found.delete("stopped");
	return found;
}

function runStatuses(): string[] {
	const line = /export type RunStatus = ([^;]+);/.exec(runSource)?.[1] ?? "";
	return [...line.matchAll(/"([a-z-]+)"/g)].map((match) => match[1] as string);
}

function statusRows(): { status: string; reasons: string[]; exit: string }[] {
	return runRef
		.split("\n")
		.filter((line) => /^\| `[a-z-]+` \|/.test(line))
		.map((line) => {
			const cells = line.split("|").map((cell) => cell.trim());
			return { status: (cells[1] as string).replaceAll("`", ""), reasons: codeSpans(cells[2] as string), exit: cells[3] as string };
		});
}

function sourceHolds(message: string): boolean {
	const escaped = message.split(/(<[a-z-]+>)/).map((part) => {
		const hole = /^<([a-z-]+)>$/.exec(part);
		const plain = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return hole ? `(?:<${hole[1]}>|\\$\\{[^}]*\\})` : plain;
	});
	return new RegExp(`(["'\`])${escaped.join("")}\\1`).test(allSource);
}

describe("snipe skill", () => {
	test("frontmatter names the skill, stays short and allows only dg snipe", () => {
		expect(skill).toMatch(/^---\nname: snipe\ndescription: .{20,200}\n/);
		expect(skill).toContain("\nallowed-tools: Bash(dg snipe:*)\n");
		expect(skill).toContain(
			"Buy an item at a timed drop in your real browser from a saved shop recipe, under a price limit: /dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>].",
		);
	});

	test("no skill file allows Bash(dg:*) or dg pw-code", () => {
		for (const file of skillFiles(join(REPO_ROOT, ...SKILL_DIR))) {
			const text = readFileSync(file, "utf8");
			expect([file, text.includes("Bash(dg:*)")]).toEqual([file, false]);
			expect([file, /Bash\(dg pw-code/.test(text)]).toEqual([file, false]);
		}
	});

	test("the skill says the allow rule covers only dg snipe", () => {
		expect(skill).toContain("The allow rule of this skill covers only `dg snipe`.");
		expect(skill).toContain("`dg pw-code` is never used");
	});

	test("the doctor line names snipe and pw", () => {
		expect(skill).toContain("If a step fails, run dg doctor snipe pw.");
	});

	test("the bootstrap block probes dg snipe --help", () => {
		expect(skill).toContain('dg snipe --help >/dev/null 2>&1 ||');
	});

	test("the skill names every shipped subcommand and every run flag, and no other", () => {
		const shipped = treeSubcommands().sort();
		expect(shipped).toEqual(["recipe save", "recipe show", "run"]);
		const named = new Set([...skill.matchAll(/`?dg snipe ((?:recipe )?[a-z][a-z-]*)/g)].map((match) => match[1] as string));
		named.delete("--help");
		expect([...named].sort()).toEqual(shipped);

		const flags = treeRunFlags().sort();
		expect(flags).toEqual(["--allow-repeat", "--at", "--dry-run", "--ext", "--find", "--item", "--max-total", "--stop-at-review"]);
		const table = skill
			.split("\n")
			.filter((line) => /^\| `--/.test(line))
			.map((line) => /^\| `(--[a-z-]+)`/.exec(line)?.[1] as string)
			.sort();
		expect(table).toEqual(flags);
	});

	test("the Flags table has the house header", () => {
		expect(skill).toContain("| Flag | Short | Effect | Default |");
	});

	test("both Usage lines are present", () => {
		expect(skill).toContain(
			"/dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>] [--dry-run|--stop-at-review] [--allow-repeat]",
		);
		expect(skill).toContain("/dg:snipe record <shop>");
	});

	test("every dg snipe run line carries --ext", () => {
		const runs = [...skill.matchAll(/^.*dg snipe run .*$/gm)].map((match) => match[0]);
		expect(runs.length).toBeGreaterThan(0);
		for (const line of runs) expect([line, line.includes("--ext")]).toEqual([line, true]);
		expect(skill).toContain("always drives the real browser");
	});

	test("the allow rule does not cover dg bg run, dg pw or dg credentials", () => {
		expect(skill).toMatch(/`dg bg run`, `dg pw` and `dg credentials` are under their own allow rules/);
	});

	test("the limits come only from the human", () => {
		expect(skill).toContain("Pass `--max-total` only with an amount that the human gave in this conversation for this run.");
		expect(skill).toContain("Pass `--allow-repeat` only when the human asked in this conversation for one more order of that item.");
		expect(skill).toContain("After `bought` or `unknown`, never start a run for that item again.");
	});

	test("a stop is relayed, never retried or bypassed", () => {
		expect(skill).toContain("Never retry in a loop");
		expect(skill).toMatch(/Never use `--trusted`, `eval`, `fetch` or `dg pw-code`/);
		expect(skill).toContain("Never answer a bot check");
	});

	test("the test drive rules", () => {
		expect(skill).toContain("Only `--stop-at-review` proves a recipe");
		expect(skill).toContain("Ask the human to confirm that it equals the order total on the review page");
	});

	test("the human empties the cart and confirms it before any live purchase run", () => {
		expect(skill).toContain("Tell the human to empty the cart");
		expect(skill).toContain("Wait for the human to confirm that the cart is empty before any live purchase run");
		expect(skill).toContain("Start no live purchase run after a test drive until the human has confirmed in this conversation that the cart is empty");
		expect(runbook).toContain("Empty the cart.");
	});

	test("the tab and the long wait facts", () => {
		expect(skill).toContain("60 minutes");
		expect(skill).toContain("opens a new tab 120 s before the time");
	});

	test("no secret is typed, read or stored", () => {
		expect(skill).toContain("Never type, read or store a password, a card number or a code");
	});

	test("no skill file shows a pw fill with a value from env or stdin", () => {
		for (const file of skillFiles(join(REPO_ROOT, ...SKILL_DIR))) {
			const text = readFileSync(file, "utf8");
			expect([file, /dg pw --ext fill[^\n]*--value-(env|stdin)/.test(text)]).toEqual([file, false]);
		}
	});

	test("the skill folder holds exactly four files and no home path or email", () => {
		const files = skillFiles(join(REPO_ROOT, ...SKILL_DIR));
		expect(files.length).toBe(4);
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			expect([file, /\/home\/|\/Users\/|~\//.test(text)]).toEqual([file, false]);
			expect([file, /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text)]).toEqual([file, false]);
		}
	});

	test("the byte ceilings hold", () => {
		expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(7000);
		expect(Buffer.byteLength(recipeRef)).toBeLessThanOrEqual(5000);
		expect(Buffer.byteLength(runRef)).toBeLessThanOrEqual(5000);
		expect(Buffer.byteLength(shopPayRef)).toBeLessThanOrEqual(5000);
	});
});

describe("snipe recipe reference", () => {
	test("the rules for targets and the order control", () => {
		expect(recipeRef).toContain("never a snapshot ref");
		expect(recipeRef).toContain("dg credentials set pw/<site>/<name>");
		expect(recipeRef).toContain("dg pw --ext count <target>");
		expect(recipeRef).toContain("matches 1 element");
		expect(recipeRef).toContain("only in `review.buy`");
		expect(recipeRef).toContain("`pages[0]` must not match before the release");
		expect(recipeRef).toContain("dg stash -u snipe .json");
		expect(recipeRef).toContain("shop.example.test");
	});

	test("the recipe holds no profile fill from the credential store", () => {
		expect(recipeRef).not.toMatch(/credential.*(address|postal|phone)/i);
	});
});

describe("snipe Shop Pay reference", () => {
	test("says that the order is not placed and that the person clicks Pay", () => {
		expect(shopPayRef).toContain("The order is NOT placed. The person clicks Pay.");
		expect(shopPayRef).not.toContain('"buy"');
		expect(skill).toContain("On `pay-by-hand`, say at once: the order is NOT placed, the total, and that the human must check the item and the total on the page and then click Pay. Never click it.");
	});

	test("explains each reason that only a direct run prints", () => {
		for (const reason of ["pay-by-hand", "payment-page", "item-not-confirmed", "cart-not-empty", "cart-not-known", "variant-not-listed", "not-available", "product-not-known", "no-tab"]) expect([reason, sectionOf(shopPayRef, "## Reasons").includes(`\`${reason}\``)]).toEqual([reason, true]);
	});
});

describe("snipe notice", () => {
	test("the skill shows it and never says that a site allows bots", () => {
		expect(skill).toContain("Show the human the lines of `useNotice`");
		expect(skill).toContain("Never say that a site allows bots.");
		expect(recipeRef).toContain("It never means that the site allows bots.");
	});
});

describe("snipe run reference", () => {
	test("holds every status and every reason that the code prints, and no other", () => {
		const rows = statusRows();
		expect(rows.map((row) => row.status).sort()).toEqual(runStatuses().sort());
		const documented = new Set(rows.flatMap((row) => row.reasons));
		const printed = runReasons();
		expect([...documented].sort()).toEqual([...printed].sort());
	});

	test("holds the exit code of each status", () => {
		const exits = /const EXIT = \{([^}]*)\}/.exec(indexSource)?.[1] ?? "";
		const expected = Object.fromEntries([...exits.matchAll(/"?([a-z-]+)"?: (\d)/g)].map((match) => [match[1], match[2]]));
		for (const row of statusRows()) expect([row.status, row.exit]).toEqual([row.status, expected[row.status]]);
	});

	test("names the alert keys and the setting", () => {
		expect(runRef).toContain("plugins.snipe.settings.alert_to");
		expect(runRef).toContain("`alert`");
		expect(runRef).toContain("`notice`");
	});
});

describe("snipe runbook", () => {
	test("each refusal that it quotes equals a string in the code", () => {
		const rows = sectionOf(runbook, "## Refusals")
			.split("\n")
			.filter((line) => /^\| `/.test(line))
			.map((line) => /^\| `([^`]+)`/.exec(line)?.[1] as string);
		expect(rows.length).toBeGreaterThan(8);
		for (const message of rows) expect([message, sourceHolds(message)]).toEqual([message, true]);
	});

	test("has one section for each stop reason", () => {
		const text = sectionOf(runbook, "## Stop reasons");
		for (const reason of runReasons()) expect([reason, text.includes(`### \`${reason}\``)]).toEqual([reason, true]);
	});

	test("holds no real shop, home path or email", () => {
		expect(/\/home\/|\/Users\/|~\//.test(runbook)).toBe(false);
		expect(/[\w.+-]+@[\w-]+\.[\w.-]+/.test(runbook)).toBe(false);
	});
});

describe("final check runbook", () => {
	const finalCheck = readRepoFile("docs", "runbooks", "snipe-final-check.md");

	test("opens with the hard limits", () => {
		const limits = finalCheck.indexOf("Hard limits");
		expect(limits).toBeGreaterThan(0);
		expect(limits).toBeLessThan(finalCheck.indexOf("## Setup"));
		expect(finalCheck).toContain("never runs `dg snipe run` against a real shop");
	});

	test("holds no real shop, home path or email", () => {
		expect(/\/home\/|\/Users\/|~\//.test(finalCheck)).toBe(false);
		expect(/[\w.+-]+@[\w-]+\.[\w.-]+/.test(finalCheck)).toBe(false);
	});
});
