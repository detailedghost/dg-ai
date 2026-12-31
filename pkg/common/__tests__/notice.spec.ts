import { describe, expect, test } from "bun:test";
import type { ClipboardRun } from "../src/node/clipboard";
import { noticeTool, sendDesktopNotice } from "../src/node/notice";

type Call = { command: string; args: string[]; input?: Buffer };

const NASTY = "it's \"quoted\" $(touch x) `id` ; rm -rf /\nsecond line";

function fixture(options: { tools: string[]; platform?: NodeJS.Platform; wsl?: boolean; status?: number; reject?: boolean }) {
	const calls: Call[] = [];
	const run: ClipboardRun = async (command, args, input) => {
		calls.push({ command, args, input: input ? Buffer.from(input) : undefined });
		if (options.reject) throw new Error("spawn failed");
		return { status: options.status ?? 0, stdout: "", stderr: "" };
	};
	const seams = {
		platform: options.platform ?? "linux",
		wsl: options.wsl ?? false,
		which: (name: string) => (options.tools.includes(name) ? `/bin/${name}` : null),
		run,
	};
	return { calls, seams };
}

const decode = (input: Buffer | undefined) => JSON.parse(Buffer.from(input?.toString("utf8").trim() ?? "", "base64").toString("utf8"));

describe("sendDesktopNotice on linux", () => {
	test("starts notify-send with the text after the end of the options", async () => {
		const f = fixture({ tools: ["notify-send"] });

		const result = await sendDesktopNotice({ title: "dg snipe", body: "snipe fake-shop: at-review" }, f.seams);

		expect(result).toBe("sent");
		expect(f.calls).toEqual([{ command: "notify-send", args: ["--app-name=dg", "--", "dg snipe", "snipe fake-shop: at-review"] }]);
	});

	test("keeps a body that starts with a dash as the last argument", async () => {
		const f = fixture({ tools: ["notify-send"] });

		await sendDesktopNotice({ title: "dg snipe", body: "--urgency=critical" }, f.seams);

		expect(f.calls[0]?.args).toEqual(["--app-name=dg", "--", "dg snipe", "--urgency=critical"]);
	});

	test("passes a body with quotes, a command substitution, a backtick, a semicolon and a line break unchanged", async () => {
		const f = fixture({ tools: ["notify-send"] });

		await sendDesktopNotice({ title: "dg snipe", body: NASTY }, f.seams);

		expect(f.calls[0]?.args.at(-1)).toBe(NASTY);
	});
});

describe("sendDesktopNotice on macOS", () => {
	test("uses one fixed script and gives the title and the body as run arguments", async () => {
		const f = fixture({ tools: ["osascript"], platform: "darwin" });

		await sendDesktopNotice({ title: "dg snipe", body: "first body" }, f.seams);
		await sendDesktopNotice({ title: "dg snipe", body: NASTY }, f.seams);

		const [first, second] = f.calls;
		expect(first?.command).toBe("osascript");
		expect(first?.args.slice(-2)).toEqual(["dg snipe", "first body"]);
		expect(second?.args.slice(-2)).toEqual(["dg snipe", NASTY]);
		expect(first?.args.slice(0, -2)).toEqual(second?.args.slice(0, -2) ?? []);
		expect(first?.args.slice(0, -2).join(" ")).not.toContain("first body");
	});
});

describe.each([
	["WSL", { platform: "linux", wsl: true }],
	["Windows", { platform: "win32", wsl: false }],
] as const)("sendDesktopNotice on %s", (_name, where) => {
	test("uses one fixed argv and sends the text as one base64 JSON line on stdin", async () => {
		const f = fixture({ tools: ["powershell.exe"], ...where });

		await sendDesktopNotice({ title: "dg snipe", body: "first body" }, f.seams);
		await sendDesktopNotice({ title: "dg snipe", body: NASTY }, f.seams);

		const [first, second] = f.calls;
		expect(first?.command).toBe("powershell.exe");
		expect(first?.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
		expect(first?.args).toEqual(second?.args ?? []);
		for (const arg of first?.args ?? []) {
			expect(arg).not.toContain("dg snipe");
			expect(arg).not.toContain("first body");
		}
		expect(first?.input?.toString("utf8")).toMatch(/^[A-Za-z0-9+/=]+\n?$/);
		expect(decode(first?.input)).toEqual({ title: "dg snipe", body: "first body" });
		expect(decode(second?.input)).toEqual({ title: "dg snipe", body: NASTY });
	});
});

describe("sendDesktopNotice results", () => {
	test("a tool that exits 1 gives failed", async () => {
		const f = fixture({ tools: ["notify-send"], status: 1 });

		expect(await sendDesktopNotice({ title: "t", body: "b" }, f.seams)).toBe("failed");
	});

	test("a run that rejects gives failed and never throws", async () => {
		const f = fixture({ tools: ["notify-send"], reject: true });

		expect(await sendDesktopNotice({ title: "t", body: "b" }, f.seams)).toBe("failed");
	});

	test("a which that throws gives failed", async () => {
		const f = fixture({ tools: [] });

		const result = await sendDesktopNotice({ title: "t", body: "b" }, {
			...f.seams,
			which: () => {
				throw new Error("no lookup");
			},
		});

		expect(result).toBe("failed");
	});

	test("no tool gives off and starts no process", async () => {
		const f = fixture({ tools: [] });

		expect(await sendDesktopNotice({ title: "t", body: "b" }, f.seams)).toBe("off");
		expect(f.calls).toHaveLength(0);
	});

	test("an unsupported platform gives off and starts no process", async () => {
		const f = fixture({ tools: ["notify-send", "osascript", "powershell.exe"], platform: "freebsd" });

		expect(await sendDesktopNotice({ title: "t", body: "b" }, f.seams)).toBe("off");
		expect(f.calls).toHaveLength(0);
	});

	test("WSL without powershell.exe gives off and does not fall back to notify-send", async () => {
		const f = fixture({ tools: ["notify-send"], wsl: true });

		expect(await sendDesktopNotice({ title: "t", body: "b" }, f.seams)).toBe("off");
		expect(f.calls).toHaveLength(0);
	});
});

describe("noticeTool", () => {
	test.each([
		["darwin", false, "osascript"],
		["win32", false, "powershell.exe"],
		["linux", true, "powershell.exe"],
		["linux", false, "notify-send"],
		["freebsd", false, undefined],
	] as const)("picks the tool that sendDesktopNotice runs on %s (wsl %p)", (platform, wsl, tool) => {
		expect(noticeTool(platform, wsl)).toBe(tool);
	});
});
