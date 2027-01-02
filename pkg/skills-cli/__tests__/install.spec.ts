import { describe, expect, test } from "bun:test";
import { currentBinaryLine } from "../src/install/cli";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { compatLauncherText } from "../src/install/compat-launchers";
import { compiledAssetName, platformKey } from "../src/utils/lib";
import { writeOldShims } from "./dg-launcher-fixtures";
import { fakeProgramScript, fetchedUrls, installEnv, runCli, writeReleaseServer } from "./release-fixtures";

test("a bootstrap install says verified for dg and already current for any other name", () => {
	expect(currentBinaryLine("dg", "1.12.0", true)).toBe("dg verified (v1.12.0).");
	expect(currentBinaryLine("dg-daemon", "1.12.0", true)).toBe("dg-daemon already current (v1.12.0).");
	expect(currentBinaryLine("dg", "1.12.0", false)).toBe("dg already current (v1.12.0).");
});

interface LocalInstallWorld {
	directory: string;
	repo: string;
	home: string;
	output: string;
	destination: string;
}

function localInstallWorld(): LocalInstallWorld {
	const directory = mkdtempSync(join(tmpdir(), "dg-local-install-"));
	const repo = join(directory, "repo");
	const home = join(directory, "home");
	const output = join(repo, "pkg/extension/.output/chrome-mv3");
	for (const path of [output, join(repo, "node_modules/.bin"), join(home, ".config/dg")]) {
		mkdirSync(path, { recursive: true });
	}
	writeFileSync(join(repo, "pkg/extension/package.json"), "{}");
	writeFileSync(join(repo, "node_modules/.bin/wxt"), "");
	writeFileSync(join(output, "manifest.json"), JSON.stringify({ version: "1.11.0" }));
	writeFileSync(join(output, "background.js"), "stale build");
	return { directory, repo, home, output, destination: join(home, ".dg/data/dg-ai-extension-chrome") };
}

async function runLocalInstall(world: LocalInstallWorld, freshBuild: string | null) {
	const { home, repo, output } = world;
	const build = freshBuild === null
		? 'throw new Error("simulated build failure");'
		: `writeFileSync(${JSON.stringify(join(output, "background.js"))}, ${JSON.stringify(freshBuild)});`;
	const script = `
import { mock } from "bun:test";
import * as node from "@dg/common/node";
import { writeFileSync } from "node:fs";
import { Command } from "commander";
mock.module("@dg/common/node", () => ({ ...node, isWSL: () => false, run: (command, args) => {
  if (command !== "bun" || args.join(" ") !== "run build") throw new Error("unexpected command");
  ${build}
  return "";
} }));
const { registerInstall } = await import(${JSON.stringify(new URL("../src/commands/install.ts", import.meta.url).pathname)});
const program = new Command();
registerInstall(program);
await program.parseAsync(["install", "--local", "--repo", ${JSON.stringify(repo)}], { from: "user" });
`;
	const child = Bun.spawn([process.execPath, "-e", script], {
		cwd: new URL("..", import.meta.url).pathname,
		env: { ...process.env, HOME: home, USERPROFILE: home, DG_WINDOWS_HOME: home, DG_HOME: join(home, ".dg") },
		stdout: "pipe", stderr: "pipe",
	});
	const [stdout, rawStderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
	]);
	const stderr = rawStderr.replace(`note: DG_HOME=${join(home, ".dg")}; installing there\n`, "");
	return { stdout, stderr, exitCode };
}

