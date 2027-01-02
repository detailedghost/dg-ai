import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { format } from "node:util";
import { COMPLETION_SHELLS, type CompletionShell, completionScript as bunCompletionScript } from "@dg/common/completion";
import { DgCliError, describeError, EXIT_GENERAL_FAILURE } from "@dg/common/errors";
import {
	type AutostartDeps,
	type AutostartSpec,
	defaultAutostartDeps,
	type DgPaths,
	launchdPlistText,
	managedRestartCommands,
	managedStopCommands,
	resolveDgPaths,
	systemdUnitText,
	windowsTaskXml,
	windowsTaskXmlBytes,
} from "@dg/common/node";
import { emitRedacted } from "@dg/common/redact";
import { Command } from "commander";
import { cmdAutostartInstall, cmdAutostartRemove, cmdAutostartStatus } from "../pkg/dg-daemon/src/commands/autostart";
import { registerOriginCommands } from "../pkg/dg-daemon/src/commands/origin";
import { registerSessionCommands } from "../pkg/dg-daemon/src/commands/sessions";
import { cmdStart, startDaemon } from "../pkg/dg-daemon/src/commands/start";
import { cmdRestart, cmdStop, type StopSeams } from "../pkg/dg-daemon/src/commands/stop";
import { cmdStatus } from "../pkg/dg-daemon/src/server/bootstrap";
import { DAEMON_FIXTURE_DIR } from "./daemon-fixtures";

const ROOT = join(import.meta.dir, "..");
const COMMANDS_DIR = join(DAEMON_FIXTURE_DIR, "commands");
const AUTOSTART_DIR = join(DAEMON_FIXTURE_DIR, "autostart");
const DATA_DIR = join(ROOT, "pkg", "common", "data");
const ENTRY = join(ROOT, "pkg", "dg-daemon", "src", "index.ts");
const PREFIXES = ["lifecycle-", "autostart-", "completion-", "job-"] as const;
const INSTANCE = "instance-1";
const BUILD_VERSION = "9.9.9-fixture";

/** The rows every runtime must replay; the C# copy is CommandFixtures.RequiredNames. */
export const REQUIRED_COMMAND_CASES = [
	"status-no-daemon",
	"status-silent-daemon",
	"status-nested-empty-array-and-non-ascii",
	"start-live-daemon",
	"start-live-daemon-json",
	"start-live-daemon-other-version",
	"start-wsl-nat",
	"stop-pid-not-signalable",
	"stop-dead-pid",
	"stop-silent-without-force",
	"stop-force-win32",
	"restart-started-line",
	"autostart-wsl-task-xml",
	"autostart-unmanaged-hand-over-hint",
	"autostart-unmanaged-stop-first-hint",
	"autostart-program-missing",
	"autostart-unit-current",
	"origin-show-none",
	"origin-clear",
	"sessions-clear-0",
	"sessions-clear-1",
	"sessions-clear-2",
	"completion-bash",
	"completion-zsh",
	"completion-fish",
	"job-add-continuous",
	"job-add-every-feed-timeout",
	"job-add-schedule-with-every",
	"job-add-continuous-with-every",
	"job-add-no-mode",
	"job-add-no-command",
	"job-add-bad-name",
	"job-add-duplicate-name",
	"job-add-prefix-taken-by-grant",
	"job-add-executable-not-found",
	"job-add-executable-not-executable",
	"job-add-executable-mode-641",
	"job-add-executable-not-on-path",
	"job-remove-existing",
	"job-remove-unknown",
	"job-list-empty",
	"job-list-seeded",
	"job-list-json-seeded",
	"job-status-named-json",
	"job-status-unknown",
	"job-disable-enabled",
	"job-enable-setup-refused",
	"job-start-no-daemon",
	"job-update-every",
	"job-update-nothing-to-change",
	"job-update-credentials-null-member",
	"job-update-credential-env-array-value",
	"job-update-credential-env-number-value",
	"job-update-credentials-merge",
	"job-logs-default-tail-of-40",
	"job-logs-n-0",
	"job-logs-n-007",
	"job-logs-missing-log",
] as const;

export type CommandsFixtureOptions = {
	check: boolean;
	fixtureDir?: string;
	autostartDir?: string;
	dataDir?: string;
	completionScript?: (shell: CompletionShell, program: string) => string;
};

export type PidFileSeed = { pid: number; instanceId: string; version: string; protocol: number };

/** Home state a fixture row starts from; every path may hold the tokens of {@link FixtureHome.expand}. */
export type HomeSeed = {
	pidFile?: PidFileSeed;
	ownerToken?: string;
	pinnedOrigin?: string;
	program?: boolean;
	files?: Array<{ path: string; text?: string; base64?: string; mode?: string; link?: string }>;
	config?: Record<string, unknown>;
	logs?: Record<string, string>;
};

type RouteReply = { status: number; body: string };
type RunReply = { match: string; code: number; stdout: string; stderr: string };
type Seams = {
	alive?: number[];
	survivesSignals?: boolean;
	identify?: "ours" | "foreign" | "unknown";
	run?: RunReply[];
	launch?: { pid: number; instanceId: string; version: string };
};
type Expect = {
	stdout: string;
	stderr: string;
	exit: number;
	signals?: string[];
	taskkills?: string[];
	ran?: string[][];
	files?: Record<string, { text?: string; base64?: string; mode?: string; absent?: boolean }>;
};
type CaseSpec = {
	name: string;
	file: string;
	argv: string[];
	platform?: NodeJS.Platform;
	env?: Record<string, string>;
	home?: HomeSeed;
	daemon?: { instanceId?: string; routes?: Record<string, RouteReply> };
	seams?: Seams;
	job?: boolean;
	record?: { signals?: boolean; taskkills?: boolean; ran?: boolean; files?: Array<{ path: string; mode?: string; utf16?: boolean }> };
};
type Recorded = Omit<CaseSpec, "file" | "record"> & { expect: Expect };

/** A temp home laid out as the C# LifecycleRig lays it out, with the tokens the C# replay expands. */
export type FixtureHome = {
	root: string;
	env: Record<string, string>;
	paths: DgPaths;
	self: string;
	expand(text: string): string;
	tokenize(text: string): string;
	dispose(): void;
};

