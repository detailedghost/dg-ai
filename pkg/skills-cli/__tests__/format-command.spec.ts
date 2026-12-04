import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pickTarget, renderMessage, runFormat, type FormatDeps } from "../src/format";

const SOURCE = "# Standup\n\n- **a** [t](https://x.test)\n  - b\n";

function deps(overrides: Partial<FormatDeps> = {}) {
	const out: string[] = [];
	const err: string[] = [];
	const copies: { text: string; html?: string }[] = [];
	const value: FormatDeps = {
		readStdin: async () => SOURCE,
		readFile: async () => SOURCE,
		stdinIsTTY: false,
		copy: async (payload) => {
			copies.push(payload);
			return { tool: "fake-clip" };
		},
		stdout: (text) => out.push(text),
		stderr: (text) => err.push(text),
		...overrides,
	};
	return { value, out, err, copies };
}

describe("pickTarget", () => {
	test("defaults to markdown when no flag is given", () => {
		expect(pickTarget({})).toBe("markdown");
	});

	test("picks the one flag that is set", () => {
		expect(pickTarget({ teams: true })).toBe("teams");
		expect(pickTarget({ slack: true })).toBe("slack");
		expect(pickTarget({ markdown: true })).toBe("markdown");
	});

	test("rejects two flags", () => {
		expect(() => pickTarget({ teams: true, slack: true })).toThrow("pass only one of --markdown, --teams and --slack");
	});
});

describe("renderMessage", () => {
	test("markdown puts normalized Markdown on the clipboard as plain text", () => {
		expect(renderMessage("markdown", "* a\n    * b\n")).toEqual({ text: "- a\n  - b\n" });
	});

	test("slack puts mrkdwn on the clipboard as plain text", () => {
		expect(renderMessage("slack", "**a**\n")).toEqual({ text: "*a*\n" });
	});

	test("teams carries HTML plus a Markdown plain-text fallback", () => {
		expect(renderMessage("teams", "# A\n\n* b\n")).toEqual({ html: "<h1>A</h1>\n<ul><li>b</li></ul>", text: "# A\n\n- b\n" });
	});
});

describe("runFormat", () => {
	test("copies and prints the plain preview, with the status on stderr", async () => {
		const d = deps();
		await runFormat(undefined, { slack: true }, d.value);
		expect(d.copies).toEqual([{ text: "*Standup*\n\n• *a* <https://x.test|t>\n    ◦ b\n" }]);
		expect(d.out.join("")).toBe("*Standup*\n\n• *a* <https://x.test|t>\n    ◦ b\n");
		expect(d.err.join("")).toContain("Copied Slack text to the clipboard (fake-clip)");
	});

	test("--print writes the message to stdout and leaves the clipboard alone", async () => {
		const d = deps();
		await runFormat(undefined, { teams: true, print: true }, d.value);
		expect(d.copies).toEqual([]);
		expect(d.out.join("")).toBe(
			'<h1>Standup</h1>\n<ul><li><b>a</b> <a href="https://x.test">t</a><ul><li>b</li></ul></li></ul>\n',
		);
	});

	test("previews the plain-text fallback for Teams", async () => {
		const d = deps();
		await runFormat(undefined, { teams: true }, d.value);
		expect(d.copies[0]?.html).toContain("<h1>Standup</h1>");
		expect(d.out.join("")).toBe("# Standup\n\n- **a** [t](https://x.test)\n  - b\n");
		expect(d.err.join("")).toContain("Copied Teams rich text to the clipboard");
	});

	test("reads a file operand", async () => {
		const d = deps({ readFile: async (path) => (path === "in.md" ? "# F\n" : "") });
		await runFormat("in.md", { markdown: true, print: true }, d.value);
		expect(d.out.join("")).toBe("# F\n");
	});

	test("reads stdin for a dash operand", async () => {
		const d = deps({ readStdin: async () => "# S\n" });
		await runFormat("-", { print: true }, d.value);
		expect(d.out.join("")).toBe("# S\n");
	});

	test("fails with usage when no file is given and stdin is a terminal", async () => {
		const d = deps({ stdinIsTTY: true });
		await expect(runFormat(undefined, {}, d.value)).rejects.toThrow("give a file, or pipe Markdown on stdin");
	});

	test("fails when the input is empty", async () => {
		const d = deps({ readStdin: async () => "  \n" });
		await expect(runFormat(undefined, {}, d.value)).rejects.toThrow("no Markdown to format");
	});

	test("reports a clipboard failure", async () => {
		const d = deps({
			copy: async () => {
				throw new Error("no clipboard tool found");
			},
		});
		await expect(runFormat(undefined, {}, d.value)).rejects.toThrow("no clipboard tool found");
	});
});

describe("dg format", () => {
	const entry = join(import.meta.dir, "..", "src", "index.ts");

	async function run(args: string[], stdin?: string) {
		const proc = Bun.spawn([process.execPath, entry, "format", ...args], {
			stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		return { out, err, code };
	}

	test("prints Slack text for piped Markdown with --print", async () => {
		const result = await run(["--slack", "--print", "-"], "# Hi\n\n- a\n");
		expect(result).toEqual({ out: "*Hi*\n\n• a\n", err: "", code: 0 });
	});

	test("defaults to normalized Markdown from a file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dg-format-"));
		try {
			const file = join(dir, "in.md");
			writeFileSync(file, "* a   \n    * b\n");
			expect(await run(["--print", file])).toEqual({ out: "- a\n  - b\n", err: "", code: 0 });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("exits nonzero when two format flags are set", async () => {
		const result = await run(["--teams", "--slack", "--print", "-"], "x\n");
		expect(result.code).not.toBe(0);
		expect(result.err).toContain("--teams");
	});

	test("lists its flags in help", async () => {
		const { out } = await run(["--help"]);
		for (const flag of ["--markdown", "--teams", "--slack", "--print"]) expect(out).toContain(flag);
	});
});