test("install --local rebuilds stale output and replaces an installed extension of the same version", async () => {
	const world = localInstallWorld();
	try {
		mkdirSync(world.destination, { recursive: true });
		writeFileSync(join(world.destination, "background.js"), "installed release");
		writeFileSync(join(world.home, ".config/dg/browser-batch-installed"), JSON.stringify({ chrome: "1.11.0" }));
		const { stdout, stderr, exitCode } = await runLocalInstall(world, "fresh local build");
		expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
		expect(stdout).toContain("staged at");
		expect(readFileSync(join(world.destination, "background.js"), "utf8")).toBe("fresh local build");
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install --local leaves an existing cli-only marker in place when the local build fails", async () => {
	const world = localInstallWorld();
	try {
		const marker = join(world.home, ".dg/config/cli-only");
		mkdirSync(dirname(marker), { recursive: true });
		writeFileSync(marker, "");
		const { stdout, exitCode } = await runLocalInstall(world, null);
		expect(exitCode).not.toBe(0);
		expect(stdout).not.toContain("staged at");
		expect(existsSync(marker)).toBe(true);
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install updates the staged extension folder in place and writes the new marker", async () => {
	const world = localInstallWorld();
	try {
		mkdirSync(world.destination, { recursive: true });
		writeFileSync(join(world.destination, "background.js"), "installed release");
		writeFileSync(join(world.destination, "stale.js"), "removed from the new build");
		const inode = statSync(world.destination).ino;
		const { exitCode, stderr } = await runLocalInstall(world, "fresh local build");
		expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
		expect(statSync(world.destination).ino).toBe(inode);
		expect(existsSync(join(world.destination, "stale.js"))).toBe(false);
		expect(existsSync(join(world.home, ".config/dg/extension-installed"))).toBe(true);
		expect(readdirSync(join(world.home, ".dg", "data")).sort()).toEqual(["dg-ai-extension-chrome"]);
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install ends with the load steps and the staged folder on the first run and on later runs", async () => {
	const world = localInstallWorld();
	try {
		for (const build of ["first build", "second build"]) {
			const { stdout, exitCode } = await runLocalInstall(world, build);
			expect(exitCode).toBe(0);
			const closing = stdout.trimEnd().split("\n").slice(-5);
			expect(closing[0]).toContain("Load dg-ai-extension in your browser");
			expect(closing[1]).toContain("brave://extensions");
			expect(closing[3]).toContain("Load unpacked");
			expect(closing[4]).toBe(`4. Select ${world.destination}`);
		}
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install moves the staged extension to the data root once and says to load it from there", async () => {
	const world = localInstallWorld();
	try {
		const old = join(world.home, ".dg", "dg-ai-extension-chrome");
		mkdirSync(old, { recursive: true });
		writeFileSync(join(old, "background.js"), "installed release");

		const first = await runLocalInstall(world, "fresh local build");

		expect({ exitCode: first.exitCode, stderr: first.stderr }).toEqual({ exitCode: 0, stderr: "" });
		expect(existsSync(old)).toBe(false);
		expect(readFileSync(join(world.destination, "background.js"), "utf8")).toBe("fresh local build");
		const moved = first.stdout.split("\n").filter((line) => line.includes("folder moved"));
		expect(moved).toHaveLength(1);
		expect(moved[0]).toContain(world.destination);
		expect(moved[0]).toContain("Load unpacked");

		const inode = statSync(world.destination).ino;
		const second = await runLocalInstall(world, "next local build");

		expect(second.exitCode).toBe(0);
		expect(statSync(world.destination).ino).toBe(inode);
		expect(readFileSync(join(world.destination, "background.js"), "utf8")).toBe("next local build");
		expect(second.stdout).not.toContain("folder moved");
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install removes an old extension folder left next to the new one and prints the reload line once", async () => {
	const world = localInstallWorld();
	try {
		const old = join(world.home, ".dg", "dg-ai-extension-chrome");
		mkdirSync(old, { recursive: true });
		writeFileSync(join(old, "background.js"), "old release");
		mkdirSync(world.destination, { recursive: true });
		writeFileSync(join(world.destination, "background.js"), "new release");
		writeFileSync(join(world.home, ".config/dg/extension-installed"), JSON.stringify({ chrome: "1.10.0" }));

		const result = await runLocalInstall(world, "fresh local build");

		expect(result.exitCode).toBe(0);
		expect(existsSync(old)).toBe(false);
		expect(result.stdout.split("\n").filter((line) => line.includes("folder moved"))).toHaveLength(1);
		const again = await runLocalInstall(world, "next local build");
		expect(again.stdout).not.toContain("folder moved");
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install removes legacy batch extension folders by manifest name and says how to clear the browser entry", async () => {
	const world = localInstallWorld();
	try {
		const dgDir = join(world.home, ".dg");
		const batch = JSON.stringify({ name: "dg-ai-browser-batch", version: "1.0.0" });
		for (const name of ["browser-batch-extension", "dg-ai-browser-batch-chrome"]) {
			mkdirSync(join(dgDir, name), { recursive: true });
			writeFileSync(join(dgDir, name, "manifest.json"), batch);
		}
		mkdirSync(join(dgDir, "dg-ai-browser-batch-firefox"), { recursive: true });
		writeFileSync(join(dgDir, "dg-ai-browser-batch-firefox/manifest.json"), JSON.stringify({ name: "mine" }));
		const { stdout, stderr, exitCode } = await runLocalInstall(world, "fresh local build");
		expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
		expect(existsSync(join(dgDir, "browser-batch-extension"))).toBe(false);
		expect(existsSync(join(dgDir, "dg-ai-browser-batch-chrome"))).toBe(false);
		expect(existsSync(join(dgDir, "dg-ai-browser-batch-firefox"))).toBe(true);
		const lines = stdout.split("\n").filter((line) => line.includes("dg-ai-browser-batch"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("chrome://extensions");
		expect(lines[0]).toContain("dg-ai-browser-batch");
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

test("install prints no legacy line when nothing legacy was removed", async () => {
	const world = localInstallWorld();
	try {
		const { stdout, exitCode } = await runLocalInstall(world, "fresh local build");
		expect(exitCode).toBe(0);
		expect(stdout).not.toContain("dg-ai-browser-batch");
	} finally {
		rmSync(world.directory, { recursive: true, force: true });
	}
});

async function runInstallWithHome(env: Record<string, string | undefined>, home: string) {
	const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
	const child = Bun.spawn(["bun", entry, "install", "--agent-only", "--cli-only"], {
		env: { ...process.env, HOME: home, USERPROFILE: home, DG_HOME: undefined, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
	return { stderr, exitCode };
}

test("install prints the DG_HOME note to stderr once when DG_HOME is set", async () => {
	const directory = mkdtempSync(join(tmpdir(), "dg-home-note-"));
	try {
		const custom = join(directory, "x");
		const { stderr } = await runInstallWithHome({ DG_HOME: custom }, directory);
		const notes = stderr.split("\n").filter((line) => line.startsWith("note: DG_HOME="));
		expect(notes).toEqual([`note: DG_HOME=${custom}; installing there`]);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("install prints no DG_HOME note when DG_HOME is unset, and notes even the old ~/.dg path", async () => {
	const directory = mkdtempSync(join(tmpdir(), "dg-home-note-"));
	try {
		const unset = await runInstallWithHome({}, directory);
		const explicit = await runInstallWithHome({ DG_HOME: join(directory, ".dg") }, directory);
		expect(unset.stderr).not.toContain("note: DG_HOME=");
		expect(explicit.stderr).toContain(`note: DG_HOME=${join(directory, ".dg")}; installing there`);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const VERSION = "1.27.0";

const seedOld63Install = (home: string): void => {
	const bin = join(home, "bin");
	const data = join(home, "data");
	mkdirSync(bin, { recursive: true });
	writeOldShims(bin, bin, ["dg", "dg-skills", "dg-agent", "dg-daemon"]);
	for (const name of ["dg-skills", "dg-agent", "dg-daemon"]) writeFileSync(join(bin, `.${name}.version`), "6.3.1\n");
	mkdirSync(join(data, "lib", "6.3.1"), { recursive: true });
	writeFileSync(join(data, "lib", "6.3.1", "dg.js"), "bundle");
	symlinkSync("6.3.1", join(data, "lib", "current"));
	mkdirSync(join(data, "runtime", "bun-v1.2.0"), { recursive: true });
	writeFileSync(join(data, "runtime", "bun-v1.2.0", "bun"), "#!/bin/sh\n", { mode: 0o755 });
	symlinkSync("bun-v1.2.0", join(data, "runtime", "current"));
};

describe.skipIf(process.platform === "win32")("dg install against a fake release server", () => {
	test("a full install over a 6.3 install links bin/current and dg, removes the old shims and keeps lib and runtime", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-program-"));
		const home = join(directory, "home");
		const bin = join(home, "bin");
		const data = join(home, "data");
		seedOld63Install(home);
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install"], installEnv(home));

			expect(result.code, result.stderr).toBe(0);
			expect(basename(readlinkSync(join(data, "bin", "current")))).toBe(VERSION);
			expect(readlinkSync(join(bin, "dg"))).toBe(join(data, "bin", "current", "dg"));
			expect(readdirSync(bin)).toEqual(["dg"]);
			expect(readFileSync(join(data, "bin", VERSION, "dg"), "utf8")).toBe(fakeProgramScript(VERSION));
			expect(readlinkSync(join(data, "lib", "current"))).toBe("6.3.1");
			expect(existsSync(join(data, "lib", "6.3.1", "dg.js"))).toBe(true);
			expect(readlinkSync(join(data, "runtime", "current"))).toBe("bun-v1.2.0");
			const fetched = fetchedUrls(log);
			expect(fetched.filter((url) => /runtime\.json|bun-.*\.zip|dg-lib-.*\.tar\.gz/.test(url))).toEqual([]);
			expect(fetched.some((url) => url.endsWith(`/${compiledAssetName(platformKey())}`))).toBe(true);
			const version = await runCli([join(bin, "dg"), "--version"], installEnv(home));
			expect(version.stdout.trim()).toBe(VERSION);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("a foreign dg-skills file stays with a warning and the dg link is still written", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-foreign-"));
		const home = join(directory, "home");
		const bin = join(home, "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "dg-skills"), "#!/bin/sh\necho mine\n", { mode: 0o755 });
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install", "--cli-only"], installEnv(home));

			expect(result.code, result.stderr).toBe(0);
			expect(readFileSync(join(bin, "dg-skills"), "utf8")).toBe("#!/bin/sh\necho mine\n");
			expect(result.stderr).toContain(`dg: kept ${join(bin, "dg-skills")}; it is not a dg launcher. dg no longer uses that name`);
			expect(lstatSync(join(bin, "dg")).isSymbolicLink()).toBe(true);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("a program that fails verification leaves bin/current and the dg link unchanged", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-atomic-"));
		const home = join(directory, "home");
		mkdirSync(join(home, "data", "bin", "1.0.0"), { recursive: true });
		writeFileSync(join(home, "data", "bin", "1.0.0", "dg"), fakeProgramScript("1.0.0"), { mode: 0o755 });
		symlinkSync("1.0.0", join(home, "data", "bin", "current"));
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION, {
				sums: (sums) => sums.replace(/^[0-9a-f]{64}(\s+dg-)/gm, `${"0".repeat(64)}$1`),
			});

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install"], installEnv(home));

			expect(result.stderr).toContain("skipped");
			expect(basename(readlinkSync(join(home, "data", "bin", "current")))).toBe("1.0.0");
			expect(existsSync(join(home, "data", "bin", VERSION))).toBe(false);
			expect(existsSync(join(home, "bin", "dg"))).toBe(false);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("a failed bin/current switch writes no dg link and leaves the old current in place", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-rollback-link-"));
		const home = join(directory, "home");
		mkdirSync(join(home, "data", "bin", "current", "blocker"), { recursive: true });
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install"], installEnv(home));

			expect(result.stderr).toContain("skipped");
			expect(existsSync(join(home, "data", "bin", "current", "blocker"))).toBe(true);
			expect(existsSync(join(home, "bin", "dg"))).toBe(false);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("install --version <previous release> relinks bin/current with no asset download while its directory exists", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-rollback-"));
		const home = join(directory, "home");
		mkdirSync(home, { recursive: true });
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION, { also: ["1.28.0"] });
			const env = installEnv(home);
			const argv = (...args: string[]) => ["bun", "--preload", preload, ENTRY, "install", "--agent-only", ...args];

			expect((await runCli(argv("--version", VERSION), env)).code).toBe(0);
			expect((await runCli(argv(), env)).code).toBe(0);
			expect(basename(readlinkSync(join(home, "data", "bin", "current")))).toBe("1.28.0");
			const before = fetchedUrls(log).length;

			const rollback = await runCli(argv("--version", VERSION), env);

			expect(rollback.code).toBe(0);
			expect(basename(readlinkSync(join(home, "data", "bin", "current")))).toBe(VERSION);
			expect(existsSync(join(home, "data", "bin", "1.28.0", "dg"))).toBe(true);
			const fetched = fetchedUrls(log).slice(before);
			expect(fetched.filter((url) => !url.includes("/releases?"))).toEqual([]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

function perOsEnv(home: string): Record<string, string> {
	const env = installEnv(home);
	for (const key of ["DG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) delete env[key];
	env.PATH = dirname(process.execPath) + ":/usr/bin:/bin";
	return env;
}

function treeOf(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			out.push(path);
			if (entry.isDirectory()) walk(path);
		}
	};
	walk(root);
	return out;
}

describe.skipIf(process.platform !== "linux")("dg install uses the per-OS layout", () => {
	test("a fresh install on Linux links ~/.local/bin/dg to ~/.local/share/dg/bin/current/dg", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-xdg-"));
		const home = join(directory, "home");
		mkdirSync(home, { recursive: true });
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install", "--cli-only"], perOsEnv(home));

			expect(result.code, result.stderr).toBe(0);
			const data = join(home, ".local", "share", "dg");
			expect(readlinkSync(join(home, ".local", "bin", "dg"))).toBe(join(data, "bin", "current", "dg"));
			expect(readdirSync(join(home, ".local", "bin"))).toEqual(["dg"]);
			expect(basename(readlinkSync(join(data, "bin", "current")))).toBe(VERSION);
			expect(Bun.TOML.parse(readFileSync(join(home, ".config", "dg", "config.toml"), "utf8"))).toMatchObject({ install: { cli_only: true } });
			expect(existsSync(join(home, ".dg"))).toBe(false);
			expect(result.stdout).toContain(`export PATH="${join(home, ".local", "bin")}:$PATH"`);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("an install over a populated ~/.dg moves it and removes the ~/.dg/bin notice launchers", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-migrate-"));
		const home = join(directory, "home");
		const legacy = join(home, ".dg");
		mkdirSync(join(legacy, "bin"), { recursive: true });
		mkdirSync(join(legacy, "daemon"), { recursive: true });
		const target = join(home, ".local", "bin", "dg-skills");
		writeFileSync(join(legacy, "bin", "dg-skills"), compatLauncherText("dg-skills", target, "1.29.0", "linux"), { mode: 0o755 });
		writeFileSync(join(legacy, "daemon", "daemon.db"), "db");
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);
			const env = perOsEnv(home);

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install", "--cli-only"], env);

			expect(result.code, result.stderr).toBe(0);
			expect(existsSync(join(legacy, "bin", "dg-skills"))).toBe(false);
			expect(existsSync(join(home, ".local", "bin", "dg-skills"))).toBe(false);
			expect(lstatSync(join(home, ".local", "bin", "dg")).isSymbolicLink()).toBe(true);
			expect(readFileSync(join(home, ".local", "state", "dg", "daemon", "daemon.db"), "utf8")).toBe("db");
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("an install with DG_HOME writes nothing outside DG_HOME", async () => {
		const directory = mkdtempSync(join(tmpdir(), "dg-install-fence-"));
		const home = join(directory, "home");
		const root = join(directory, "dg-home");
		mkdirSync(home, { recursive: true });
		try {
			const log = join(directory, "fetch.log");
			writeFileSync(log, "");
			const { preload } = writeReleaseServer(directory, log, VERSION);
			const env = { ...perOsEnv(home), DG_HOME: root };

			const result = await runCli(["bun", "--preload", preload, ENTRY, "install", "--cli-only"], env);

			expect(result.code, result.stderr).toBe(0);
			expect(readlinkSync(join(root, "bin", "dg"))).toBe(join(root, "data", "bin", "current", "dg"));
			expect(treeOf(home).filter((path) => !path.startsWith(join(home, ".bun")))).toEqual([]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