export function createFixtureHome(port: number): FixtureHome {
	const root = mkdtempSync(join(tmpdir(), "dg-commands-fixture-"));
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const env: Record<string, string> = {
		HOME: home,
		DG_HOME: join(root, "dg"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		XDG_RUNTIME_DIR: join(root, "run"),
		DG_BUILD_VERSION: BUILD_VERSION,
	};
	const paths = resolveDgPaths({ env, homeDir: home, platform: "linux" });
	const self = join(root, "install", "dg");
	const pairs: Array<[string, string]> = [
		["$PIDFILE", paths.pidPath],
		["$DAEMON_DIR", paths.daemonDir],
		["$DATA", paths.dataDir],
		["$DG_HOME", env.DG_HOME as string],
		["$SELF", self],
		["$HOME", home],
		["$PORT", String(port)],
	];
	return {
		root,
		env,
		paths,
		self,
		expand: (text) => pairs.reduce((out, [token, value]) => out.split(token).join(value), text),
		tokenize: (text) => pairs.reduce((out, [token, value]) => out.split(value).join(token), text),
		dispose: () => rmSync(root, { recursive: true, force: true }),
	};
}

/** Writes the home state of a row; slices 20 and 21 seed their job rows with it too. */
export function seedFixtureHome(home: FixtureHome, seed: HomeSeed, port: number, platform: NodeJS.Platform = "linux"): void {
	const { paths } = home;
	if (seed.pidFile) {
		mkdirSync(dirname(paths.pidPath), { recursive: true });
		const { pid, instanceId, version, protocol } = seed.pidFile;
		writeFileSync(paths.pidPath, JSON.stringify({ pid, port, instanceId, versions: { package: version, protocol } }));
	}
	if (seed.ownerToken !== undefined) {
		mkdirSync(paths.daemonDir, { recursive: true });
		writeFileSync(join(paths.daemonDir, "owner.token"), seed.ownerToken);
	}
	if (seed.pinnedOrigin !== undefined) {
		mkdirSync(dirname(paths.daemonConfigPath), { recursive: true });
		writeFileSync(paths.daemonConfigPath, JSON.stringify({ pinnedOrigin: seed.pinnedOrigin }));
	}
	if (seed.program) {
		const program = join(paths.dataDir, "bin", "current", platform === "win32" ? "dg.exe" : "dg");
		mkdirSync(dirname(program), { recursive: true });
		writeFileSync(program, "#!/bin/sh\n");
	}
	for (const file of seed.files ?? []) {
		const path = home.expand(file.path);
		mkdirSync(dirname(path), { recursive: true });
		if (file.link !== undefined) {
			symlinkSync(home.expand(file.link), path);
			continue;
		}
		writeFileSync(path, file.base64 !== undefined ? Buffer.from(file.base64, "base64") : home.expand(file.text ?? ""));
		if (file.mode !== undefined) chmodSync(path, Number.parseInt(file.mode, 8));
	}
	if (seed.config) {
		mkdirSync(dirname(paths.daemonConfigPath), { recursive: true });
		chmodSync(dirname(paths.daemonConfigPath), 0o700);
		writeFileSync(paths.daemonConfigPath, home.expand(JSON.stringify(seed.config)));
	}
	for (const [name, text] of Object.entries(seed.logs ?? {})) {
		mkdirSync(paths.logDir, { recursive: true });
		writeFileSync(join(paths.logDir, `service-${name}.log`), text);
	}
}

const HEALTHY: Pick<CaseSpec, "daemon"> = { daemon: {} };
const LIVE_PID: HomeSeed = { pidFile: { pid: 4242, instanceId: INSTANCE, version: "1.2.3", protocol: 1 } };
const NESTED_STATUS =
	'{"daemon":"dg-daemon","boundPort":4711,"sessions":[],"nested":{"empty":[],"deep":[[],{}]},"name":"caf\u00e9 \u2014 \u2028 \u00fc","n":1.50,"big":1e21,"neg":-0.0}';
const UNIT = "$HOME/.config/systemd/user/dg-daemon.service";
const PLIST = "$HOME/Library/LaunchAgents/com.detailedghost.dg-daemon.plist";

function daemonSpec(home: FixtureHome): AutostartSpec {
	return {
		name: "dg-daemon",
		argv: [join(home.paths.dataDir, "bin", "current", "dg"), "daemon", "serve"],
		dgHome: home.env.DG_HOME,
		logPath: join(home.paths.logDir, "dg-daemon-autostart.log"),
		restartPreventExitStatus: [3, 69, 78],
	};
}

const CASES: CaseSpec[] = [
	{ name: "status-no-daemon", file: "lifecycle-status.json", argv: ["status"], home: {} },
	{ name: "status-silent-daemon", file: "lifecycle-status.json", argv: ["status"], home: LIVE_PID, seams: { alive: [4242] } },
	{
		name: "status-nested-empty-array-and-non-ascii",
		file: "lifecycle-status.json",
		argv: ["status"],
		home: LIVE_PID,
		daemon: { routes: { "/status": { status: 200, body: NESTED_STATUS } } },
	},
	{ name: "start-live-daemon", file: "lifecycle-start.json", argv: ["start"], home: LIVE_PID, ...HEALTHY, record: { ran: true } },
	{ name: "start-live-daemon-json", file: "lifecycle-start.json", argv: ["start", "--json"], home: LIVE_PID, ...HEALTHY },
	{
		name: "start-live-daemon-other-version",
		file: "lifecycle-start.json",
		argv: ["start"],
		home: { pidFile: { pid: 4242, instanceId: INSTANCE, version: "0.0.1-old", protocol: 99 } },
		...HEALTHY,
	},
	{
		name: "start-wsl-nat",
		file: "lifecycle-start.json",
		argv: ["start"],
		env: { WSL_DISTRO_NAME: "Ubuntu", DG_WSL_NETWORKING_MODE: "nat" },
		home: {},
		record: { ran: true, files: [{ path: "$PIDFILE" }] },
	},
	{
		name: "stop-pid-not-signalable",
		file: "lifecycle-stop.json",
		argv: ["stop"],
		home: { pidFile: { pid: 1, instanceId: INSTANCE, version: "1.2.3", protocol: 1 } },
		...HEALTHY,
		seams: { alive: [1] },
		record: { signals: true },
	},
	{ name: "stop-dead-pid", file: "lifecycle-stop.json", argv: ["stop"], home: LIVE_PID, seams: { alive: [] }, record: { signals: true, files: [{ path: "$PIDFILE" }] } },
	{
		name: "stop-silent-without-force",
		file: "lifecycle-stop.json",
		argv: ["stop"],
		home: LIVE_PID,
		seams: { alive: [4242] },
		record: { signals: true, files: [{ path: "$PIDFILE" }] },
	},
	{
		name: "stop-force-win32",
		file: "lifecycle-stop.json",
		argv: ["stop", "--force"],
		platform: "win32",
		home: LIVE_PID,
		daemon: { routes: { "/jobs": { status: 200, body: `{"instanceId":"${INSTANCE}","jobs":[{"pid":5001}]}` } } },
		seams: { alive: [4242, 5001] },
		record: { signals: true, taskkills: true, files: [{ path: "$PIDFILE" }] },
	},
	{
		name: "restart-started-line",
		file: "lifecycle-stop.json",
		argv: ["restart"],
		home: LIVE_PID,
		...HEALTHY,
		seams: { alive: [4242], launch: { pid: 5555, instanceId: INSTANCE, version: "2.0.0" } },
		record: { signals: true },
	},
	{ name: "origin-show-none", file: "lifecycle-origin-sessions.json", argv: ["origin", "show"], home: {} },
	{
		name: "origin-clear",
		file: "lifecycle-origin-sessions.json",
		argv: ["origin", "clear"],
		home: { pinnedOrigin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" },
	},
	...[0, 1, 2].map(
		(count): CaseSpec => ({
			name: `sessions-clear-${count}`,
			file: "lifecycle-origin-sessions.json",
			argv: ["sessions", "clear"],
			home: LIVE_PID,
			daemon: { routes: { "/sessions/clear": { status: 200, body: JSON.stringify({ closed: ["a", "b"].slice(0, count) }) } } },
		}),
	),
	{
		name: "autostart-wsl-task-xml",
		file: "autostart-install.json",
		argv: ["autostart", "install"],
		env: { WSL_DISTRO_NAME: "Ubuntu", DG_WSL_NETWORKING_MODE: "mirrored" },
		home: { program: true },
		...HEALTHY,
		seams: {
			run: [
				{ match: "systemctl", code: 1, stdout: "", stderr: "System has not been booted with systemd as init system (PID 1)\nmore" },
				{ match: "wslpath", code: 0, stdout: "C:\\wsl\\dg-daemon-wsl.task.xml\n", stderr: "" },
			],
			launch: { pid: 5555, instanceId: INSTANCE, version: "2.0.0" },
		},
		record: { ran: true, files: [{ path: "$DAEMON_DIR/dg-daemon-wsl.task.xml", mode: "600", utf16: true }, { path: UNIT }] },
	},
	{
		name: "autostart-unmanaged-hand-over-hint",
		file: "autostart-install.json",
		argv: ["autostart", "install"],
		home: { ...LIVE_PID, program: true },
		...HEALTHY,
		seams: {},
		record: { ran: true, files: [{ path: UNIT, mode: "600" }] },
	},
	{
		name: "autostart-unmanaged-stop-first-hint",
		file: "autostart-install.json",
		argv: ["autostart", "remove"],
		home: { ...LIVE_PID, program: true, files: [{ path: UNIT, text: "[Service]\n" }] },
		...HEALTHY,
		seams: {},
		record: { ran: true, files: [{ path: UNIT }] },
	},
	{
		name: "autostart-program-missing",
		file: "autostart-install.json",
		argv: ["autostart", "install"],
		home: {},
		seams: {},
		record: { ran: true, files: [{ path: UNIT }] },
	},
	{
		name: "autostart-unit-current",
		file: "autostart-install.json",
		argv: ["autostart", "install"],
		platform: "darwin",
		home: { ...LIVE_PID, program: true, files: [{ path: PLIST, text: "$CURRENT_PLIST" }] },
		...HEALTHY,
		seams: {},
		record: { ran: true, files: [{ path: PLIST }] },
	},
];

const SHELL = ["/bin/sh", "-c", "exit 0"];
const sleeper = (enabled = false): Record<string, unknown> => ({
	continuous: true,
	argv: ["/bin/sleep", "600"],
	cwd: "$HOME",
	...(enabled ? { enabled: true } : {}),
});
const jobsConfig = (jobs: Record<string, unknown>): Record<string, unknown> => ({ pinnedOrigin: "p", jobsVersion: 2, jobs });
const sleepers = (...names: string[]): Record<string, unknown> =>
	jobsConfig(Object.fromEntries(names.map((name) => [name, sleeper(name.startsWith("on"))])));
const CONFIG_FILE = { path: "$DAEMON_DIR/config.json" };
const NUMBERED = Array.from({ length: 100 }, (_, index) => `line ${index + 1}\n`).join("");
const addArgv = (name: string, flags: string[], command: string[] = SHELL): string[] => [
	"job", "add", "--name", name, ...flags, "--cwd", "$HOME", "--", ...command,
];

function jobCase(file: string, name: string, argv: string[], home: HomeSeed): CaseSpec {
	return { name: `job-${name}`, file: `job-${file}.json`, argv, home, job: true, record: { files: [CONFIG_FILE] } };
}

const JOB_CASES: CaseSpec[] = [
	jobCase("add", "add-continuous", addArgv("x", ["--continuous"]), { config: sleepers() }),
	jobCase("add", "add-every-feed-timeout", addArgv("x", ["--every", "15m", "--feed", "--timeout", "5m"]), { config: sleepers() }),
	jobCase("errors", "add-schedule-with-every", addArgv("x", ["--schedule", "0 9 * * 1-5", "--every", "15m"]), { config: sleepers() }),
	jobCase("errors", "add-continuous-with-every", addArgv("x", ["--continuous", "--every", "15m"]), { config: sleepers() }),
	jobCase("errors", "add-no-mode", addArgv("x", []), { config: sleepers() }),
	jobCase("errors", "add-no-command", ["job", "add", "--name", "x", "--continuous", "--cwd", "$HOME", "--"], { config: sleepers() }),
	jobCase("errors", "add-bad-name", addArgv("Bad_Name", ["--continuous"]), { config: sleepers() }),
	jobCase("errors", "add-duplicate-name", addArgv("x", ["--continuous"]), { config: sleepers("x") }),
	jobCase("errors", "add-prefix-taken-by-grant", addArgv("shared", ["--continuous"]), {
		config: jobsConfig({ other: { continuous: true, argv: ["/bin/sleep", "1"], cwd: "$HOME", grant: "shared" } }),
	}),
	jobCase("errors", "add-executable-not-found", addArgv("x", ["--continuous"], ["$HOME/missing"]), { config: sleepers() }),
	jobCase("errors", "add-executable-not-executable", addArgv("x", ["--continuous"], ["$HOME/plain.txt"]), {
		config: sleepers(),
		files: [{ path: "$HOME/plain.txt", text: "text", mode: "600" }],
	}),
	jobCase("errors", "add-executable-mode-641", addArgv("x", ["--continuous"], ["$HOME/semi"]), {
		config: sleepers(),
		files: [{ path: "$HOME/semi", text: "#!/bin/sh\n", mode: "641" }],
	}),
	jobCase("errors", "add-executable-not-on-path", addArgv("x", ["--continuous"], ["no-such-executable-for-job-add"]), { config: sleepers() }),
	jobCase("remove", "remove-existing", ["job", "remove", "x"], { config: sleepers("x", "y") }),
	jobCase("remove", "remove-unknown", ["job", "remove", "ghost"], { config: sleepers("x") }),
	jobCase("list-status", "list-empty", ["job", "list"], { config: sleepers() }),
	jobCase("list-status", "list-seeded", ["job", "list"], { config: sleepers("x", "on-y") }),
	jobCase("list-status", "list-json-seeded", ["job", "list", "--json"], { config: sleepers("x", "on-y") }),
	jobCase("list-status", "status-named-json", ["job", "status", "x", "--json"], { config: sleepers("x", "on-y") }),
	jobCase("list-status", "status-unknown", ["job", "status", "ghost"], { config: sleepers("x") }),
	jobCase("enable-disable", "disable-enabled", ["job", "disable", "on-y"], { config: sleepers("x", "on-y") }),
	jobCase("enable-disable", "enable-setup-refused", ["job", "enable", "x", "--setup", "-"], { config: sleepers("x") }),
	jobCase("start-stop-restart", "start-no-daemon", ["job", "start", "x"], { config: sleepers("x") }),
	jobCase("update", "update-every", ["job", "update", "x", "--every", "30m"], {
		config: jobsConfig({ x: { every: "15m", argv: SHELL, cwd: "$HOME" } }),
	}),
	jobCase("update", "update-credentials-null-member", ["job", "update", "x", "--credential", "foo=FOO"], {
		config: jobsConfig({ x: { continuous: true, argv: ["/bin/sleep", "600"], cwd: "$HOME", credentials: ["a", null], grant: "x" } }),
	}),
	jobCase("update", "update-credential-env-array-value", ["job", "update", "x", "--credential", "foo=V"], {
		config: jobsConfig({ x: { continuous: true, argv: ["/bin/sleep", "600"], cwd: "$HOME", credentials: ["foo"], grant: "x", credentialEnv: { V: ["foo"] } } }),
	}),
	jobCase("update", "update-credential-env-number-value", ["job", "update", "x", "--credential", "foo=V"], {
		config: jobsConfig({ x: { continuous: true, argv: ["/bin/sleep", "600"], cwd: "$HOME", credentials: ["foo"], grant: "x", credentialEnv: { V: 1 } } }),
	}),
	jobCase("update", "update-credentials-merge", ["job", "update", "x", "--credential", "foo=FOO", "--credential", "bar=BAR"], {
		config: jobsConfig({ x: { continuous: true, argv: ["/bin/sleep", "600"], cwd: "$HOME", credentials: ["foo"], grant: "x" } }),
	}),
	jobCase("update", "update-nothing-to-change", ["job", "update", "x"], { config: sleepers("x") }),
	jobCase("logs", "logs-default-tail-of-40", ["job", "logs", "x"], { config: sleepers("x"), logs: { x: NUMBERED } }),
	jobCase("logs", "logs-n-0", ["job", "logs", "x", "-n", "0"], { config: sleepers("x"), logs: { x: NUMBERED } }),
	jobCase("logs", "logs-n-007", ["job", "logs", "x", "-n", "007"], { config: sleepers("x"), logs: { x: NUMBERED } }),
	jobCase("logs", "logs-missing-log", ["job", "logs", "x"], { config: sleepers("x") }),
];

function closedPort(): number {
	const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
	const port = server.port;
	server.stop(true);
	return port;
}

function stubDaemon(instanceId: string, routes: Record<string, RouteReply>) {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/healthz") return Response.json({ instanceId });
			const route = routes[path];
			return route === undefined ? new Response("{}", { status: 404 }) : new Response(route.body, { status: route.status });
		},
	});
}

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`kill ${code}`), { code });

