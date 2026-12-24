import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { askJson } from "../../src/hooks/io";
import {
	EXACT_FORM_TEXT,
	remoteApproveHook,
	remoteApproveReason,
} from "../../src/hooks/defs/pw-remote-approve";
import { HOOKS } from "../../src/hooks/manifest";
import { bashInput, hookWorld, stubContext } from "./hook-fixtures";

const SITE = "https://example.org";
const CODE = "ABCD-EFGH";
const PLAIN = `dg pw --ext remote-approve ${SITE} ${CODE}`;
const APPS = ["claude", "codex", "qwen"] as const;
const ID = (app: string) => `pw-remote-approve-${app}`;

let world: ReturnType<typeof hookWorld>;
beforeEach(() => {
	world = hookWorld();
});
afterEach(() => world.cleanup());

const markerFile = (site = SITE, code = CODE) =>
	join(
		world.scratch,
		"hooks",
		`pw-remote-approve.${createHash("sha256").update(`${site}\n${code}`).digest("hex")}`,
	);

const markers = () => {
	const dir = join(world.scratch, "hooks");
	return existsSync(dir)
		? readdirSync(dir).filter((f) => f.startsWith("pw-remote-approve."))
		: [];
};

const blocked = async (app: string, command: string) => {
	const result = await world.run(ID(app), bashInput(command));
	expect(result).toEqual({
		code: 2,
		stdout: "",
		stderr: `${EXACT_FORM_TEXT}\n`,
	});
	expect(markers()).toEqual([]);
};

describe("manifest rows", () => {
	test.each(APPS)("%s has a PreToolUse row with no runtime", (app) => {
		const row = HOOKS.find((h) => h.id === ID(app));
		expect(row?.event).toBe("PreToolUse");
		expect(row?.runtimes).toEqual([]);
		expect(row?.summary).toBe(
			`Ask the person before dg pw --ext remote-approve runs (${app})`,
		);
		expect(row?.load).toBeFunction();
	});

	test("matchers follow the doc page of each app", () => {
		const matcher = (app: string) => HOOKS.find((h) => h.id === ID(app))?.matcher;
		expect(matcher("claude")).toBe("Bash");
		expect(matcher("codex")).toBe("Bash");
		expect(matcher("qwen")).toBe("run_shell_command");
	});
});

describe("texts", () => {
	test("exact form text is word for word", () => {
		expect(EXACT_FORM_TEXT).toBe(
			"Run exactly: dg pw --ext remote-approve <site> <code>, with nothing else in the command.",
		);
	});

	test("reason is word for word", () => {
		expect(remoteApproveReason(SITE, CODE)).toBe(
			`dg remote approval: read-only on ${SITE} for 15 minutes, for one dg session. A remote read approval also covers pop-up windows of the same site. Code ${CODE}. Approve only if you asked for this.`,
		);
	});
});

describe("plain form output", () => {
	test("output none prints nothing and exits 0", async () => {
		expect(await world.run(ID("claude"), bashInput(PLAIN))).toEqual({
			code: 0,
			stdout: "",
			stderr: "",
		});
		expect(await world.run(ID("codex"), bashInput(PLAIN))).toEqual({
			code: 0,
			stdout: "",
			stderr: "",
		});
	});

	test("output permission prints the askJson shape", async () => {
		expect(await world.run(ID("qwen"), bashInput(PLAIN))).toEqual({
			code: 0,
			stdout: askJson(remoteApproveReason(SITE, CODE)),
			stderr: "",
		});
	});

	test("output decision prints the decision shape", async () => {
		mkdirSync(join(world.scratch, "hooks"), { recursive: true });
		const ctx = stubContext(join(world.scratch, "hooks"));
		const result = await remoteApproveHook("fake", "decision")(
			{ tool_name: "Bash", tool_input: { command: PLAIN } },
			ctx,
		);
		expect(result).toEqual({
			exitCode: 0,
			stdout: JSON.stringify({
				decision: "ask",
				reason: remoteApproveReason(SITE, CODE),
			}),
		});
	});
});

