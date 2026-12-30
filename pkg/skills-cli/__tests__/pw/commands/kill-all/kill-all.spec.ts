import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { killRegistered } from "../../../../src/pw/commands/kill-all/run";
import spec from "../../../../src/pw/commands/kill-all/spec";
import {
	DAEMON_PATTERN,
	GUARD_VERSION,
	list,
	read,
	recordPath,
	type SessionRecord,
	socketPathFor,
	write,
} from "../../../../src/pw/core/registry";
import { configFile } from "../../../../src/utils/phi-config";
import {
	argsFor,
	startFakeDaemon,
	useTempEnv,
	useTempScratch,
} from "../../../../src/pw/test-support";

useTempScratch();

describe("kill-all spec", () => {
	test("takes no arguments", () => {
		expect(argsFor(spec).positionals).toEqual([]);
	});
});

describe("DAEMON_PATTERN", () => {
	const matches = (cmdline: string) => new RegExp(DAEMON_PATTERN).test(cmdline);

	test("matches the bundled, source and compiled daemon command lines", () => {
		expect(
			matches(
				'/home/me/.bun/bin/bun /opt/dg/dg.js dg pw daemon {"name":"x"}',
			),
		).toBe(true);
		expect(
			matches(
				'/home/me/.bun/bin/bun /repo/pkg/skills-cli/src/index.ts pw daemon {"name":"x"}',
			),
		).toBe(true);
		expect(matches('/home/me/.dg/bin/dg pw daemon {"name":"x"}')).toBe(
			true,
		);
		expect(matches('/home/me/.dg/bin/dg skills pw daemon {"name":"x"}')).toBe(true);
		expect(
			matches('/home/me/.local/share/dg/bin/9.5.0/dg-core skills pw daemon {"name":"x"}'),
		).toBe(true);
		expect(matches('/home/me/.bun/bin/bun /opt/dg/dg.js skills pw daemon {"name":"x"}')).toBe(true);
		expect(
			matches(
				'/home/me/.bun/bin/bun /repo/pkg/launcher/src/dg.ts dg pw daemon {"name":"x"}',
			),
		).toBe(true);
		expect(
			matches(
				'bun run /repo/pkg/launcher/src/dg.ts dg pw daemon {"name":"x"}',
			),
		).toBe(true);
		expect(
			matches(
				'/usr/local/lib/pnpm/bun/bin/bun.exe /tmp/pw-fake-daemon-x/skills-cli/src/index.ts pw daemon {"name":"x"}',
			),
		).toBe(true);
		expect(
			matches(
				'/usr/local/lib/pnpm/bun/bin/bun.exe /repo/pkg/launcher/src/dg.ts dg pw daemon {"name":"x"}',
			),
		).toBe(true);
	});

	test("does not match a shell or tool whose command text merely mentions the daemon", () => {
		expect(matches("/bin/zsh -c pgrep -f dg pw daemon")).toBe(false);
		expect(matches("grep pw daemon notes.md")).toBe(false);
		expect(matches("/usr/bin/vim /home/me/dg.js")).toBe(false);
		expect(matches("/home/me/.dg/bin/dg pw list")).toBe(false);
		expect(matches("/usr/bin/rg dg.js dg pw daemon  src")).toBe(false);
		expect(
			matches("/usr/bin/rg launcher/src/dg.ts dg pw daemon  src"),
		).toBe(false);
		expect(
			matches("/usr/bin/rg skills-cli/src/index.ts pw daemon  src"),
		).toBe(false);
		expect(matches("rg bun /opt/dg/dg.js dg pw daemon  src")).toBe(
			false,
		);
		expect(
			matches(
				"/usr/bin/notbun /repo/pkg/skills-cli/src/index.ts pw daemon {}",
			),
		).toBe(false);
	});

	test("still matches the old release's __daemon command line", () => {
		expect(matches('/home/me/.bun/bin/bun /opt/dg/dg.js dg pw __daemon {"name":"x"}')).toBe(true);
		expect(matches('/home/me/.dg/bin/dg pw __daemon {"name":"x"}')).toBe(true);
	});

	test("matches a bare bun on PATH and bun run", () => {
		expect(
			matches('bun /opt/dg/dg.js dg pw daemon {"name":"x"}'),
		).toBe(true);
		expect(
			matches(
				'/usr/local/bin/bun run /repo/pkg/skills-cli/src/index.ts pw daemon {"name":"x"}',
			),
		).toBe(true);
	});
});

describe("killRegistered", () => {
	test("kills every registered pid and clears records and sockets", async () => {
		const a = await startFakeDaemon("alpha");
		const b = await startFakeDaemon("beta");
		writeFileSync(socketPathFor("orphan"), "");
		try {
			await killRegistered(list());
			await Promise.all([a.child.exited, b.child.exited]);
			expect(a.child.signalCode).toBe("SIGKILL");
			expect(b.child.signalCode).toBe("SIGKILL");
			expect(existsSync(recordPath("alpha"))).toBe(false);
			expect(existsSync(socketPathFor("beta"))).toBe(false);
			expect(existsSync(socketPathFor("orphan"))).toBe(false);
		} finally {
			a.dispose();
			b.dispose();
		}
	});
});

