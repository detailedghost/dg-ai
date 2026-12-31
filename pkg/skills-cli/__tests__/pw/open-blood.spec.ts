import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { main } from "../../src/pw/cli";
import { COMMANDS, type CommandEntry } from "../../src/pw/commands/index";
import { type OpenDeps, runOpen } from "../../src/pw/commands/open/run";
import spec from "../../src/pw/commands/open/spec";
import { statePathFor } from "../../src/pw/core/states";
import { BLOOD_START_ERROR, type BloodProgram, BloodMissingError } from "../../src/pw/core/blood";
import { BrowserMissingError, chromiumExecutable, type LaunchSpec, pickLaunch } from "../../src/pw/core/browser";
import type { ClientHandler } from "../../src/pw/core/spec";
import { findInstalledChromium } from "../../src/utils/find-browser";
import { read, sessionKey } from "../../src/pw/core/registry";
import { argsFor, clientEnv, startFakeDaemon, useTempEnv, useTempScratch } from "../../src/pw/test-support";

useTempScratch();
useTempEnv("XDG_CACHE_HOME");
useTempEnv("AI_STATE_DIR");

const PROGRAM: BloodProgram = { path: "/opt/blood-browser", version: "0.1.1" };
const URL = "http://127.0.0.1:1/";
const FORBIDDEN = ["DG_BROWSER", "DG_VERIFY_BROWSER"] as const;

const made: string[] = [];
const tempDir = (prefix: string): string => {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	made.push(dir);
	return dir;
};

let saved: Record<string, string | undefined>;
beforeEach(() => {
	saved = Object.fromEntries(FORBIDDEN.map((name) => [name, process.env[name]]));
	for (const name of FORBIDDEN) delete process.env[name];
});
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const name of FORBIDDEN) {
		if (saved[name] === undefined) delete process.env[name];
		else process.env[name] = saved[name];
	}
});

function harness(overrides: Partial<OpenDeps> = {}) {
	const launched: LaunchSpec[] = [];
	const resolved: number[] = [];
	const deps: OpenDeps = {
		isWSL: () => false,
		windowsBrowserPresent: () => false,
		pickLaunch: () => ({ channel: "chrome" }),
		chromiumExecutable: () => "/dl/chromium/chrome",
		channelPresent: () => true,
		startDaemon: async (launchSpec) => {
			launched.push(launchSpec);
			return 0;
		},
		startWindowsBrowser: async ({ browser, profileDir }) => ({
			browser: browser ?? "chrome",
			profileDir,
			port: 1,
			cdpUrl: "http://127.0.0.1:1",
			winPid: 7,
		}),
		closeWindowsBrowser: async () => ({ forced: 0, remaining: 0 }),
		windowsProfileDir: async (name) => `C:\\profiles\\${name}`,
		phiSites: () => [],
		bloodEnabled: () => true,
		resolveBlood: () => (resolved.push(1), PROGRAM),
		...overrides,
	};
	return { deps, launched, resolved };
}

const run = (deps: OpenDeps, ...argv: string[]) => {
	const env = clientEnv();
	return runOpen(argsFor(spec, ...argv), env, deps).then((code) => ({ code, env }));
};

describe("--browser=blood while pw.phi_sites is not empty", () => {
	test("refuses before it closes the session that holds the key, and starts nothing", async () => {
		const args = argsFor(spec, "--browser=blood", URL);
		const key = sessionKey({ name: args.session, scratch: true });
		const daemon = await startFakeDaemon(key, { browser: "chromium" });
		const { deps, launched, resolved } = harness({ phiSites: () => ["a.test"] });
		const env = clientEnv();
		try {
			expect(await runOpen(args, env, deps)).toBe(1);
			expect(env.stderr.join("\n")).toContain(BLOOD_START_ERROR);
			expect(launched).toEqual([]);
			expect(resolved).toEqual([]);
			expect(read(key)).not.toBeNull();
		} finally {
			daemon.dispose();
		}
	});

	test("refuses when it cannot read the list", async () => {
		const { deps, launched, resolved } = harness({
			phiSites: () => {
				throw new Error("unreadable");
			},
		});
		const { code, env } = await run(deps, "--browser=blood", URL);
		expect(code).toBe(1);
		expect(env.stderr.join("\n")).toContain(BLOOD_START_ERROR);
		expect(launched).toEqual([]);
		expect(resolved).toEqual([]);
	});
});

