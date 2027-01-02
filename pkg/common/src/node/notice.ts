import { existsSync } from "node:fs";
import type { ClipboardRun } from "./clipboard";
import { isWSL, runCapture } from "./process";

export type DesktopNotice = { title: string; body: string };
export type NoticeResult = "sent" | "failed" | "off";

export type NoticeSeams = {
	platform?: NodeJS.Platform;
	wsl?: boolean;
	which?: (command: string) => string | null;
	run?: ClipboardRun;
};

const TIMEOUT_MS = 10_000;
const WSL_POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";

const OSASCRIPT_SCRIPT = "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run";

const POWERSHELL_SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	"$data = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json",
	"[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
	"$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
	"$nodes = $xml.GetElementsByTagName('text')",
	"[void]$nodes.Item(0).AppendChild($xml.CreateTextNode($data.title))",
	"[void]$nodes.Item(1).AppendChild($xml.CreateTextNode($data.body))",
	"$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
	"[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('dg').Show($toast)",
].join("\n");

const defaultRun: ClipboardRun = async (command, args, input) => {
	const result = await runCapture(command, args, { stdin: input, timeoutMs: TIMEOUT_MS });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

type Invocation = { command: string; args: string[]; input?: Uint8Array };

/** The notice tool that `sendDesktopNotice` runs on this platform. */
export function noticeTool(platform: NodeJS.Platform = process.platform, wsl: boolean = isWSL()): string | undefined {
	if (platform === "darwin") return "osascript";
	if (platform === "win32" || (platform === "linux" && wsl)) return "powershell.exe";
	if (platform === "linux") return "notify-send";
	return undefined;
}

/** The path of a notice tool. A service on WSL has no Windows folder in its PATH, so PowerShell has a fixed fallback. */
export function findNoticeTool(
	command: string,
	onPath: (command: string) => string | null = (name) => Bun.which(name),
	exists: (path: string) => boolean = existsSync,
): string | null {
	const found = onPath(command);
	if (found || command !== "powershell.exe") return found;
	return exists(WSL_POWERSHELL) ? WSL_POWERSHELL : null;
}

function invocation(notice: DesktopNotice, platform: NodeJS.Platform, wsl: boolean, which: (command: string) => string | null): Invocation | undefined {
	const tool = noticeTool(platform, wsl);
	const found = tool && which(tool);
	if (!tool || !found) return undefined;
	if (tool === "osascript") return { command: tool, args: ["-e", OSASCRIPT_SCRIPT, notice.title, notice.body] };
	if (tool === "powershell.exe") {
		const line = Buffer.from(JSON.stringify({ title: notice.title, body: notice.body }), "utf8").toString("base64");
		return { command: found === WSL_POWERSHELL ? found : tool, args: ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_SCRIPT], input: Buffer.from(`${line}\n`, "utf8") };
	}
	return { command: tool, args: ["--app-name=dg", "--", notice.title, notice.body] };
}

/** Shows a plain desktop notice with the tool of the platform. Never throws: `off` means no tool, `failed` means the tool did not exit 0. */
export async function sendDesktopNotice(notice: DesktopNotice, seams: NoticeSeams = {}): Promise<NoticeResult> {
	try {
		const which = seams.which ?? ((command: string) => findNoticeTool(command));
		const call = invocation(notice, seams.platform ?? process.platform, seams.wsl ?? isWSL(), which);
		if (!call) return "off";
		const result = await (seams.run ?? defaultRun)(call.command, call.args, call.input);
		return result.status === 0 ? "sent" : "failed";
	} catch {
		return "failed";
	}
}
