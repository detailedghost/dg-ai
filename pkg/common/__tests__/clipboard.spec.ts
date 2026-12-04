import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cfHtml, copyToClipboard, type ClipboardRun } from "../src/node/clipboard";

type Call = { command: string; args: string[]; input?: Buffer; files: Record<string, string> };

function fixture(options: { tools: string[]; platform?: NodeJS.Platform; wsl?: boolean; env?: Record<string, string>; fail?: string }) {
	const calls: Call[] = [];
	const run: ClipboardRun = async (command, args, input) => {
		const files: Record<string, string> = {};
		for (const arg of args)
			if (arg.startsWith("/") && !arg.startsWith("//")) {
				try {
					files[arg] = readFileSync(arg, "utf8");
				} catch {}
			}
		for (const match of args.join(" ").matchAll(/'(\/[^']+)'/g)) {
			try {
				files[match[1] ?? ""] = readFileSync(match[1] ?? "", "utf8");
			} catch {}
		}
		calls.push({ command, args, input: input ? Buffer.from(input) : undefined, files });
		if (command === "wslpath") return { status: 0, stdout: `${args[1]}\n`, stderr: "" };
		return { status: command === options.fail ? 1 : 0, stdout: "", stderr: command === options.fail ? "boom" : "" };
	};
	const seams = {
		platform: options.platform ?? "linux",
		wsl: options.wsl ?? false,
		env: options.env ?? {},
		which: (name: string) => (options.tools.includes(name) ? `/bin/${name}` : null),
		run,
	};
	return { calls, seams };
}

describe("cfHtml", () => {
	function offsets(text: string) {
		const read = (name: string) => Number(new RegExp(`${name}:(\\d+)`).exec(text)?.[1]);
		return { startHtml: read("StartHTML"), endHtml: read("EndHTML"), startFragment: read("StartFragment"), endFragment: read("EndFragment") };
	}

	test("points the offsets at the fragment in UTF-8 bytes", () => {
		const fragment = "<p>café • 😀</p>";
		const doc = cfHtml(fragment);
		const bytes = Buffer.from(doc, "utf8");
		const o = offsets(doc);
		expect(bytes.subarray(o.startFragment, o.endFragment).toString("utf8")).toBe(fragment);
		expect(bytes.subarray(o.startHtml, o.startHtml + 6).toString("utf8")).toBe("<html>");
		expect(o.endHtml).toBe(bytes.length);
	});

	test("starts with the version header and fixed-width offsets", () => {
		expect(cfHtml("<p>a</p>")).toMatch(
			/^Version:0\.9\r\nStartHTML:\d{10}\r\nEndHTML:\d{10}\r\nStartFragment:\d{10}\r\nEndFragment:\d{10}\r\n<html>/,
		);
	});
});

describe("copyToClipboard on WSL", () => {
	const wsl = { tools: ["powershell.exe", "clip.exe", "wslpath"], wsl: true };

	test("sets Html and UnicodeText through an STA PowerShell with files, not arguments", async () => {
		const f = fixture(wsl);
		const result = await copyToClipboard({ text: "# Hi café", html: "<h1>Hi café</h1>" }, f.seams);
		const ps = f.calls.find((call) => call.command === "powershell.exe");
		expect(result.tool).toBe("powershell.exe");
		expect(ps?.args.slice(0, 3)).toEqual(["-NoProfile", "-STA", "-Command"]);
		const script = ps?.args.at(-1) ?? "";
		expect(script.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
		expect(script).toContain("DataFormats]::Html");
		expect(script).toContain("DataFormats]::UnicodeText");
		expect(script).toContain("SetDataObject($data, $true)");
		expect(script).not.toContain("café");
		const written = Object.values(ps?.files ?? {});
		expect(written).toContain("# Hi café");
		expect(written.some((content) => content.startsWith("Version:0.9") && content.includes("<h1>Hi café</h1>"))).toBe(true);
	});

	test("pipes plain text to clip.exe as UTF-16LE without a byte-order mark", async () => {
		const f = fixture(wsl);
		const result = await copyToClipboard({ text: "café •" }, f.seams);
		const clip = f.calls.find((call) => call.command === "clip.exe");
		expect(result.tool).toBe("clip.exe");
		expect(clip?.input).toEqual(Buffer.from("café •", "utf16le"));
	});

	test("reports the PowerShell error when the copy fails", async () => {
		const f = fixture({ ...wsl, fail: "powershell.exe" });
		await expect(copyToClipboard({ text: "a", html: "<p>a</p>" }, f.seams)).rejects.toThrow("powershell.exe: boom");
	});

	test("falls through to Linux tools when PowerShell is missing", async () => {
		const f = fixture({ tools: ["xclip"], wsl: true, env: { DISPLAY: ":0" } });
		const result = await copyToClipboard({ text: "a" }, f.seams);
		expect(result.tool).toBe("xclip");
	});
});

describe("copyToClipboard on macOS", () => {
	const mac = { tools: ["osascript", "pbcopy"], platform: "darwin" as const };

	test("sets html and plain text in one JXA write with file paths", async () => {
		const f = fixture(mac);
		const result = await copyToClipboard({ text: "plain", html: "<p>x</p>" }, f.seams);
		const call = f.calls[0];
		expect(result.tool).toBe("osascript");
		expect(call?.args.slice(0, 2)).toEqual(["-l", "JavaScript"]);
		const script = call?.args.join("\n") ?? "";
		expect(script).toContain("public.html");
		expect(script).toContain("public.utf8-plain-text");
		expect(Object.values(call?.files ?? {})).toEqual(expect.arrayContaining(["plain", "<p>x</p>"]));
	});

	test("pipes plain text to pbcopy", async () => {
		const f = fixture(mac);
		const result = await copyToClipboard({ text: "plain •" }, f.seams);
		expect(result.tool).toBe("pbcopy");
		expect(f.calls[0]?.input?.toString("utf8")).toBe("plain •");
	});
});

describe("copyToClipboard on Linux", () => {
	test("uses wl-copy with the html type on Wayland", async () => {
		const f = fixture({ tools: ["wl-copy", "xclip"], env: { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" } });
		const result = await copyToClipboard({ text: "t", html: "<p>t</p>" }, f.seams);
		expect(result.tool).toBe("wl-copy");
		expect(f.calls[0]?.args).toEqual(["--type", "text/html"]);
		expect(f.calls[0]?.input?.toString("utf8")).toBe("<p>t</p>");
	});

	test("uses xclip on X11 with the html target", async () => {
		const f = fixture({ tools: ["xclip"], env: { DISPLAY: ":0" } });
		const result = await copyToClipboard({ text: "t", html: "<p>t</p>" }, f.seams);
		expect(result.tool).toBe("xclip");
		expect(f.calls[0]?.args).toEqual(["-selection", "clipboard", "-t", "text/html"]);
	});

	test("copies plain text with the text/plain type", async () => {
		const f = fixture({ tools: ["wl-copy"], env: { WAYLAND_DISPLAY: "wayland-0" } });
		await copyToClipboard({ text: "t" }, f.seams);
		expect(f.calls[0]?.args).toEqual(["--type", "text/plain"]);
		expect(f.calls[0]?.input?.toString("utf8")).toBe("t");
	});

	test("names the tools to install when none is available", async () => {
		const f = fixture({ tools: [] });
		await expect(copyToClipboard({ text: "t" }, f.seams)).rejects.toThrow("wl-clipboard");
	});
});