describe("--browser=blood", () => {
	test("gives the daemon a scratch headless Blood spec with no fallback member", async () => {
		const { deps, launched } = harness();
		const { code } = await run(deps, "--browser=blood", URL);
		expect(code).toBe(0);
		expect(launched).toHaveLength(1);
		const [blood] = launched;
		expect(blood).toMatchObject({ browser: "blood", mode: "local", scratch: true, profileDir: null, headless: true });
		expect(blood).not.toHaveProperty("storageState");
		expect(blood).not.toHaveProperty("fallback");
		expect(blood?.key).toMatch(/^default@[0-9a-f]{8}$/);
	});

	test("--scratch --headless gives the same spec and prints no notice", async () => {
		const { deps, launched } = harness();
		const plain = await run(deps, "--browser=blood", URL);
		const flagged = await run(deps, "--browser=blood", "--scratch", "--headless", URL);
		expect(launched[1]).toEqual(launched[0] as LaunchSpec);
		expect(plain.env.stderr).toEqual(["Blood Browser has no window: this session runs headless."]);
		expect(flagged.env.stderr).toEqual([]);
	});

	test("without --headless prints the no-window notice one time, after the program is found and before the daemon starts", async () => {
		const order: string[] = [];
		const { deps } = harness({
			resolveBlood: () => (order.push("resolve"), PROGRAM),
			startDaemon: async () => (order.push("start"), 0),
		});
		const env = clientEnv();
		const original = env.err;
		env.err = (text) => (order.push(`err ${text}`), original(text));
		await runOpen(argsFor(spec, "--browser=blood"), env, deps);
		expect(order).toEqual(["resolve", "err Blood Browser has no window: this session runs headless.", "start"]);
	});

	test.each([
		["--profile", "--profile=/p/x", "--browser=blood does not take --profile: dg puts no profile into Blood Browser."],
		["--from", "--from=nope", "--browser=blood does not take --from: dg puts no saved login into Blood Browser."],
		["--wsl-headed", "--wsl-headed", "--browser=blood does not take --wsl-headed: Blood Browser has no window."],
	])("%s is a usage error with exit code 2 and no daemon", async (_name, flag, message) => {
		const { deps, launched, resolved } = harness({ isWSL: () => true });
		const env = clientEnv();
		const error = await runOpen(argsFor(spec, "--browser=blood", flag), env, deps).catch((caught: unknown) => caught);
		expect(error).toMatchObject({ message, exitCode: 2 });
		expect(launched).toEqual([]);
		expect(resolved).toEqual([]);
		expect(env.stderr).toEqual([]);
	});

	test("names the first of --profile, --from and --wsl-headed when there are several", async () => {
		const { deps } = harness();
		const error = await runOpen(argsFor(spec, "--browser=blood", "--wsl-headed", "--from=x", "--profile=/p/x"), clientEnv(), deps).catch((caught: unknown) => caught);
		expect((error as Error).message).toContain("does not take --profile");
		const second = await runOpen(argsFor(spec, "--browser=blood", "--wsl-headed", "--from=x"), clientEnv(), deps).catch((caught: unknown) => caught);
		expect((second as Error).message).toContain("does not take --from");
	});

	test("--from=nope gives the usage text and never reads a saved state", async () => {
		const { deps } = harness();
		const env = clientEnv();
		const error = await runOpen(argsFor(spec, "--browser=blood", "--from=nope"), env, deps).catch((caught: unknown) => caught);
		expect((error as Error).message).not.toContain("No saved state");
		expect(env.stderr.join("\n")).not.toContain("No saved state");
	});

	test("--profile starts no daemon and makes no directory", async () => {
		const { deps, launched } = harness();
		const dir = path.join(tempDir("blood-profile-"), "p");
		await runOpen(argsFor(spec, "--browser=blood", `--profile=${dir}`), clientEnv(), deps).catch(() => undefined);
		expect(launched).toEqual([]);
		expect(existsSync(dir)).toBe(false);
	});

	test("--windows keeps the existing usage text with exit code 2", async () => {
		const { deps } = harness({ isWSL: () => true });
		const error = await runOpen(argsFor(spec, "--browser=blood", "--windows"), clientEnv(), deps).catch((caught: unknown) => caught);
		expect(error).toMatchObject({ message: "--windows supports chrome and msedge", exitCode: 2 });
	});

	test("a missing program starts no daemon and rethrows the exit code 3 error", async () => {
		const { deps, launched } = harness({
			resolveBlood: () => {
				throw new BloodMissingError("Blood Browser not found.");
			},
		});
		const error = await run(deps, "--browser=blood").catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(BloodMissingError);
		expect(launched).toEqual([]);
	});

	test("does not ask for the WSL plan: a Windows browser does not take the open", async () => {
		const { deps, launched } = harness({ isWSL: () => true, windowsBrowserPresent: () => true });
		await run(deps, "--browser=blood", URL);
		expect(launched[0]).toMatchObject({ browser: "blood", mode: "local" });
	});
});

