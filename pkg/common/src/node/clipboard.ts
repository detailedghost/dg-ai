import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWSL } from "./process";

export type ClipboardPayload = { text: string; html?: string };

export type ClipboardRun = (
	command: string,
	args: string[],
	input?: Uint8Array,
) => Promise<{ status: number; stdout: string; stderr: string }>;

/** Injectable platform, environment, tool lookup and process runner for copyToClipboard. */
export type ClipboardSeams = {
	platform?: NodeJS.Platform;
	wsl?: boolean;
	env?: Record<string, string | undefined>;
	which?: (command: string) => string | null;
	run?: ClipboardRun;
};

const HEADER_FIELDS = ["StartHTML", "EndHTML", "StartFragment", "EndFragment"] as const;

const NO_BACKEND = "no clipboard tool found. Install wl-clipboard (Wayland) or xclip (X11), or run inside WSL or macOS.";

const POWERSHELL_SCRIPT = (htmlPath: string, textPath: string): string =>
	[
		"Add-Type -AssemblyName System.Windows.Forms",
		`$html = [System.IO.File]::ReadAllText('${htmlPath}', [System.Text.Encoding]::UTF8)`,
		`$text = [System.IO.File]::ReadAllText('${textPath}', [System.Text.Encoding]::UTF8)`,
		"$data = New-Object System.Windows.Forms.DataObject",
		"$data.SetData([System.Windows.Forms.DataFormats]::Html, $html)",
		"$data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $text)",
		"[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)",
	].join("\n");

const JXA_SCRIPT = [
	"ObjC.import('AppKit');",
	"function run(argv) {",
	"  const read = (path) => $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);",
	"  const board = $.NSPasteboard.generalPasteboard;",
	"  board.clearContents;",
	"  board.setStringForType(read(argv[0]), 'public.html');",
	"  board.setStringForType(read(argv[1]), 'public.utf8-plain-text');",
	"}",
].join("\n");

function header(offsets: readonly number[]): string {
	const lines = HEADER_FIELDS.map((name, index) => `${name}:${String(offsets[index] ?? 0).padStart(10, "0")}\r\n`);
	return `Version:0.9\r\n${lines.join("")}`;
}

/** Wraps a fragment in the Windows CF_HTML clipboard envelope; offsets count UTF-8 bytes. */
export function cfHtml(fragment: string): string {
	const before = "<html><body>\r\n<!--StartFragment-->";
	const after = "<!--EndFragment-->\r\n</body></html>";
	const size = (text: string): number => Buffer.byteLength(text, "utf8");
	const startHtml = size(header([]));
	const startFragment = startHtml + size(before);
	const endFragment = startFragment + size(fragment);
	const endHtml = endFragment + size(after);
	return `${header([startHtml, endHtml, startFragment, endFragment])}${before}${fragment}${after}`;
}

const defaultRun: ClipboardRun = (command, args, input) =>
	new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.on("error", reject);
		child.stdin.on("error", () => undefined);
		child.on("close", (code) =>
			resolve({
				status: code ?? 1,
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
			}),
		);
		child.stdin.end(input);
	});

function check(tool: string, result: { status: number; stderr: string }): { tool: string } {
	if (result.status !== 0) throw new Error(`${tool}: ${result.stderr.trim() || `exited with status ${result.status}`}`);
	return { tool };
}

async function withFiles<T>(files: Record<string, string>, use: (paths: Record<string, string>) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), "dg-clip-"));
	try {
		const paths: Record<string, string> = {};
		for (const [name, content] of Object.entries(files)) {
			paths[name] = join(dir, name);
			writeFileSync(paths[name], content, { mode: 0o600 });
		}
		return await use(paths);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function viaPowerShell(payload: Required<ClipboardPayload>, run: ClipboardRun): Promise<{ tool: string }> {
	return withFiles({ "message.html": cfHtml(payload.html), "message.txt": payload.text }, async (paths) => {
		const windowsPath = async (path: string): Promise<string> => {
			const converted = await run("wslpath", ["-w", path]);
			if (converted.status !== 0) throw new Error(`wslpath: ${converted.stderr.trim()}`);
			return converted.stdout.trim().replace(/'/g, "''");
		};
		const script = POWERSHELL_SCRIPT(await windowsPath(paths["message.html"] ?? ""), await windowsPath(paths["message.txt"] ?? ""));
		return check("powershell.exe", await run("powershell.exe", ["-NoProfile", "-STA", "-Command", script]));
	});
}

async function viaJxa(payload: Required<ClipboardPayload>, run: ClipboardRun): Promise<{ tool: string }> {
	return withFiles({ "message.html": payload.html, "message.txt": payload.text }, async (paths) =>
		check("osascript", await run("osascript", ["-l", "JavaScript", "-e", JXA_SCRIPT, paths["message.html"] ?? "", paths["message.txt"] ?? ""])),
	);
}

/**
 * Copies a message to the system clipboard and names the tool used.
 * Windows and macOS get HTML and plain text together; wl-copy and xclip hold one type per copy, so HTML wins there.
 */
export async function copyToClipboard(payload: ClipboardPayload, seams: ClipboardSeams = {}): Promise<{ tool: string }> {
	const platform = seams.platform ?? process.platform;
	const env = seams.env ?? process.env;
	const which = seams.which ?? ((command: string) => Bun.which(command));
	const run = seams.run ?? defaultRun;
	const { html } = payload;
	const both = html === undefined ? undefined : { text: payload.text, html };
	const utf8 = (text: string): Uint8Array => Buffer.from(text, "utf8");

	if (platform === "darwin") {
		if (both && which("osascript")) return viaJxa(both, run);
		if (which("pbcopy")) return check("pbcopy", await run("pbcopy", [], utf8(payload.text)));
	}
	if ((seams.wsl ?? isWSL()) && platform === "linux") {
		if (both && which("powershell.exe")) return viaPowerShell(both, run);
		if (!both && which("clip.exe")) return check("clip.exe", await run("clip.exe", [], Buffer.from(payload.text, "utf16le")));
	}
	if (platform === "linux" || platform === "darwin") {
		const type = html === undefined ? "text/plain" : "text/html";
		const body = utf8(html ?? payload.text);
		if (env.WAYLAND_DISPLAY && which("wl-copy")) return check("wl-copy", await run("wl-copy", ["--type", type], body));
		if (env.DISPLAY && which("xclip")) return check("xclip", await run("xclip", ["-selection", "clipboard", "-t", type], body));
	}
	throw new Error(NO_BACKEND);
}