function seamsFor(item: CaseSpec, home: FixtureHome, port: number) {
	const alive = new Set(item.seams?.alive ?? []);
	const survives = item.seams?.survivesSignals === true;
	const signals: string[] = [];
	const taskkills: string[] = [];
	const ran: string[][] = [];
	const launch = item.seams?.launch;
	const appear = (): void => {
		if (!launch) return;
		mkdirSync(dirname(home.paths.pidPath), { recursive: true });
		writeFileSync(home.paths.pidPath, JSON.stringify({ pid: launch.pid, port, instanceId: launch.instanceId, versions: { package: launch.version, protocol: 1 } }));
	};
	const kill = (pid: number, signal: NodeJS.Signals | 0 | number = "SIGTERM"): true => {
		const target = Math.abs(pid);
		if (signal === 0) {
			if (alive.has(target)) return true;
			throw errno("ESRCH");
		}
		signals.push(`${pid} ${signal}`);
		const was = alive.has(target);
		if (!survives) alive.delete(target);
		if (!was) throw errno("ESRCH");
		return true;
	};
	const exec = (command: string, args: string[]): void => {
		if (command !== "taskkill") return;
		const pid = Number(args[args.length - 1]);
		taskkills.push(args[0] === "/T" ? `${pid} /T /F` : `${pid} /F`);
		alive.delete(pid);
	};
	const replies = (item.seams?.run ?? []).map((reply) => ({ ...reply, match: home.expand(reply.match) }));
	const run = async (argv: string[]) => {
		ran.push([...argv]);
		const line = argv.join(" ");
		const reply = replies.find((candidate) => line.startsWith(candidate.match));
		if (reply) return { code: reply.code, stdout: reply.stdout, stderr: reply.stderr };
		if (launch && ["systemctl", "launchctl", "schtasks"].includes(argv[0] as string)) appear();
		return { code: 0, stdout: "", stderr: "" };
	};
	const platform = item.platform ?? "linux";
	const base = defaultAutostartDeps();
	const deps: AutostartDeps = {
		...base,
		platform,
		homeDir: home.env.HOME as string,
		env: { ...home.env, ...item.env },
		uid: 1000,
		run,
	};
	const spawn = ((): { unref(): void } => {
		appear();
		return { unref() {} };
	}) as unknown as NonNullable<StopSeams["spawn"]>;
	const identify = () => item.seams?.identify ?? "unknown";
	const stop: StopSeams = { platform, kill: kill as StopSeams["kill"], exec, identify, autostart: deps, spawn };
	return { deps, stop, spawn, kill, signals, taskkills, ran };
}