describe("the pick of Blood Browser for a headless scratch open", () => {
	test("gives a Blood spec with fallback: true", async () => {
		const { deps, launched } = harness();
		const { env } = await run(deps, "--scratch", "--headless", URL);
		expect(launched[0]).toMatchObject({ browser: "blood", mode: "local", scratch: true, profileDir: null, headless: true, fallback: true });
		expect(launched[0]).not.toHaveProperty("storageState");
		expect(env.stderr).toEqual([]);
	});

	test.each([
		["no --scratch", () => ["--headless"]],
		["no --headless", () => ["--scratch"]],
		["--browser=chromium", () => ["--scratch", "--headless", "--browser=chromium"]],
		["--browser=chrome", () => ["--scratch", "--headless", "--browser=chrome"]],
		[
			"--from",
			() => {
				writeFileSync(statePathFor("x"), '{"cookies":[],"origins":[]}');
				return ["--scratch", "--headless", "--from=x"];
			},
		],
		["--profile", () => ["--scratch", "--headless", `--profile=${tempDir("blood-profile-")}`]],
		["--wsl-headed", () => ["--scratch", "--headless", "--wsl-headed"]],
	])("is not picked with %s", async (_name, flags) => {
		const { deps, launched, resolved } = harness({ isWSL: () => _name === "--wsl-headed" });
		await run(deps, ...flags(), URL);
		expect(launched).toHaveLength(1);
		expect(launched[0]?.browser).not.toBe("blood");
		expect(resolved).toEqual([]);
	});

	test("is not picked with --wsl-headed outside WSL", async () => {
		const { deps, launched, resolved } = harness({ isWSL: () => false });
		await run(deps, "--scratch", "--headless", "--wsl-headed", URL);
		expect(launched[0]?.browser).not.toBe("blood");
		expect(resolved).toEqual([]);
	});

	test.each(FORBIDDEN)("is not picked when %s has a value, and resolveBlood does not run", async (name) => {
		process.env[name] = "/usr/bin/chromium";
		const { deps, launched, resolved } = harness();
		await run(deps, "--scratch", "--headless", URL);
		expect(launched[0]?.browser).not.toBe("blood");
		expect(resolved).toEqual([]);
	});

	test("is not picked when the switch is off", async () => {
		const { deps, launched, resolved } = harness({ bloodEnabled: () => false });
		await run(deps, "--scratch", "--headless", URL);
		expect(launched[0]?.browser).not.toBe("blood");
		expect(resolved).toEqual([]);
	});

	test.each([
		["a listed site", () => ["http://ehr.localhost"]],
		["a list that cannot be read", () => {
			throw new Error("config broken");
		}],
	])("is not picked with %s", async (_name, phiSites) => {
		const { deps, launched, resolved } = harness({ phiSites });
		await run(deps, "--scratch", "--headless", URL).catch(() => undefined);
		expect(launched[0]?.browser).not.toBe("blood");
		expect(resolved).toEqual([]);
	});

	test.each([
		["a picked open", ["--scratch", "--headless"]],
		["an open in Chromium", ["--scratch", "--headless", "--browser=chromium"]],
	])("%s starts no browser at all while the list cannot be read", async (_name, flags) => {
		const { deps, launched } = harness({
			phiSites: () => {
				throw new Error("config broken");
			},
		});
		await expect(run(deps, ...flags, URL)).rejects.toThrow("config broken");
		expect(launched).toEqual([]);
	});

	test("runs as the base does and prints nothing when the program is missing", async () => {
		const seen: LaunchSpec[] = [];
		const { deps } = harness({
			resolveBlood: () => {
				throw new BloodMissingError("Blood Browser not found.");
			},
			startDaemon: async (launchSpec) => (seen.push(launchSpec), 4),
		});
		const { code, env } = await run(deps, "--scratch", "--headless", URL);
		expect(code).toBe(4);
		expect(seen[0]?.browser).toBe("chrome");
		expect(env.stderr).toEqual([]);
		expect(env.stdout).toEqual([]);
	});

	test("on WSL, --scratch with no --headless gives Blood, with a Windows browser and with none", async () => {
		for (const present of [true, false]) {
			const { deps, launched } = harness({ isWSL: () => true, windowsBrowserPresent: () => present });
			await run(deps, "--scratch", URL);
			expect(launched[0]).toMatchObject({ browser: "blood", fallback: true, headless: true });
		}
	});

	test("on WSL with a Windows browser, --headless with no --scratch takes the Windows browser path", async () => {
		const { deps, launched } = harness({ isWSL: () => true, windowsBrowserPresent: () => true });
		await run(deps, "--headless", URL);
		expect(launched[0]).toMatchObject({ mode: "cdp" });
	});

	test("a mail session with a profile stays on its profile", async () => {
		const { deps, launched } = harness();
		const dir = tempDir("blood-mail-");
		await run(deps, "-s=mail", `--profile=${dir}`, "--headless");
		expect(launched[0]?.browser).not.toBe("blood");
		expect(launched[0]?.profileDir).toBe(dir);
	});

	test("open and open --headless keep the default profile directory", async () => {
		for (const flags of [[], ["--headless"]]) {
			const { deps, launched } = harness();
			await run(deps, ...flags, URL);
			expect(launched[0]?.browser).not.toBe("blood");
			expect(launched[0]?.profileDir).toMatch(/profiles/);
		}
	});
});

