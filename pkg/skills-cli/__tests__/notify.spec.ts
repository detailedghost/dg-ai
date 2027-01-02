import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DesktopNotice, type NoticeResult, resolveDgPaths } from "@dg/common/node";
import type { DoctorContext } from "../src/doctor/types";
import { noticesEnabled } from "@dg/common/node/notice-switch";
import { main } from "../src/notify";
import { notifyChecks } from "../src/notify-doctor";

const on = () => true;

function fakeSend(result: NoticeResult) {
	const sent: DesktopNotice[] = [];
	return {
		sent,
		send: async (notice: DesktopNotice) => {
			sent.push(notice);
			return result;
		},
	};
}

let stdout: Mock<typeof process.stdout.write>;
let stderr: Mock<typeof process.stderr.write>;
beforeEach(() => {
	stdout = spyOn(process.stdout, "write").mockImplementation(() => true);
	stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
	stdout.mockRestore();
	stderr.mockRestore();
});

const written = (spy: Mock<typeof process.stdout.write>) =>
	spy.mock.calls.map((call) => String(call[0])).join("");

describe("dg notify", () => {
	test("sends the title and body as one desktop notice and prints sent", async () => {
		const f = fakeSend("sent");
		const code = await main(
			["--title", "dg channel review", "--body", "AWS SSO is signed out."],
			f.send,
			on,
		);
		expect(code).toBe(0);
		expect(f.sent).toEqual([
			{ title: "dg channel review", body: "AWS SSO is signed out." },
		]);
		expect(written(stdout)).toBe("sent\n");
	});

	test.each([
		["failed", 1],
		["off", 1],
	] as const)(
		"exits %s with %d when the notice is not shown",
		async (result, expected) => {
			const f = fakeSend(result);
			expect(await main(["--title", "t", "--body", "b"], f.send, on)).toBe(
				expected,
			);
			expect(written(stdout)).toBe(`${result}\n`);
		},
	);

	test.each([
		[["--body", "b"]],
		[["--title", "t"]],
		[["--title", "", "--body", "b"]],
		[["--title", "t", "--body"]],
		[["--title", "t", "--body", "b", "extra"]],
	])("refuses %j with exit 2 and sends nothing", async (argv) => {
		const f = fakeSend("sent");
		expect(await main(argv, f.send, on)).toBe(2);
		expect(f.sent).toEqual([]);
		expect(written(stderr)).toContain("Usage: dg notify");
	});

	test.each([
		[["--title", "Usage", "--body", "-h"]],
		[["--title", "--help", "--body", "b"]],
	])("sends %j as literal text, not as a help request", async (argv) => {
		const f = fakeSend("sent");
		expect(await main(argv, f.send, on)).toBe(0);
		expect(f.sent).toHaveLength(1);
	});

	test("prints usage for --help and sends nothing", async () => {
		const f = fakeSend("sent");
		expect(await main(["--help"], f.send, on)).toBe(0);
		expect(f.sent).toEqual([]);
		expect(written(stdout)).toContain(
			"Usage: dg notify --title <text> --body <text>",
		);
	});
});

