import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const PROTO_SKILL = join(
	import.meta.dir,
	"..",
	"..",
	"..",
	"plugins",
	"dg",
	"skills",
	"proto",
);

function skillFile(path: string): string {
	const absolute = join(PROTO_SKILL, path);
	expect(existsSync(absolute)).toBe(true);
	return readFileSync(absolute, "utf8");
}

/** Every file under the proto skill, as a path relative to PROTO_SKILL. */
function walkSkillFiles(dir: string = PROTO_SKILL): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const absolute = join(dir, entry);
		if (statSync(absolute).isDirectory()) out.push(...walkSkillFiles(absolute));
		else out.push(relative(PROTO_SKILL, absolute));
	}
	return out;
}

/**
 * Entirely `--ext` flows: every command in these files already requires
 * `--ext`, so their network/install content is the documented extension
 * behavior, not a default-mode leak.
 */
const EXT_ONLY_FILES = new Set([
	"references/extension.md",
	"references/commands.md",
]);

/** `src=`/`href=` attributes, `import(...)`, and `fetch(...)` pointed at a non-local http(s) host. */
const REMOTE_URL_IN_SINK =
	/\b(?:src|href)\s*=\s*["'](?:https?:)?\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))[^"']*["']|\bimport\s*\(\s*["']https?:\/\/(?!(?:localhost|127\.0\.0\.1))|\bfetch\(\s*["']https?:\/\/(?!(?:localhost|127\.0\.0\.1))/i;

/** Commands that install software or fetch something other than this project's own localhost. */
const INSTALL_TOKENS: RegExp[] = [
	/(^|[^.\w])curl\s+(-\S|["']?https?:)/i,
	/(^|[^.\w])wget\s+(-\S|["']?https?:)/i,
	/(^|[^.\w])npm\s+(install|ci|exec|create)/i,
	/(^|[^.\w])npx\s/i,
	/(^|[^.\w])bunx\s/i,
	/(^|[^.\w])bun\s+(add|create)\b/i,
	/(^|[^.\w])git\s+clone\b/i,
	/(^|[^.\w])playwright\s+install\b/i,
	/(^|[^.\w])(astro\s+add|create-astro)\b/i,
];

/**
 * Lines allowed to contain an install token, each with the reason it is safe.
 * Keep this list short and specific — a new entry should name one line, not a pattern.
 */
const INSTALL_ALLOWLIST: { substring: string; reason: string }[] = [
	{
		substring: "github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh",
		reason:
			"the shared dg CLI bootstrap line every skill's SKILL.md carries; checksum-verified by the installer, not a prototype dependency fetch",
	},
];

function isAllowlistedInstallLine(line: string): boolean {
	return INSTALL_ALLOWLIST.some((entry) => line.includes(entry.substring));
}

function isLocalOnlyCurlOrWget(line: string): boolean {
	return (
		/(^|[^.\w])(curl|wget)\s+(-\S|["']?https?:)/i.test(line) &&
		/localhost|127\.0\.0\.1|\[::1\]/.test(line)
	);
}

describe("proto skill", () => {
	test("documents the ordered workflow and explicit same-slug reject loop", () => {
		const skill = skillFile("references/extension.md");
		const orderedPhases = [
			"Understand",
			"Scrape",
			"Generate",
			"Approval",
			"Plant",
			"Claim",
			"Export",
			"Cleanup",
		];
		let prior = -1;
		for (const phase of orderedPhases) {
			const index = skill.indexOf(phase);
			expect(index).toBeGreaterThan(prior);
			prior = index;
		}
		expect(skill).toMatch(
			/Reject[\s\S]*feedback[\s\S]*same slug[\s\S]*re-plant[\s\S]*claim/i,
		);
	});

	test("keeps generation, safety, scratch, and cwd contracts explicit", () => {
		const all = [
			skillFile("references/extension.md"),
			skillFile("references/commands.md"),
			skillFile("references/contracts.md"),
		].join("\n");

		expect(all).toMatch(/default[^.\n]*5/i);
		expect(all).toMatch(/(?:cap|maximum)[^.\n]*5/i);
		expect(all).toMatch(/tokens?[^.\n]*verbatim/i);
		expect(all).toMatch(
			/structurally different|layout.+hierarchy.+affordance/is,
		);
		expect(all).toContain("/tmp/ai/proto/<slug>/plan.json");
		expect(all).toMatch(/target project root/i);
		expect(all).toMatch(/authenticated|private page/i);
		expect(all).toMatch(/explicit\s+confirmation/i);
	});

	test("documents the optional mount selector and browser picker fallback", () => {
		const skill = skillFile("references/extension.md");
		const contracts = skillFile("references/contracts.md");

		expect(skill).toMatch(
			/`mountSelector`[\s\S]{0,300}optional[\s\S]{0,300}omit[\s\S]{0,300}in-browser region picker/i,
		);
		expect(contracts).toMatch(
			/`mountSelector`[\s\S]{0,300}optional[\s\S]{0,300}omit[\s\S]{0,300}in-browser region picker/i,
		);
	});

	test("documents bootstrap, precondition, timeout recovery, and all contracts", () => {
		const commands = skillFile("references/commands.md");
		const contracts = skillFile("references/contracts.md");

		expect(commands).toContain("dg proto --ext");
		expect(commands).toContain("bootstrap.sh");
		expect(commands).toContain("extension-installed");
		expect(commands).toContain("browser-batch-installed");
		expect(commands).toContain("dg-ai-extension is not installed; run dg install first.");
		expect(commands).toMatch(/timed out|times out/i);
		for (const command of [
			"proto --ext scrape",
			"proto --ext plant",
			"proto --ext cleanup",
		]) {
			expect(commands).toContain(command);
		}
		for (const contract of ["StyleGuide", "ProtoPlan", "Verdict"]) {
			expect(contracts).toContain(contract);
		}
	});

	test("uses one-level references that all exist, and valid UI invocation metadata", () => {
		const skill = skillFile("SKILL.md");
		const metadata = skillFile("agents/openai.yaml");
		const links = [...skill.matchAll(/\]\((references\/[^)]+)\)/g)].map(
			(match) => match[1],
		);

		expect([...new Set(links)].sort()).toEqual([
			"references/extension.md",
			"references/local-build.md",
			"references/local-formats.md",
			"references/local-logic.md",
			"references/local-plan.md",
			"references/local-ui.md",
		]);
		for (const link of links) {
			expect(link.split("/")).toHaveLength(2);
			expect(skillFile(link)).not.toContain("TODO");
		}
		expect(metadata).toContain("$proto");
		expect(skill).not.toContain("TODO");
	});
});

describe("proto skill local mode", () => {
	const flagsTable = (skill: string): string[][] =>
		skill
			.split("## Flags")[1]
			?.split("\n## ")[0]
			?.split("\n")
			.filter((line) => line.startsWith("|"))
			.slice(2)
			.map((row) =>
				row
					.replace(/^\||\|$/g, "")
					.split("|")
					.map((cell) => cell.trim()),
			) ?? [];

	test("leads the description with the local mode and makes it the default", () => {
		const skill = skillFile("SKILL.md");
		const description = /^description: (.+)$/m.exec(skill)?.[1] ?? "";
		expect(description.indexOf("local mode")).toBeGreaterThanOrEqual(0);
		expect(description.indexOf("local mode")).toBeLessThan(
			description.indexOf("--ext"),
		);
		expect(skill).not.toMatch(/^requires:/m);
		const ext = flagsTable(skill).find((row) => row[0]?.includes("`--ext`"));
		expect(ext?.[3]).toMatch(/^off\b/);
		expect(skill).toMatch(/Plain `\/dg:proto` runs the \*\*local mode\*\*/);
	});

	test("documents every skill flag with its short form and default", () => {
		const rows = flagsTable(skillFile("SKILL.md"));
		const byFlag = (flag: string) => rows.find((row) => row[0]?.includes(flag));
		expect(rows.every((row) => row.length === 4)).toBe(true);
		for (const [flag, short] of [
			["--ext", "none"],
			["--count", "`-n`"],
			["--options", "`-o`"],
			["--continue", "`-c`"],
			["--light", "none"],
			["--publish", "none"],
			["--self-contained", "none"],
			["--series", "none"],
		]) {
			expect(byFlag(flag as string)?.[1]).toBe(short as string);
		}
		expect(byFlag("--count")?.[3]).toMatch(/^5 local, 5 with `--ext`/);
	});

	test("records the behavior change for plain /dg:proto and the --ext command form", () => {
		const skill = skillFile("SKILL.md");
		expect(skill).toMatch(/Behavior change[\s\S]*now runs the local\s+mode/);
		expect(skill).toContain("dg proto --ext plant <plan>");
	});

	test("has no viz dependency and no private or legacy helper paths", () => {
		const files = [
			"SKILL.md",
			"references/local-build.md",
			"references/local-formats.md",
			"references/local-logic.md",
			"references/local-plan.md",
			"references/local-ui.md",
			"assets/README.md",
		];
		for (const file of files) {
			const text = skillFile(file);
			expect(text).not.toMatch(/\/viz\b/);
			expect(text).not.toMatch(/prototype-cli|prototype-ui\b|prototype-serve\b/);
			expect(text).not.toMatch(/\$\(stash|~\/scripts|\.claude\/(skills|plans)/);
		}
	});

	test("the React switcher re-enables its buttons on every submit outcome", () => {
		const source = skillFile("assets/PrototypeSwitcher.tsx");
		expect(source).toContain(".finally(() => setSubmitting(false))");
		expect(source).not.toContain("sendBeacon");
	});

	test("the mounted switchers show a building message and shield their own focus from a host modal's trap", () => {
		const tsx = skillFile("assets/PrototypeSwitcher.tsx");
		const astro = skillFile("assets/PrototypeSwitcher.astro");

		expect(tsx).toContain("Building the next round from");
		expect(astro).toContain("Building the next round from");

		expect(tsx).toContain("onFocus={e => e.stopPropagation()}");
		expect(astro).toMatch(/addEventListener\("focusin",\s*function \(e\) \{ e\.stopPropagation\(\); \}\)/);
	});

	test("both switchers use the shared icon toolbar with a width menu and no skip", () => {
		for (const file of ["assets/PrototypeSwitcher.tsx", "assets/PrototypeSwitcher.astro"]) {
			const source = skillFile(file);
			expect(source).toContain("dgIcons");
			for (const icon of ["sun", "moon", "all", "phone", "tablet", "monitor", "left", "right", "note", "check", "rework", "plus"])
				expect(source).toContain(`${icon}:`);
			expect(source).toContain('role="menuitemradio"');
			expect(source).toContain("data-proto-width");
			expect(source).toContain("Add a note first. A rework needs direction.");
			expect(source).toContain("Approve + note");
			expect(source).toContain("prefers-reduced-motion");
			expect(source).toContain("conic-gradient(from var(--ps-spin)");
			expect(source).not.toMatch(/skip/i);
		}
		expect(skillFile("assets/PrototypeSwitcher.astro")).toContain("navigator.sendBeacon");
		expect(skillFile("assets/README.md")).toContain('<script src="/dg-icons.js"></script>');
	});

	test("the React switcher renders text icons on the server and swaps in shared icons after mount", () => {
		const source = skillFile("assets/PrototypeSwitcher.tsx");
		const icon = source.slice(source.indexOf("function Icon("), source.indexOf("const SWITCHER_STYLE_ID"));
		expect(icon).toContain("useEffect(() => setSvg(window.dgIcons?.svg(name)), [name]);");
		expect(icon).not.toContain('typeof window');
	});

	test("both switchers put the variant row first and the verdict actions together on mobile", () => {
		for (const file of ["assets/PrototypeSwitcher.tsx", "assets/PrototypeSwitcher.astro"]) {
			const source = skillFile(file);
			const groups = ["ps-group ps-tools", "ps-group ps-nav", "ps-group ps-act"].map((name) => source.indexOf(name));
			expect(groups.every((at) => at > 0)).toBe(true);
			expect(groups).toEqual([...groups].sort((a, b) => a - b));
			const act = source.slice(groups[2]);
			expect(act.indexOf("ps-note")).toBeLessThan(act.indexOf("ps-approve"));
			expect(act.indexOf("ps-approve")).toBeLessThan(act.indexOf("ps-reject"));
			expect(act.indexOf("ps-reject")).toBeLessThan(act.indexOf("ps-more"));
			expect(source).toContain('grid-template-areas:"nav nav nav" "tools . act"');
			expect(source).toContain(".ps-group{display:contents}");
		}
	});

	test("every copied bar has a More versions button in the verify board's violet with its plus icon", () => {
		const verifyCss = readFileSync(join(import.meta.dir, "..", "..", "..", "plugins", "dg", "skills", "verify", "assets", "board.css"), "utf8");
		const verifyHtml = readFileSync(join(import.meta.dir, "..", "..", "..", "plugins", "dg", "skills", "verify", "assets", "index.html"), "utf8");
		expect(verifyCss).toContain("--more:#7c3aed;--more-soft:#f3edff");
		expect(verifyCss).toContain("--more:#c4b5fd;--more-soft:#2a2140");
		expect(verifyHtml).toMatch(/id="v-more" class="ic pk-more" data-icon="plus"/);
		for (const file of ["assets/PrototypeSwitcher.tsx", "assets/PrototypeSwitcher.astro", "assets/prototype-decision-bar.html"]) {
			const source = skillFile(file);
			expect(source).toContain('aria-label="More versions"');
			expect(source).toContain('title="More versions (note optional)"');
			expect(source).toMatch(/#7c3aed;\s*--p[sd]-more-soft:\s*#f3edff/);
			expect(source).toMatch(/#c4b5fd;\s*--p[sd]-more-soft:\s*#2a2140/);
			expect(source).toContain("optional for Approve and More versions, required for Reject");
			expect(source).toContain("[was viewing ");
		}
		expect(skillFile("assets/PrototypeSwitcher.tsx")).toContain('submit("more")');
		expect(skillFile("assets/PrototypeSwitcher.tsx")).toContain("Generating more versions");
		expect(skillFile("assets/PrototypeSwitcher.astro")).toContain('submit("more")');
		expect(skillFile("assets/PrototypeSwitcher.astro")).toContain("Generating more versions");
		expect(skillFile("assets/PrototypeSwitcher.astro")).toContain('verdict === "more"');
		expect(skillFile("assets/prototype-decision-bar.html")).toContain('window.prototypeDecide("more", ""');
	});

	test("ships the copyable switcher and endpoint assets", () => {
		for (const file of [
			"assets/PrototypeSwitcher.tsx",
			"assets/PrototypeSwitcher.astro",
			"assets/prototype-decision-bar.html",
			"assets/prototype-endpoint.ts",
			"assets/prototype-endpoint.next.ts",
			"assets/prototype-endpoint.astro.ts",
			"assets/webmcp-tools.json",
			"assets/dg-icons.js",
			"assets/README.md",
		]) {
			expect(skillFile(file).length).toBeGreaterThan(0);
		}
		const bar = skillFile("assets/prototype-decision-bar.html");
		for (const icon of ["moon", "all", "note", "check", "rework", "plus"])
			expect(bar).toContain(`data-icon="${icon}"`);
		expect(bar).toContain('role="menuitemradio" data-w="tablet"');
		expect(bar).toContain("window.dgIcons");
		expect(bar).toContain("Add a note first. A rework needs direction.");
		expect(bar).not.toContain('data-icon="skip"');
		expect(skillFile("assets/dg-icons.js")).toContain("globalThis.dgIcons");
		expect(skillFile("references/local-build.md")).toContain(
			"prototype components",
		);
	});
});

describe("proto skill minimum bar and exit codes", () => {
	test("a first round and every more round build N variants, five unless -n or -o", () => {
		const ui = skillFile("references/local-ui.md");
		expect(ui).toContain("N is the round's count: 5 unless `-n` or `-o` sets it.");
		expect(ui).toMatch(/- `more`, with or without a note: build N new variants/);
		expect(ui).toContain('variants={["A", "B", "C", "D", "E"]}');
		expect(ui).not.toMatch(/Two names mean two variants/);
		expect(ui).not.toContain("default the same count as this round");
		expect(skillFile("references/local-build.md")).toMatch(/Generate N new variants \(5 unless `-n` or `-o` set another count\)/);
		expect(skillFile("SKILL.md")).toContain("On `more`, with or without a note, build N new variants (5 by default)");
	});

	test("local-ui.md requires Approve, Reject, More versions and notes on a hand-written bar", () => {
		expect(skillFile("references/local-ui.md")).toMatch(
			/a bar without Approve, Reject, More versions, and notes is incomplete/,
		);
	});

	test("the port recipe for a host with no endpoint template keeps the more action and names the .more sentinel", () => {
		for (const path of ["references/local-build.md", "assets/README.md"]) {
			const text = skillFile(path);
			expect(text).toMatch(/no shipped endpoint template/);
			expect(text).toMatch(/`confirm`, `reject`, `more`, and `status`/);
			expect(text).toMatch(/Never drop the `more` action/);
			expect(text).toContain("`.more` sentinel");
		}
	});

	test("the docs say wait exits 124 on timeout and 75 for a skipped fingerprint, never 1 for a timeout", () => {
		const build = skillFile("references/local-build.md");
		expect(build).toContain('{"status":"timeout","pending":true}');
		expect(build).toMatch(/exits 124/);
		expect(build).toMatch(/Exit 75/);
		expect(build).not.toMatch(/timeout[^\n]*exits 1\b/);
		expect(skillFile("references/local-ui.md")).toContain("run: dg prototype fingerprint <name> --url=<url> --state=<name>");
	});
});

describe("proto skill waiter and sign-in hand-over", () => {
	const HANDOVER_FILES = ["SKILL.md", "references/local-ui.md", "references/local-build.md"];
	const NO_WAITER = "No agent is listening; tell your agent to check.";

	test("every hand-over file states the builder RETURN contract and the main-loop waiter", () => {
		for (const file of HANDOVER_FILES) {
			const text = skillFile(file).replace(/\s+/g, " ");
			expect(text).toContain("dg prototype wait <chain> --json");
			expect(text).toMatch(/required field `wait: dg prototype wait <chain> --json`/);
			expect(text).toMatch(/main loop[^.]*(arm|start)s?[^.]*background/i);
			expect(text).toContain("dg prototype status <chain> --require-waiter");
			expect(text).toContain("dg prototype sign-in <name> --sign-in=<loopback-url>");
			expect(text).not.toMatch(/do not wait for the pick(?![^.]*`wait:` field)/i);
		}
	});

	test("the docs name the page message for a pick no waiter heard", () => {
		for (const file of HANDOVER_FILES) expect(skillFile(file)).toContain(NO_WAITER);
	});

	test("both copied switchers show the no-waiter message and every endpoint template reports waiter", () => {
		for (const file of ["assets/PrototypeSwitcher.tsx", "assets/PrototypeSwitcher.astro"])
			expect(skillFile(file)).toContain(NO_WAITER);
		for (const file of [
			"assets/prototype-endpoint.ts",
			"assets/prototype-endpoint.next.ts",
			"assets/prototype-endpoint.astro.ts",
		]) {
			const text = skillFile(file);
			expect(text).toContain('".waiter"');
			expect(text).toContain("waiter: waiterAlive(protoDir)");
			expect(text).toContain("waiter: waiterAlive(reloadDir)");
		}
	});
});

describe("proto skill network egress", () => {
	const files = walkSkillFiles();

	test("default (non --ext) files never point src/href/import/fetch at a remote host", () => {
		const violations: string[] = [];
		for (const file of files) {
			if (EXT_ONLY_FILES.has(file)) continue;
			const text = skillFile(file);
			for (const [lineNumber, line] of text.split("\n").entries()) {
				if (REMOTE_URL_IN_SINK.test(line)) {
					violations.push(`${file}:${lineNumber + 1}: ${line.trim()}`);
				}
			}
		}
		expect(violations).toEqual([]);
	});

	test("default (non --ext) files carry no un-allowlisted install or fetch command", () => {
		const violations: string[] = [];
		for (const file of files) {
			if (EXT_ONLY_FILES.has(file)) continue;
			const text = skillFile(file);
			for (const [lineNumber, line] of text.split("\n").entries()) {
				const hit = INSTALL_TOKENS.some((pattern) => pattern.test(line));
				if (!hit) continue;
				if (isLocalOnlyCurlOrWget(line)) continue;
				if (isAllowlistedInstallLine(line)) continue;
				violations.push(`${file}:${lineNumber + 1}: ${line.trim()}`);
			}
		}
		expect(violations).toEqual([]);
	});

	test("the allowlist only matches lines that are actually present", () => {
		const all = files.map((file) => skillFile(file)).join("\n");
		for (const entry of INSTALL_ALLOWLIST) {
			expect(all).toContain(entry.substring);
		}
	});

	test("says --ext never writes a browser download, and never to install Playwright", () => {
		const skill = skillFile("SKILL.md");
		expect(skill).toMatch(/`--ext`\s+mode never writes a browser\s+download/);
		expect(skill).toMatch(/safe to\s+delete/i);
		expect(skill).toMatch(/never install Playwright or download a browser/i);
		expect(skillFile("references/local-build.md")).toMatch(
			/never install Playwright or download a browser/i,
		);
	});
});