describe("pw main with --browser=blood and no program", () => {
	test("returns 3 with the message as the only text on stderr", async () => {
		const message = new BloodMissingError("Blood Browser not found.").message;
		const deps = harness({
			resolveBlood: () => {
				throw new BloodMissingError(message);
			},
		}).deps;
		const open: ClientHandler = (args, env) => runOpen(args, env, deps);
		const commands: readonly CommandEntry[] = COMMANDS.map((entry) =>
			entry.spec.name === "open" ? { ...entry, load: async () => ({ default: open }) } : entry,
		);
		const env = clientEnv();
		expect(await main(["open", "--browser=blood"], env, commands)).toBe(3);
		expect(env.stderr).toEqual([message]);
		expect(env.stdout).toEqual([]);
	});
});

describe("the default wiring of the off switch", () => {
	const withBloodVar = async (value: string, work: () => Promise<void>) => {
		const before = process.env["DG_PW_BLOOD"];
		process.env["DG_PW_BLOOD"] = value;
		try {
			await work();
		} finally {
			if (before === undefined) delete process.env["DG_PW_BLOOD"];
			else process.env["DG_PW_BLOOD"] = before;
		}
	};
	const open = async (value: string) => {
		const { bloodEnabled: _unused, ...rest } = harness().deps;
		const launched: LaunchSpec[] = [];
		const deps: OpenDeps = { ...rest, startDaemon: async (spec) => (launched.push(spec), 0) };
		await withBloodVar(value, async () => void (await run(deps, "--scratch", "--headless", URL)));
		return launched[0]?.browser;
	};

	test("DG_PW_BLOOD=0 picks Chromium and DG_PW_BLOOD=1 picks Blood when the deps name no bloodEnabled", async () => {
		expect(await open("0")).not.toBe("blood");
		expect(await open("1")).toBe("blood");
	});
});