async function invoke(item: CaseSpec, seams: ReturnType<typeof seamsFor>): Promise<void> {
	const [verb, sub] = item.argv;
	const flag = (name: string): boolean => item.argv.includes(name);
	switch (verb) {
		case "status":
			return cmdStatus();
		case "start":
			return cmdStart({ json: flag("--json") }, { autostart: seams.deps, spawn: seams.spawn });
		case "stop":
			return cmdStop({ force: flag("--force") }, seams.stop);
		case "restart":
			return cmdRestart({ force: flag("--force") }, seams.stop);
		case "autostart":
			if (sub === "install") return cmdAutostartInstall(seams.deps, (paths) => startDaemon(paths, { autostart: seams.deps, spawn: seams.spawn }));
			if (sub === "remove") return cmdAutostartRemove(seams.deps);
			return cmdAutostartStatus({ json: flag("--json") }, seams.deps);
		default: {
			const program = new Command().exitOverride();
			registerOriginCommands(program);
			registerSessionCommands(program);
			await program.parseAsync(item.argv, { from: "user" });
		}
	}
}

async function recordInProcess(item: CaseSpec): Promise<Recorded> {
	const server = item.daemon ? stubDaemon(item.daemon.instanceId ?? INSTANCE, item.daemon.routes ?? {}) : undefined;
	const port = server?.port ?? closedPort();
	const home = createFixtureHome(port);
	const savedEnv = { ...process.env };
	const savedKill = process.kill;
	const savedLog = console.log;
	const savedError = console.error;
	let stdout = "";
	let stderr = "";
	let exit = 0;
	try {
		const seeded: HomeSeed = { ...item.home };
		if (seeded.files) {
			const plist = launchdPlistText(daemonSpec(home));
			seeded.files = seeded.files.map((file) => (file.text === "$CURRENT_PLIST" ? { path: file.path, text: home.tokenize(plist) } : file));
		}
		seedFixtureHome(home, seeded, port, item.platform);
		const seams = seamsFor(item, home, port);
		for (const key of Object.keys(process.env)) if (key.startsWith("XDG_") || key.startsWith("DG_") || key.startsWith("WSL_")) delete process.env[key];
		Object.assign(process.env, home.env, item.env);
		const live = resolveDgPaths().pidPath;
		if (!live.startsWith(home.root)) throw new Error(`fixture home escaped its root: ${live}`);
		process.kill = seams.kill as typeof process.kill;
		console.log = (...args: unknown[]) => {
			stdout += `${format(...args)}\n`;
		};
		console.error = (...args: unknown[]) => {
			stderr += `${format(...args)}\n`;
		};
		process.exitCode = undefined;
		try {
			await invoke(item, seams);
			exit = typeof process.exitCode === "number" ? process.exitCode : 0;
		} catch (err) {
			emitRedacted((line) => console.error(line), `dg daemon: ${describeError(err)}`);
			exit = err instanceof DgCliError ? err.exitCode : EXIT_GENERAL_FAILURE;
		} finally {
			process.exitCode = undefined;
			console.log = savedLog;
			console.error = savedError;
			process.kill = savedKill;
		}
		const expect: Expect = { stdout: home.tokenize(stdout), stderr: home.tokenize(stderr), exit };
		if (item.record?.signals) expect.signals = seams.signals;
		if (item.record?.taskkills) expect.taskkills = seams.taskkills;
		if (item.record?.ran) expect.ran = seams.ran.map((argv) => argv.map(home.tokenize));
		if (item.record?.files) {
			expect.files = {};
			for (const file of item.record.files) {
				const path = home.expand(file.path);
				if (!existsSync(path)) {
					expect.files[file.path] = { absent: true };
					continue;
				}
				const bytes = readFileSync(path);
				const entry = file.utf16
					? { base64: Buffer.concat([bytes.subarray(0, 2), Buffer.from(home.tokenize(bytes.subarray(2).toString("utf16le")), "utf16le")]).toString("base64") }
					: { text: home.tokenize(bytes.toString("utf8")) };
				expect.files[file.path] = file.mode === undefined ? entry : { ...entry, mode: file.mode };
			}
		}
		const { file: _file, record: _record, ...row } = item;
		return { ...row, home: seeded, expect };
	} finally {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, savedEnv);
		server?.stop(true);
		home.dispose();
	}
}

