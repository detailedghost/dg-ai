import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	bootstrapCommand,
	credentialStoreCheck,
	daemonCheck,
	installCommand,
	keychainFix,
	upgradeCommand,
} from "../src/doctor/checks";
import { pwChecks } from "../src/pw/doctor";
import { createContext } from "../src/doctor/runner";
import { sharedChecks } from "../src/doctor/shared";
import { compareVersions, versionGte } from "../src/utils/lib";
import {
	doctorWorld,
	FAKE_SESSION_ID,
	type FakeCredentialDaemon,
	startFakeCredentialDaemon,
} from "./doctor-fixtures";

let world: ReturnType<typeof doctorWorld>;

beforeEach(() => {
	world = doctorWorld();
});

let daemon: FakeCredentialDaemon | undefined;

afterEach(() => {
	daemon?.stop();
	daemon = undefined;
	world.cleanup();
});

function context() {
	return createContext({ home: world.home, env: world.env() });
}

describe("doctor install and upgrade hints", () => {
	test.each([
		["linux", "sudo apt-get install -y git"],
		["darwin", "brew install git"],
		["win32", "winget install Git.Git"],
	] as const)("installs git on %s", (platform, expected) => {
		expect(installCommand("git", platform)).toBe(expected);
	});

	test.each([
		["linux", "sudo apt-get install --only-upgrade -y git"],
		["darwin", "brew upgrade git"],
		["win32", "winget upgrade Git.Git"],
	] as const)("upgrades git on %s", (platform, expected) => {
		expect(upgradeCommand("git", platform)).toBe(expected);
	});

	test("a tool without a platform hint gets a plain-words hint, not a probe", () => {
		expect(installCommand("xclip", "darwin")).toContain("install xclip");
		expect(installCommand("no-such-tool", "linux")).toContain(
			"install no-such-tool",
		);
		expect(upgradeCommand("no-such-tool", "linux")).not.toContain("command -v");
	});

	test("a package-manager-neutral tool uses the same command everywhere", () => {
		expect(installCommand("codex", "win32")).toBe(
			installCommand("codex", "linux"),
		);
	});
});

describe("doctor bootstrap command", () => {
	test("uses the shell script off Windows and the PowerShell script on it", () => {
		const ctx = context();
		expect(bootstrapCommand(ctx, "linux")).toBe(
			"curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh",
		);
		expect(bootstrapCommand(ctx, "win32")).toBe(
			"irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1 | iex",
		);
	});

	test("a CLI-only install keeps the CLI-only form on both platforms", () => {
		const ctx = context();
		mkdirSync(ctx.paths.configDir, { recursive: true });
		writeFileSync(ctx.paths.cliOnlyMarker, "");
		expect(bootstrapCommand(ctx, "linux")).toEndWith("-s -- --cli-only");
		expect(bootstrapCommand(ctx, "win32")).toBe(
			"& ([scriptblock]::Create((irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1))) -CliOnly",
		);
	});
});

describe("doctor shared root fix", () => {
	test("quotes a path that contains a single quote", async () => {
		const blocker = join(world.home, "it's a file");
		writeFileSync(blocker, "");
		const ctx = createContext({
			home: world.home,
			env: { HOME: world.home, AI_STATE_DIR: join(blocker, "state") },
		});
		const check = sharedChecks.find((entry) => entry.id === "state-root");
		const result = await check?.run(ctx);
		expect(result?.fix).toContain("it'\\''s a file");
	});
});

describe("version ordering", () => {
	test("orders dotted versions and ignores a leading v", () => {
		expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
		expect(compareVersions("v2.0", "2.0.0")).toBe(0);
		expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
		expect(versionGte("2.17.0", "2.17.0")).toBe(true);
		expect(versionGte("2.16.9", "2.17.0")).toBe(false);
	});
});