describe("the Chromium finders never return Blood Browser", () => {
	test("pickLaunch, chromiumExecutable and findInstalledChromium ignore a program at the Blood places", () => {
		const dir = tempDir("blood-finders-");
		const bin = path.join(dir, ".local", "bin");
		mkdirSync(bin, { recursive: true });
		const file = path.join(bin, "blood-browser");
		writeFileSync(file, "#!/bin/sh\necho 'blood-browser 0.1.1'\n");
		chmodSync(file, 0o755);
		const installed = () =>
			findInstalledChromium({ env: { DG_BLOOD_BROWSER: file }, platform: "linux", which: (name) => Bun.which(name, { PATH: bin }), exists: existsSync });
		expect(installed()).toBeNull();
		expect(chromiumExecutable({ installed, downloaded: () => null })).toBeNull();
		expect(() => pickLaunch({ system: () => false, installed, downloaded: () => null })).toThrow(BrowserMissingError);
	});

	test("the test preload turns Blood Browser off", () => {
		expect(process.env["DG_PW_BLOOD"]).toBe("0");
	});
});

describe("DG_BROWSER on Blood Browser", () => {
	const OVERRIDE =
		"dg: DG_BROWSER points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset DG_BROWSER.";
	const bloodFile = (): string => {
		const dir = tempDir("blood-override-");
		const file = path.join(dir, "blood-browser");
		writeFileSync(file, "#!/bin/sh\necho 'blood-browser 0.1.1'\n");
		chmodSync(file, 0o755);
		return file;
	};

	test("pw open with no --browser stops with the override text, starts no daemon and makes no profile directory", async () => {
		process.env["DG_BROWSER"] = bloodFile();
		const { deps, launched } = harness({ pickLaunch: () => pickLaunch() });
		const error = await runOpen(argsFor(spec, URL), clientEnv(), deps).catch((caught: unknown) => caught);
		expect(error).toMatchObject({ message: OVERRIDE, exitCode: 1 });
		expect(launched).toEqual([]);
		expect(existsSync(path.join(process.env["XDG_CACHE_HOME"] as string, "playwright-cli", "profiles"))).toBe(false);
	});

	test("pw open --browser=blood with both variables set starts one daemon and prints no override text", async () => {
		const file = bloodFile();
		process.env["DG_BROWSER"] = file;
		process.env["DG_BLOOD_BROWSER"] = file;
		const { deps, launched } = harness({ pickLaunch: () => pickLaunch() });
		const env = clientEnv();
		try {
			expect(await runOpen(argsFor(spec, "--browser=blood", "--headless", URL), env, deps)).toBe(0);
		} finally {
			delete process.env["DG_BLOOD_BROWSER"];
		}
		expect(launched).toHaveLength(1);
		expect(env.stderr.join("\n")).not.toContain("points at Blood Browser");
	});

	test("pw list and pw close run as before because the check of each call does not throw", async () => {
		process.env["DG_BROWSER"] = bloodFile();
		for (const verb of ["list", "close"]) {
			const env = clientEnv();
			expect([verb, await main([verb], env)]).toEqual([verb, verb === "close" ? 1 : 0]);
			expect(env.stderr.join("\n")).not.toContain("points at Blood Browser");
		}
	});
});