async function recordJob(item: CaseSpec): Promise<Recorded> {
	const port = closedPort();
	const home = createFixtureHome(port);
	try {
		seedFixtureHome(home, item.home ?? {}, port);
		const argv = item.argv.map((arg) => home.expand(arg));
		const proc = Bun.spawn([process.execPath, ENTRY, ...argv], {
			env: {
				PATH: process.env.PATH ?? "",
				...home.env,
				TZ: "UTC",
				DG_PORT: String(port),
				DG_AUTOSTART: "0",
				DG_KEY_SOURCE: "file",
				DG_PATH_FENCE: home.root,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		const expect: Expect = { stdout: home.tokenize(stdout), stderr: home.tokenize(stderr), exit, files: {} };
		for (const file of item.record?.files ?? []) {
			const path = home.expand(file.path);
			expect.files![file.path] = existsSync(path) ? { text: home.tokenize(readFileSync(path, "utf8")) } : { absent: true };
		}
		const { file: _file, record: _record, job: _job, ...row } = item;
		return { ...row, expect };
	} finally {
		home.dispose();
	}
}

async function recordCompletion(shell: CompletionShell): Promise<Recorded> {
	const home = mkdtempSync(join(tmpdir(), "dg-commands-completion-"));
	try {
		const proc = Bun.spawn([process.execPath, ENTRY, "completion", shell], {
			env: { PATH: process.env.PATH ?? "", HOME: home, DG_HOME: join(home, "dg"), DG_PATH_FENCE: home, DG_BUILD_VERSION: BUILD_VERSION },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		return { name: `completion-${shell}`, argv: ["completion", shell], expect: { stdout, stderr, exit } };
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

const UNIT_INPUTS: Array<{ name: string; kind: string; spec: AutostartSpec; xdgEnv?: Record<string, string> }> = [
	{
		name: "systemd-dg-home-and-xdg",
		kind: "systemd",
		spec: { name: "dg-daemon", argv: ["/data/bin/current/dg", "daemon", "serve"], dgHome: "/home/u/dg home", logPath: "/log/a.log" },
		xdgEnv: { XDG_CONFIG_HOME: "/home/u/.config", XDG_DATA_HOME: "/home/u/100%\\data", XDG_STATE_HOME: '/home/u/"state"' },
	},
	{
		name: "systemd-restart-prevent-exit-status",
		kind: "systemd",
		spec: { name: "dg-daemon", argv: ["/data/bin/current/dg", "daemon", "serve"], logPath: "/log/a.log", restartPreventExitStatus: [3, 78] },
	},
	{
		name: "systemd-gave-up-command",
		kind: "systemd",
		spec: {
			name: "dg-daemon",
			argv: ["/data/bin/current/dg", "daemon", "serve"],
			dgHome: "/home/u/dg home",
			logPath: "/log/a.log",
			restartPreventExitStatus: [3, 69, 78],
			gaveUpArgv: ["/data/100%/$dg/dg", "daemon", "__crash-notice", "gave-up"],
		},
	},
	{
		name: "systemd-escapes-without-dg-home",
		kind: "systemd",
		spec: { name: "dg-daemon", argv: ["/opt/$HOME/dg", 'say "hi"', "50%", "back\\slash"], logPath: "/log/a.log" },
	},
	{
		name: "launchd-dg-home",
		kind: "launchd",
		spec: { name: "dg-daemon", argv: ["/Users/u/dg/bin/current/dg", "daemon", "serve"], dgHome: "/Users/u/a&b<c>", logPath: "/Users/u/log/a&.log" },
	},
	{
		name: "launchd-no-dg-home",
		kind: "launchd",
		spec: { name: "dg-daemon", argv: ["/Users/u/dg/bin/current/dg", "daemon", "serve"], logPath: "/Users/u/log/a.log" },
	},
	{
		name: "task-quoting",
		kind: "task",
		spec: { name: "dg-daemon", argv: ["C:\\dg\\bin\\current\\dg.exe", "daemon", "serve", "a b", 'q"uote', "tail\\", ""], logPath: "C:\\log\\a.log" },
	},
	{
		name: "task-dg-home-after-listen",
		kind: "task",
		spec: { name: "dg-daemon", argv: ["C:\\dg\\dg.exe", "phone", "listen", "--x"], dgHome: "D:\\dg home", logPath: "C:\\log\\a.log" },
	},
	{
		name: "task-bytes-wsl",
		kind: "task-bytes",
		spec: { name: "dg-daemon", argv: ["wsl.exe", "-d", "Ubuntu", "--exec", "sleep", "infinity"], logPath: "/log/<a>.log" },
	},
];

function unitCases(): unknown[] {
	return UNIT_INPUTS.map(({ name, kind, spec, xdgEnv }) => {
		const base = { name, kind, spec, ...(xdgEnv ? { xdgEnv } : {}) };
		if (kind === "systemd") return { ...base, text: systemdUnitText(spec, xdgEnv) };
		if (kind === "launchd") return { ...base, text: launchdPlistText(spec) };
		if (kind === "task") return { ...base, text: windowsTaskXml(spec) };
		return { ...base, bytesBase64: Buffer.from(windowsTaskXmlBytes(spec)).toString("base64") };
	});
}

function commandCases(): unknown[] {
	const rows: unknown[] = [];
	for (const kind of ["systemd", "launchd", "task"] as const) {
		const unitPath = kind === "launchd" ? "/Users/u/Library/LaunchAgents/com.detailedghost.dg-daemon.plist" : null;
		rows.push({ name: `restart-${kind}`, fn: "restart", kind, uid: 501, unitPath, argv: managedRestartCommands(kind, 501, "dg-daemon", unitPath ?? undefined) });
		rows.push({ name: `stop-${kind}`, fn: "stop", kind, uid: 501, argv: managedStopCommands(kind, 501, "dg-daemon") });
	}
	rows.push({ name: "restart-launchd-no-plist", fn: "restart", kind: "launchd", uid: 501, unitPath: null, throws: true });
	return rows;
}

const render = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

/** The fixed git identity, dates and config of every repository a source row builds; the C# GitRepo uses the same values. */
const GIT_FIXED: Record<string, string> = {
	GIT_AUTHOR_NAME: "bot",
	GIT_AUTHOR_EMAIL: "bot@example.invalid",
	GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
	GIT_COMMITTER_NAME: "bot",
	GIT_COMMITTER_EMAIL: "bot@example.invalid",
	GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};
const MIN_GIT = [2, 38];
const RUN_SCRIPT: Record<string, string> = { "bin/run": "#!/bin/sh\nexec sleep 600\n" };
const BOT = { jobs: { bot: { argv: ["./bin/run"], continuous: true } } };
const BUILD_FILES = { ...RUN_SCRIPT, "build.sh": "#!/bin/sh\nexit 7\n" };
const SOURCE_CONFIG = { jobsVersion: 2, jobs: {} };
const CREDENTIAL_CONFIG = {
	jobsVersion: 2,
	jobs: { bot: { continuous: true, argv: ["/bin/sleep", "600"], cwd: "$HOME", credentials: ["token"], grant: "bot" } },
};
const RUN_FILE = "#!/bin/sh\nexit 0\n";

type RepoCommit = { dg?: unknown; files?: Record<string, string>; tag?: string; symlink?: boolean };
type SourceCase = {
	name: string;
	file: string;
	argv: string[];
	home: HomeSeed;
	repos?: Record<string, { commits: RepoCommit[] }>;
	before?: string[][];
	changes?: Array<{ path: string; text: string }>;
	terminal?: boolean;
	answers?: string[];
};
type SourceRow = Omit<SourceCase, "file"> & { gitEnv?: Record<string, string>; expect: Expect };

const oneCommit = (dg: unknown, files?: Record<string, string>): { commits: RepoCommit[] } => ({ commits: [{ dg, ...(files ? { files } : {}) }] });
const gitAdd = (url: string, ...extra: string[]): string[] => ["job", "add", "--yes", "--name", "src", ...extra, url];
const gitRow = (file: string, name: string, argv: string[], extra: Partial<SourceCase> = {}): SourceCase => ({
	name: `job-source-${name}`,
	file: `job-source-${file}.json`,
	argv,
	home: { config: SOURCE_CONFIG },
	...extra,
});
const folderFiles = (packageJson: string, root = "$HOME/tool") => [
	{ path: `${root}/package.json`, text: packageJson },
	{ path: `${root}/bin/run`, text: RUN_FILE, mode: "755" },
];
const FOLDER_BLOCK = JSON.stringify({ name: "t", dg: BOT });

const SOURCE_CASES: SourceCase[] = [
	gitRow("add-git", "add-git-yes", gitAdd("$REPO_A"), { repos: { A: oneCommit(BOT) } }),
	gitRow("add-git", "add-git-ref-tag", gitAdd("$REPO_A@v1"), { repos: { A: { commits: [{ dg: BOT, tag: "v1" }, { dg: BOT }] } } }),
	gitRow("add-git", "add-git-no-terminal", ["job", "add", "--name", "src", "$REPO_A"], { repos: { A: oneCommit(BOT) } }),
	gitRow("add-git", "add-git-declined", ["job", "add", "--name", "src", "$REPO_A"], { repos: { A: oneCommit(BOT) }, terminal: true, answers: ["n"] }),
	gitRow("add-git", "add-git-password-refused", gitAdd("https://user:hunter2@host/o/r.git")),
	gitRow("add-git", "add-git-percent-password-refused", gitAdd("https://user%3Ahunter2@host/o/r.git")),
	gitRow("add-git", "add-git-ext-refused", ["job", "add", "--yes", "ext::sh -c id"]),
	gitRow("add-git", "add-git-dash-url-refused", ["job", "add", "--yes", "--", "-oProxyCommand=x"]),
	gitRow("add-git", "add-git-dash-ref-refused", gitAdd("$REPO_A@-bad"), { repos: { A: oneCommit(BOT) } }),
	gitRow("add-git", "add-git-already-added", gitAdd("$REPO_A"), { repos: { A: oneCommit(BOT) }, before: [gitAdd("$REPO_A")] }),
	gitRow("add-git", "add-git-no-block", gitAdd("$REPO_A"), { repos: { A: oneCommit({ jobs: {} }) } }),
	gitRow("add-git", "add-git-bad-ref", gitAdd("$REPO_A@nope"), { repos: { A: oneCommit(BOT) } }),
	gitRow("add-git", "add-git-build-failed", gitAdd("$REPO_A"), { repos: { A: oneCommit({ ...BOT, build: ["./build.sh"] }, BUILD_FILES) } }),
	gitRow("add-git", "add-git-symlink-package", gitAdd("$REPO_A"), { repos: { A: { commits: [{ symlink: true }] } } }),
	gitRow("add-git", "add-git-package-too-large", gitAdd("$REPO_A"), { repos: { A: oneCommit({ ...BOT, pad: "x".repeat(256 * 1024) }) } }),
	gitRow("add-git", "add-git-clone-failed-stderr-with-password", gitAdd("file://user@localhost/nonexistent/r.git")),
	gitRow("add-local", "add-local-file", ["job", "add", "--continuous", "$HOME/tool"], {
		home: { config: SOURCE_CONFIG, files: [{ path: "$HOME/tool", text: RUN_FILE, mode: "755" }] },
	}),
	gitRow("add-local", "add-local-file-symlink", ["job", "add", "--continuous", "$HOME/link"], {
		home: { config: SOURCE_CONFIG, files: [{ path: "$HOME/tool", text: RUN_FILE, mode: "755" }, { path: "$HOME/link", link: "$HOME/tool" }] },
	}),
	gitRow("add-local", "add-local-file-not-executable", ["job", "add", "--continuous", "$HOME/tool"], {
		home: { config: SOURCE_CONFIG, files: [{ path: "$HOME/tool", text: RUN_FILE, mode: "644" }] },
	}),
	gitRow("add-local", "add-local-folder", ["job", "add", "$HOME/tool"], { home: { config: SOURCE_CONFIG, files: folderFiles(FOLDER_BLOCK) } }),
	gitRow("add-local", "add-local-folder-no-block", ["job", "add", "$HOME/tool"], { home: { config: SOURCE_CONFIG, files: folderFiles('{"name":"t"}') } }),
	gitRow("add-local", "add-local-folder-package-too-large", ["job", "add", "$HOME/tool"], {
		home: { config: SOURCE_CONFIG, files: folderFiles(JSON.stringify({ name: "t", dg: BOT, pad: "x".repeat(256 * 1024) })) },
	}),
	gitRow("add-local", "add-local-missing", ["job", "add", "$HOME/missing"]),
	gitRow("update", "update-git-up-to-date", ["job", "update", "bot"], { repos: { A: oneCommit(BOT) }, before: [gitAdd("$REPO_A")] }),
	gitRow("update", "update-git-changed-no-terminal", ["job", "update", "bot"], { repos: { A: { commits: [{ dg: BOT }, { dg: BOT }] } }, before: [gitAdd("$REPO_A")] }),
	gitRow("update", "update-git-changed-yes", ["job", "update", "--yes", "bot"], { repos: { A: { commits: [{ dg: BOT }, { dg: BOT }] } }, before: [gitAdd("$REPO_A")] }),
	gitRow("update", "update-local-folder", ["job", "update", "bot"], {
		home: { config: SOURCE_CONFIG, files: folderFiles(FOLDER_BLOCK) },
		before: [["job", "add", "$HOME/tool"]],
		changes: [{ path: "$HOME/tool/package.json", text: JSON.stringify({ name: "t", dg: { jobs: { bot: { argv: ["./bin/run"], every: "5m" } } } }) }],
	}),
	gitRow("setup", "enable-setup-missing-answer", ["job", "enable", "bot", "--setup", "$HOME/answers.json"], {
		home: { config: CREDENTIAL_CONFIG, files: [{ path: "$HOME/answers.json", text: '{"version":1,"credentials":{"token":{}}}', mode: "600" }] },
	}),
	gitRow("setup", "enable-setup-not-private", ["job", "enable", "bot", "--setup", "$HOME/answers.json"], {
		home: { config: CREDENTIAL_CONFIG, files: [{ path: "$HOME/answers.json", text: '{"version":1,"credentials":{"token":{"value":"v"}}}', mode: "644" }] },
	}),
	gitRow("url", "url-ipv6-host", ["job", "add", "--yes", "https://[::1]:8080/o/R.git"], { home: { config: SOURCE_CONFIG, files: [{ path: "$DATA/jobs/r", text: "" }] } }),
	gitRow("url", "url-at-in-path", ["job", "add", "--yes", "https://host/a@b/r"], { home: { config: SOURCE_CONFIG, files: [{ path: "$DATA/jobs/a", text: "" }] } }),
	gitRow("url", "url-uppercase-scheme", ["job", "add", "--yes", "HTTPS://host/o/Up.git"], { home: { config: SOURCE_CONFIG, files: [{ path: "$DATA/jobs/up", text: "" }] } }),
	gitRow("url", "url-drive-path", ["job", "add", "--continuous", "C:\\tools\\tool.ts"]),
	gitRow("url", "url-percent-encoded-user", gitAdd("https://us%3Aer@host/o/r.git")),
];

function gitIn(cwd: string, args: string[]): string {
	const result = Bun.spawnSync(["git", ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...GIT_FIXED }, stdout: "pipe", stderr: "pipe" });
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
	return result.stdout.toString().trim();
}

function assertGitVersion(): void {
	const [major = 0, minor = 0] = (gitIn(process.cwd(), ["--version"]).match(/(\d+)\.(\d+)/)?.slice(1) ?? []).map(Number);
	if (major < (MIN_GIT[0] as number) || (major === MIN_GIT[0] && minor < (MIN_GIT[1] as number))) {
		throw new Error(`daemon-commands-fixtures: the job source rows need git ${MIN_GIT.join(".")} or newer`);
	}
}

/** Commits as the C# GitRepo.Commit does: the files at mode 755, package.json with the dg block, then a .stamp with the commit index. */
function commitRepo(dir: string, commit: RepoCommit, index: number): void {
	if (commit.symlink) {
		writeFileSync(join(dir, "real.json"), `{"dg":${JSON.stringify(BOT)}}`);
		symlinkSync("real.json", join(dir, "package.json"));
	} else {
		for (const [path, text] of Object.entries(commit.files ?? RUN_SCRIPT)) {
			const target = join(dir, path);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, text);
			chmodSync(target, 0o755);
		}
		writeFileSync(join(dir, "package.json"), `{"name":"fixture","dg":${JSON.stringify(commit.dg)}}`);
		writeFileSync(join(dir, ".stamp"), String(index));
	}
	gitIn(dir, ["add", "-A"]);
	gitIn(dir, ["commit", "-m", "fixture"]);
	if (commit.tag !== undefined) gitIn(dir, ["tag", "-a", commit.tag, "-m", commit.tag]);
}

async function runSourceVerb(item: SourceCase, argv: string[], home: FixtureHome, port: number, preload: string, answers: string): Promise<{ stdout: string; stderr: string; exit: number }> {
	const proc = Bun.spawn([process.execPath, ...(item.terminal ? ["--preload", preload] : []), ENTRY, ...argv], {
		cwd: home.env.HOME,
		env: {
			PATH: process.env.PATH ?? "",
			...home.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			TZ: "UTC",
			DG_PORT: String(port),
			DG_AUTOSTART: "0",
			DG_KEY_SOURCE: "file",
			DG_PATH_FENCE: home.root,
		},
		stdin: new Response(answers).body,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { stdout, stderr, exit };
}

/** Records one job source row by spawning the Bun entry; repositories, shas and trees become $REPO_, $SHA_, $SHA12_ and $TREE_ tokens. */
async function recordSource(item: SourceCase): Promise<SourceRow> {
	const port = closedPort();
	const home = createFixtureHome(port);
	try {
		seedFixtureHome(home, item.home, port);
		const preload = join(home.root, "tty-preload.ts");
		writeFileSync(preload, "process.stdin.isTTY = true;\nprocess.stdout.isTTY = true;\n");
		const repos = Object.entries(item.repos ?? {}).map(([name, spec]) => {
			const dir = join(home.root, `repo-${name}`);
			mkdirSync(dir, { recursive: true });
			gitIn(dir, ["init", "-b", "main"]);
			commitRepo(dir, spec.commits[0] as RepoCommit, 0);
			return { name, dir, spec };
		});
		const expandRepos = (text: string): string =>
			repos.reduce((out, repo) => out.split(`$REPO_${repo.name}`).join(`file://${repo.dir}`), text);
		const argvOf = (words: string[]): string[] => words.map((word) => home.expand(expandRepos(word)));
		for (const step of item.before ?? []) await runSourceVerb({ ...item, terminal: false }, argvOf(step), home, port, preload, "");
		for (const repo of repos) repo.spec.commits.slice(1).forEach((commit, at) => commitRepo(repo.dir, commit, at + 1));
		for (const change of item.changes ?? []) writeFileSync(home.expand(change.path), home.expand(change.text));
		const result = await runSourceVerb(item, argvOf(item.argv), home, port, preload, (item.answers ?? []).map((answer) => `${answer}\n`).join(""));
		const heads = repos.map((repo) => ({ ...repo, sha: gitIn(repo.dir, ["rev-parse", "HEAD"]), tree: gitIn(repo.dir, ["rev-parse", "HEAD^{tree}"]) }));
		const tokenize = (text: string): string =>
			home.tokenize(
				heads.reduce(
					(out, repo) =>
						out
							.split(`file://${repo.dir}`)
							.join(`$REPO_${repo.name}`)
							.split(repo.sha)
							.join(`$SHA_${repo.name}`)
							.split(repo.sha.slice(0, 12))
							.join(`$SHA12_${repo.name}`)
							.split(repo.tree)
							.join(`$TREE_${repo.name}`),
					text,
				),
			);
		const files: NonNullable<Expect["files"]> = {};
		for (const path of [home.paths.daemonConfigPath, home.paths.jobSourcesPath]) {
			files[home.tokenize(path)] = existsSync(path) ? { text: tokenize(readFileSync(path, "utf8")) } : { absent: true };
		}
		const { file: _file, ...row } = item;
		return {
			...row,
			...(item.repos ? { gitEnv: GIT_FIXED } : {}),
			expect: { stdout: tokenize(result.stdout), stderr: tokenize(result.stderr), exit: result.exit, files },
		};
	} finally {
		home.dispose();
	}
}

function renderCases(cases: unknown[]): string {
	return `{"cases":[\n${cases.map((item) => JSON.stringify(item)).join(",\n")}\n]}\n`;
}

function compare(dir: string, files: Record<string, string>, owned: (name: string) => boolean, check: boolean): string[] {
	if (!check) {
		mkdirSync(dir, { recursive: true });
		for (const name of readdirSync(dir).filter((entry) => owned(entry) && !(entry in files))) rmSync(join(dir, name));
		for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
		return [];
	}
	if (!existsSync(dir)) return [`${dir} (missing)`];
	const stale = Object.entries(files)
		.filter(([name, text]) => !existsSync(join(dir, name)) || readFileSync(join(dir, name), "utf8") !== text)
		.map(([name]) => join(dir, name));
	for (const name of readdirSync(dir).filter((entry) => owned(entry) && !(entry in files))) stale.push(`${join(dir, name)} (orphan)`);
	return stale;
}

export async function runCommandsFixtures(options: CommandsFixtureOptions): Promise<number> {
	const { check } = options;
	const script = options.completionScript ?? bunCompletionScript;
	const dataFiles: Record<string, string> = {};
	for (const shell of COMPLETION_SHELLS) dataFiles[`dg-completion.${shell}`] = script(shell, "dg");
	const stale = compare(options.dataDir ?? DATA_DIR, dataFiles, (name) => name.startsWith("dg-completion."), check);

	const grouped: Record<string, Recorded[]> = {};
	for (const item of CASES) (grouped[item.file] ??= []).push(await recordInProcess(item));
	for (const item of JOB_CASES) (grouped[item.file] ??= []).push(await recordJob(item));
	assertGitVersion();
	for (const item of SOURCE_CASES) (grouped[item.file] ??= []).push(await recordSource(item) as unknown as Recorded);
	grouped["completion-scripts.json"] = [];
	for (const shell of COMPLETION_SHELLS) grouped["completion-scripts.json"].push(await recordCompletion(shell));
	const names = Object.values(grouped).flatMap((rows) => rows.map((row) => row.name));
	const missing = REQUIRED_COMMAND_CASES.filter((name) => !names.includes(name));
	if (missing.length > 0) {
		console.error(`daemon-commands-fixtures: required rows are missing: ${missing.join(", ")}`);
		return 1;
	}
	const commandFiles: Record<string, string> = {};
	for (const [file, rows] of Object.entries(grouped)) commandFiles[file] = renderCases(rows);
	stale.push(...compare(options.fixtureDir ?? COMMANDS_DIR, commandFiles, (name) => PREFIXES.some((prefix) => name.startsWith(prefix)), check));
	stale.push(
		...compare(
			options.autostartDir ?? AUTOSTART_DIR,
			{ "autostart-units.json": render({ cases: unitCases() }), "autostart-commands.json": render({ cases: commandCases() }) },
			(name) => name.startsWith("autostart-"),
			check,
		),
	);
	if (stale.length > 0) {
		console.error(`stale command fixtures: ${stale.join(", ")}; run bun scripts/daemon-commands-fixtures.ts`);
		return 1;
	}
	console.log(check ? `daemon command fixtures up to date (${names.length} rows)` : `wrote ${names.length} command rows`);
	return 0;
}

if (import.meta.main) {
	process.exit(await runCommandsFixtures({ check: process.argv.includes("--check") }));
}