describe("dg notify off switch", () => {
	let home: string;
	let env: Record<string, string>;
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "dg-notify-"));
		env = { HOME: home, DG_HOME: home };
	});
	afterEach(() => {
		rmSync(home, { recursive: true, force: true });
	});

	function configure(line: string) {
		mkdirSync(join(home, "config"), { recursive: true });
		writeFileSync(join(home, "config", "config.toml"), `[plugins.notify.settings]\n${line}\n`);
	}

	const argv = ["--title", "t", "--body", "b"];

	test("shows nothing, prints off and exits 0 when notices are turned off", async () => {
		configure("enabled = false");
		const f = fakeSend("sent");
		expect(await main(argv, f.send, () => noticesEnabled(env))).toBe(0);
		expect(f.sent).toEqual([]);
		expect(written(stdout)).toBe("off\n");
	});

	test("still refuses bad arguments with exit 2 when notices are turned off", async () => {
		const f = fakeSend("sent");
		expect(await main(["--title", "t"], f.send, () => false)).toBe(2);
	});

	test.each([[undefined], ["enabled = true"]])("sends the notice with config line %j", async (line) => {
		if (line) configure(line);
		expect(noticesEnabled(env)).toBe(true);
	});

	test.each([['enabled = "false"'], ["enabled = 0"]])("refuses the non-boolean config line %j and sends nothing", async (line) => {
		configure(line);
		const f = fakeSend("sent");
		await expect(main(argv, f.send, () => noticesEnabled(env))).rejects.toThrow(
			"plugins.notify.settings.enabled must be a boolean",
		);
		expect(f.sent).toEqual([]);
	});

	test("is not blocked by a broken legacy config file when there is no config.toml", async () => {
		mkdirSync(join(home, "config", "ssms"), { recursive: true });
		writeFileSync(join(home, "config", "ssms", "config.yaml"), "a: [\n");
		expect(noticesEnabled(env)).toBe(true);
		expect((await switchCheck()).status).toBe("ok");
	});

	test.skipIf(process.platform === "win32")("sends nothing when config.toml is there but cannot be reached", async () => {
		mkdirSync(join(home, "config"), { recursive: true });
		const file = join(home, "config", "config.toml");
		symlinkSync(file, file);
		const f = fakeSend("sent");
		await expect(main(argv, f.send, () => noticesEnabled(env))).rejects.toThrow("ELOOP");
		expect(f.sent).toEqual([]);
		await expectUnreachable();
	});

	test.skipIf(process.platform === "win32")("sends nothing when config.toml is a link to a missing file", async () => {
		mkdirSync(join(home, "config"), { recursive: true });
		symlinkSync(join(home, "unavailable.toml"), join(home, "config", "config.toml"));
		const f = fakeSend("sent");
		await expect(main(argv, f.send, () => noticesEnabled(env))).rejects.toThrow("broken link");
		expect(f.sent).toEqual([]);
		await expectUnreachable();
	});

	test.skipIf(process.platform === "win32")("sends nothing when the config folder is a link to a missing folder", async () => {
		symlinkSync(join(home, "unavailable"), join(home, "config"));
		const f = fakeSend("sent");
		await expect(main(argv, f.send, () => noticesEnabled(env))).rejects.toThrow("broken link");
		expect(f.sent).toEqual([]);
		await expectUnreachable();
	});

	test.skipIf(process.platform === "win32")("sends the notice when a working folder link holds no config.toml", async () => {
		const real = join(home, "real-config");
		mkdirSync(real);
		symlinkSync(real, join(home, "config"));
		expect(noticesEnabled(env)).toBe(true);
		expect((await switchCheck()).status).toBe("ok");
	});

	test("--help names the commands that turn notices off and on", async () => {
		await main(["--help"]);
		expect(written(stdout)).toContain("dg config set plugins.notify.settings.enabled false");
		expect(written(stdout)).toContain("dg config set plugins.notify.settings.enabled true");
	});

	const context = () => ({ home, env, paths: resolveDgPaths({ env }) }) as DoctorContext;
	const switchCheck = () => {
		const check = notifyChecks.find((candidate) => candidate.id === "notify-switch");
		if (!check) throw new Error("no notify-switch check");
		return check.run(context());
	};

	const expectUnreachable = async () => {
		const result = await switchCheck();
		expect(result.status).toBe("fail");
		expect(result.detail).toContain("Repair the link or permissions");
		expect(result.fix).toBeUndefined();
	};

	test("doctor warns that notices are turned off and names the command to turn them on", async () => {
		configure("enabled = false");
		const result = await switchCheck();
		expect(result.status).toBe("warn");
		expect(result.detail).toContain("turned off");
		expect(result.detail).toContain("dg config set plugins.notify.settings.enabled true");
		expect(result.fix).toBeUndefined();
	});

	test("doctor passes when notices are on", async () => {
		expect((await switchCheck()).status).toBe("ok");
	});

	test("doctor fails on a value that is not a boolean and names the editor command", async () => {
		configure('enabled = "no"');
		const result = await switchCheck();
		expect(result.status).toBe("fail");
		expect(result.fix).toBe("dg config edit");
	});
});