describe("killRegistered and the downloads of a listed site", () => {
	test("asks each live session to check its downloads against the list before it kills the daemon", async () => {
		const seen: string[] = [];
		const held: { child?: { exitCode: number | null } } = {};
		const daemon = await startFakeDaemon("alpha", {}, (request) => {
			seen.push(`${request.method} alive=${held.child?.exitCode === null}`);
			return { text: "", exitCode: 0 };
		});
		held.child = daemon.child;
		try {
			await killRegistered(list());
			await daemon.child.exited;
			expect(seen).toEqual(["check alive=true"]);
			expect(daemon.child.signalCode).toBe("SIGKILL");
		} finally {
			daemon.dispose();
		}
	});
});

describe("what killRegistered tells about files of a listed site", () => {
	const env = useTempEnv("DG_HOME");
	const listed = () => {
		const folder = path.join(env.dir, "config");
		mkdirSync(folder, { recursive: true });
		writeFileSync(path.join(folder, "config.toml"), '[pw]\nphi_sites = ["https://ehr.test"]\n');
	};
	const warningsOf = async (respond?: Parameters<typeof startFakeDaemon>[2], overrides: Partial<SessionRecord> = {}) => {
		const daemon = await startFakeDaemon("alpha", overrides, respond);
		const warnings: string[] = [];
		try {
			await killRegistered(list(), undefined, (text) => void warnings.push(text));
			await daemon.child.exited;
			return warnings;
		} finally {
			daemon.dispose();
		}
	};
	const broken = () => {
		throw new Error("stuck");
	};

	test("names the files that a session could not delete", async () => {
		expect(await warningsOf(() => ({ text: "could not delete /out/a.bin", exitCode: 0 }))).toEqual(["could not delete /out/a.bin"]);
	});

	test("says nothing when the check left no file", async () => {
		listed();
		expect(await warningsOf(undefined, { guard: GUARD_VERSION, config: configFile() })).toEqual([]);
	});

	test("does not trust an empty answer of a daemon that is too old for the check", async () => {
		listed();
		expect(await warningsOf()).toHaveLength(1);
	});

	test("says that a session gave no answer while the list is not empty, and where its files are", async () => {
		listed();
		const warnings = await warningsOf(broken);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("cannot tell if session 'alpha' checked");
		expect(warnings[0]).toContain("/tmp/out");
	});

	test("says nothing about no answer while no list can cover the files", async () => {
		expect(await warningsOf(broken)).toEqual([]);
	});

	test("says that a session with another config.toml gave no answer", async () => {
		expect(await warningsOf(broken, { config: "/other/config.toml" })).toHaveLength(1);
	});
});

describe("killRegistered and Windows browsers", () => {
	test("closes the Windows browser of a cdp session before it kills the daemon", async () => {
		const daemon = await startFakeDaemon("win", {
			mode: "cdp",
			winPid: 77,
			profileDir: "C:\\p\\win",
		});
		const order: string[] = [];
		try {
			await killRegistered(list(), async (profileDir) => {
				order.push(
					`close ${profileDir} alive=${daemon.child.exitCode === null}`,
				);
			});
			await daemon.child.exited;
			expect(order).toEqual(["close C:\\p\\win alive=true"]);
			expect(daemon.child.signalCode).toBe("SIGKILL");
		} finally {
			daemon.dispose();
		}
	});

	test("leaves the browser of an attached session alone", async () => {
		const daemon = await startFakeDaemon("remote", {
			mode: "cdp",
			cdpUrl: "http://127.0.0.1:9222",
		});
		const closed: string[] = [];
		try {
			await killRegistered(
				list(),
				async (profileDir) => void closed.push(profileDir),
			);
			expect(closed).toEqual([]);
		} finally {
			daemon.dispose();
		}
	});

	test("still kills the daemon when closing the Windows browser fails", async () => {
		const daemon = await startFakeDaemon("win", {
			mode: "cdp",
			winPid: 77,
			profileDir: "C:\\p\\win",
		});
		try {
			const failed = await killRegistered(list(), async () => {
				throw new Error("powershell failed");
			});
			await daemon.child.exited;
			expect(daemon.child.signalCode).toBe("SIGKILL");
			expect(failed).toEqual(["C:\\p\\win"]);
			expect(read("win")).not.toBeNull();
		} finally {
			daemon.dispose();
		}
	});

	test("keeps the record when Windows browser processes survive the close", async () => {
		const daemon = await startFakeDaemon("win", {
			mode: "cdp",
			winPid: 77,
			profileDir: "C:\\p\\win",
		});
		try {
			const failed = await killRegistered(list(), async () => ({
				forced: 1,
				remaining: 2,
			}));
			await daemon.child.exited;
			expect(failed).toEqual(["C:\\p\\win"]);
			expect(read("win")).not.toBeNull();
		} finally {
			daemon.dispose();
		}
	});

	test("does not signal a pid that no longer runs the recorded daemon", async () => {
		const bystander = Bun.spawn(["sleep", "30"]);
		const daemon = await startFakeDaemon("ghost");
		try {
			write({ ...daemon.record, pid: bystander.pid });
			await killRegistered([read("ghost") as SessionRecord]);
			await Bun.sleep(50);
			expect(bystander.exitCode).toBeNull();
			expect(existsSync(recordPath("ghost"))).toBe(false);
		} finally {
			bystander.kill();
			daemon.dispose();
		}
	});
});