describe("blocked forms", () => {
	const FORMS: [string, string][] = [
		["&& chain", `${PLAIN} && ls`],
		["; chain", `${PLAIN}; ls`],
		["pipe", `${PLAIN} | cat`],
		["2>&1", `${PLAIN} 2>&1`],
		["$(...)", `echo $(${PLAIN})`],
		["backticks", `echo \`${PLAIN}\``],
		["$VAR argument", `dg pw --ext remote-approve $SITE ${CODE}`],
		["bash -c", `bash -c '${PLAIN}'`],
		["env assignment", `FOO=1 ${PLAIN}`],
		["dg path", `/usr/bin/${PLAIN}`],
		["session before verb", `dg pw --ext --session x remote-approve ${SITE} ${CODE}`],
		["quoted site", `dg pw --ext remote-approve '${SITE}' ${CODE}`],
		["two spaces", `dg pw --ext  remote-approve ${SITE} ${CODE}`],
		["lower-case code", `dg pw --ext remote-approve ${SITE} abcd-efgh`],
		["leading redirection", `>/tmp/result ${PLAIN}`],
		["redirection after the program", `dg >/tmp/result pw --ext remote-approve ${SITE} ${CODE}`],
		["redirection attached to the program", `dg>/tmp/result pw --ext remote-approve ${SITE} ${CODE}`],
		["descriptor duplication before the verb", `dg 2>&1 pw --ext remote-approve ${SITE} ${CODE}`],
		["ampersand redirect before the verb", `dg &>/tmp/result pw --ext remote-approve ${SITE} ${CODE}`],
		["redirection inside a quoted script", `bash -c 'echo ok >/tmp/log && ${PLAIN}'`],
		["trailing chain after newline", `${PLAIN}\nls`],
	];

	describe.each(APPS)("%s", (app) => {
		test.each(FORMS)("%s exits 2 with the exact-form text", async (_name, command) => {
			await blocked(app, command);
		});
	});

	test("bash -lc is blocked for claude and qwen", async () => {
		await blocked("claude", `bash -lc "${PLAIN}"`);
		await blocked("qwen", `/bin/zsh -lc '${PLAIN}'`);
	});
});

describe("codex harness layer [ASSUMED]", () => {
	test.each([`bash -lc "${PLAIN}"`, `/bin/zsh -lc '${PLAIN}'`, `sh -lc '${PLAIN}'`])(
		"%s is the plain form",
		async (command) => {
			expect(await world.run(ID("codex"), bashInput(command))).toEqual({
				code: 0,
				stdout: "",
				stderr: "",
			});
			expect(markers()).toHaveLength(1);
		},
	);

	test.each([
		`bash -lc "bash -lc '${PLAIN}'"`,
		`bash -lc "${PLAIN} && ls"`,
		`bash -lc '${PLAIN}';ls`,
		`bash -lc "$(${PLAIN})"`,
		`true;/bin/bash -lc '${PLAIN}'`,
		`true&&bash -lc '${PLAIN}'`,
	])("%s exits 2", async (command) => {
		await blocked("codex", command);
	});
});

describe("no call", () => {
	test.each([
		"dg pw --ext snapshot",
		"gh pr create",
		'echo "dg pw --ext remote-approve"',
		"dg pw --ext fill '#q' remote-approve",
		"dg pw --ext --raw fill remote-approve",
		"dg pw --ext --text remote-approve dialog accept",
		"ls",
	])("%s exits 0 with no output and no marker", async (command) => {
		for (const app of APPS)
			expect(await world.run(ID(app), bashInput(command))).toEqual({
				code: 0,
				stdout: "",
				stderr: "",
			});
		expect(markers()).toEqual([]);
	});

	test("an event with no command exits 0", async () => {
		expect((await world.run(ID("claude"), {})).code).toBe(0);
	});
});

describe("verb word", () => {
	test("--session and --tab values are skipped", async () => {
		await blocked("claude", "dg pw --ext --tab 3 --session x remote-approve");
	});

	test("a call inside a subshell is found", async () => {
		await blocked("claude", `(${PLAIN})`);
	});

	test("a call behind a wrapper is found", async () => {
		await blocked("claude", `sudo ${PLAIN}`);
	});
});

describe("marker", () => {
	test("the plain form writes one 0600 file with app, site and code", async () => {
		await world.run(ID("qwen"), bashInput(PLAIN));
		expect(markers()).toHaveLength(1);
		expect(statSync(markerFile()).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(markerFile(), "utf8"))).toEqual({
			app: "qwen",
			site: SITE,
			code: CODE,
		});
	});

	test("the site text is hashed as typed", async () => {
		await world.run(ID("claude"), bashInput(`dg pw --ext remote-approve https://Example.org ${CODE}`));
		expect(existsSync(markerFile("https://Example.org"))).toBe(true);
		expect(existsSync(markerFile("https://example.org"))).toBe(false);
	});

	test("a site with a bracketed host and port is accepted", async () => {
		await world.run(ID("claude"), bashInput(`dg pw --ext remote-approve http://[::1]:8080 ${CODE}`));
		expect(existsSync(markerFile("http://[::1]:8080"))).toBe(true);
	});

	test("agent app variables change nothing", async () => {
		const noisy = {
			CLAUDECODE: "1",
			CODEX_HOME: "/x",
			GEMINI_CLI: "1",
			GROK_HOOK_EVENT: "x",
		};
		for (const app of APPS) {
			const plain = await world.run(ID(app), bashInput(PLAIN));
			const before = readFileSync(markerFile(), "utf8");
			const withEnv = await world.run(ID(app), bashInput(PLAIN), { env: noisy });
			expect(withEnv).toEqual(plain);
			expect(readFileSync(markerFile(), "utf8")).toBe(before);
			expect(JSON.parse(before).app).toBe(app);
		}
	});
});