describe("credential-store check without a usable session", () => {
	let originalCwd: string;

	beforeEach(() => {
		originalCwd = process.cwd();
		process.chdir(world.home);
	});

	afterEach(() => process.chdir(originalCwd));

	const sessionFile = () => join(world.paths.sessionsDir, `${FAKE_SESSION_ID}.json`);

	test("a missing session warns with dg agent start and never dg install", async () => {
		daemon = startFakeCredentialDaemon(world, []);
		rmSync(sessionFile());
		const result = await credentialStoreCheck.run(context());
		expect(result.status).toBe("warn");
		expect(result.fix).toBe("dg agent start");
		expect(result.fix).not.toContain("install");
	});

	test("a protocol mismatch keeps the install fix", async () => {
		daemon = startFakeCredentialDaemon(world, []);
		const pidPath = join(world.paths.daemonDir, "daemon.pid");
		const handle = JSON.parse(await Bun.file(pidPath).text());
		handle.versions.protocol = 999;
		writeFileSync(pidPath, JSON.stringify(handle));
		const result = await credentialStoreCheck.run(context());
		expect(result.status).toBe("warn");
		expect(result.fix).toContain("install");
	});

	test("any other error keeps its message and offers no install hint", async () => {
		daemon = startFakeCredentialDaemon(world, []);
		writeFileSync(
			sessionFile(),
			JSON.stringify({
				sessionId: FAKE_SESSION_ID,
				token: "",
				cwd: realpathSync(world.home),
				agentIdentity: "doctor-test",
			}),
		);
		const result = await credentialStoreCheck.run(context());
		expect(result.status).toBe("warn");
		expect(result.detail).toContain("no usable session");
		expect(result.fix ?? "").not.toContain("install");
	});
});

const KEYCHAIN_REASON =
	"key resolution refused: the keychain is locked or not running, so recorded key_id abc cannot be read (recorded source: keychain); dg will not mint a replacement key";

describe("doctor when the daemon exited because the keychain is unreachable", () => {
	function record(ctx: ReturnType<typeof context>) {
		mkdirSync(ctx.paths.daemonDir, { recursive: true });
		writeFileSync(join(ctx.paths.daemonDir, "start-failure"), `69\n${KEYCHAIN_REASON}\n`);
	}

	test("names the keychain and tells the user to start a secret service", async () => {
		const ctx = context();
		record(ctx);

		const result = await daemonCheck.run(ctx);

		expect(result.status).toBe("fail");
		expect(result.detail).toContain("the keychain is locked or not running");
		expect(result.detail).toContain("dg will not mint a replacement key");
		expect(result.detail).not.toBe("dg daemon is not running");
		expect(result.fix).toBe(keychainFix());
	});

	test.each([
		["linux", "org.freedesktop.secrets"],
		["darwin", "login keychain"],
		["win32", "Windows user"],
	] as const)("names the keychain of %s in the fix", (platform, expected) => {
		expect(keychainFix(platform)).toContain(expected);
	});

	test("the credential check names the keychain when an old pid file is left behind", async () => {
		const stale = startFakeCredentialDaemon(world, []);
		stale.stop();
		const ctx = context();
		record(ctx);

		const result = await credentialStoreCheck.run(ctx);

		expect(result.detail).toContain("the keychain is locked or not running");
		expect(result.fix).toBe(keychainFix());
	});

	test("dg doctor pw keeps that failure and its fix", async () => {
		const ctx = context();
		record(ctx);
		const daemon = pwChecks.find((check) => check.id === "daemon");

		const result = await daemon!.run(ctx);

		expect(result.status).toBe("fail");
		expect(result.detail).toContain("keychain is locked or not running");
		expect(result.fix).toBe(keychainFix());
		expect(result.detail.startsWith("--ext only:")).toBe(false);
	});

	test("dg doctor pw keeps an age-identity keychain failure and its fix", async () => {
		const ctx = context();
		mkdirSync(ctx.paths.daemonDir, { recursive: true });
		writeFileSync(
			join(ctx.paths.daemonDir, "start-failure"),
			"69\ncannot open the dg.db data key: the OS keychain holds the age identity but cannot be reached now; unlock it and retry (dg will not make a new key)\n",
		);
		const daemon = pwChecks.find((check) => check.id === "daemon");

		const result = await daemon!.run(ctx);

		expect(result.status).toBe("fail");
		expect(result.detail).toContain("cannot be reached");
		expect(result.fix).toBe(keychainFix());
	});

	test("a key mismatch from a readable keychain is not reported as locked", async () => {
		const ctx = context();
		mkdirSync(ctx.paths.daemonDir, { recursive: true });
		writeFileSync(
			join(ctx.paths.daemonDir, "start-failure"),
			"1\nkey resolution refused: no resolvable candidate matches recorded key_id abc (recorded source: keychain)\n",
		);

		const result = await daemonCheck.run(ctx);

		expect(result.status).toBe("fail");
		expect(result.detail).not.toContain("locked or not running");
		expect(result.fix).toBe("dg agent start");
	});

	test("a daemon that is simply down still says to start it", async () => {
		const result = await daemonCheck.run(context());

		expect(result).toEqual({
			status: "fail",
			detail: "dg daemon is not running",
			fix: "dg agent start",
		});
	});
});
