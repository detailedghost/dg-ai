import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CURRENT_SCHEMA_VERSION } from "@dg/common/daemon-db";
import { type AutostartDeps, type DgPaths, resolveDgPaths } from "@dg/common/node";
import { ForwardOnlyVersionError } from "@dg/common/node/sqlite";
import { launcherCommand } from "@dg/common/node/program";
import { buildProgram, main } from "../src/main";
import { NATIVE_PRESTART_FILE, type PrestartSeams, prestartStampPath, runPrestart } from "../src/prestart";
import { DG_DAEMON_PACKAGE_VERSION } from "../src/server/status";
import { ChatStore } from "../src/store";
import { CredentialStore } from "../src/store/credentials-store";
import { allocatePort, waitForHealth } from "./utils/daemon-harness";
import { fakeKeychain } from "./utils/fake-keychain";
import {
	buildLegacyHome,
	CREDENTIAL_PLAINTEXT,
	LEGACY_HOMES,
	type LegacyHome,
	pathsOf,
	sessionTokenOf,
} from "./fixtures/legacy-homes/homes";

const FILE_ONLY = { env: { DG_KEY_SOURCE: "file" } };
const SERVE_ENTRY = join(import.meta.dir, "..", "src", "index.ts");

let root: string;
const children: Array<{ kill: (signal?: NodeJS.Signals) => void; exited: Promise<number> }> = [];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dg-prestart-"));
});

afterEach(async () => {
	for (const child of children.splice(0)) {
		child.kill("SIGKILL");
		await child.exited;
	}
	rmSync(root, { recursive: true, force: true });
});

const homeDir = (name: string): string => join(root, name);

function isolatedSeams(dgHome: string, extra: Partial<PrestartSeams> = {}): PrestartSeams {
	return {
		paths: pathsOf(dgHome),
		env: { DG_HOME: dgHome, DG_KEY_SOURCE: "file", DG_DB_MIGRATE: "0", DG_PATH_FENCE: root },
		platform: "linux",
		store: FILE_ONLY,
		single: { env: { DG_PATH_FENCE: root }, recordPath: join(root, "active-daemon.json") },
		autostart: inertAutostart(dgHome),
		warn: () => {},
		...extra,
	};
}

function inertAutostart(dgHome: string, overrides: Partial<AutostartDeps> = {}): AutostartDeps {
	return {
		platform: "linux",
		homeDir: join(root, "user-home"),
		env: { DG_HOME: dgHome },
		uid: 1000,
		writeFile: () => {},
		removeFile: () => {},
		fileExists: () => false,
		run: async (argv) => {
			throw new Error(`unexpected manager command: ${argv.join(" ")}`);
		},
		...overrides,
	};
}

async function runMain(dgHome: string): Promise<{ code: number; errors: string[] }> {
	const errors: string[] = [];
	const realError = console.error;
	const saved = { DG_HOME: process.env.DG_HOME, DG_KEY_SOURCE: process.env.DG_KEY_SOURCE };
	process.env.DG_HOME = dgHome;
	process.env.DG_KEY_SOURCE = "file";
	console.error = (...args: unknown[]) => void errors.push(args.join(" "));
	try {
		return { code: await main(["__prestart"]), errors };
	} finally {
		console.error = realError;
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function readStamp(paths: DgPaths): unknown {
	return JSON.parse(readFileSync(prestartStampPath(paths), "utf8"));
}

type Snapshot = {
	schema: unknown[];
	userVersion: number;
	sessionIds: string[];
	config: { keys: string[]; jobsVersion: unknown; jobNames: string[] } | null;
	credentialsSchema: unknown[] | null;
};

function readOnlySchema(path: string): { schema: unknown[]; userVersion: number } {
	const db = new Database(path, { readonly: true });
	try {
		return {
			schema: db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all(),
			userVersion: (db.query("PRAGMA user_version").get() as { user_version: number }).user_version,
		};
	} finally {
		db.close();
	}
}

function snapshotOf(dgHome: string): Snapshot {
	const paths = pathsOf(dgHome);
	const main = readOnlySchema(paths.dbPath);
	const db = new Database(paths.dbPath, { readonly: true });
	const sessionIds = (db.query("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id);
	db.close();
	const config = existsSync(paths.daemonConfigPath)
		? (JSON.parse(readFileSync(paths.daemonConfigPath, "utf8")) as Record<string, unknown>)
		: undefined;
	return {
		schema: main.schema,
		userVersion: main.userVersion,
		sessionIds,
		config: config
			? {
					keys: Object.keys(config).sort(),
					jobsVersion: config.jobsVersion,
					jobNames: Object.keys((config.jobs as Record<string, unknown> | undefined) ?? {}).sort(),
				}
			: null,
		credentialsSchema: existsSync(paths.credentialsDbPath) ? readOnlySchema(paths.credentialsDbPath).schema : null,
	};
}

async function bunServeStart(dgHome: string): Promise<void> {
	const port = allocatePort();
	const child = Bun.spawn([process.execPath, SERVE_ENTRY, "serve"], {
		env: { ...process.env, DG_HOME: dgHome, DG_PORT: String(port), DG_KEY_SOURCE: "file" },
		stdout: "ignore",
		stderr: "ignore",
	});
	children.push(child);
	await waitForHealth(port, 20_000);
	child.kill("SIGTERM");
	await child.exited;
}

describe("runPrestart stamp", () => {
	it("writes the stamp with the daemon package version and the schema constant, mode 0600, and exits 0", async () => {
		const dgHome = homeDir("fresh");
		await buildLegacyHome("fresh", dgHome);

		const code = await runPrestart(isolatedSeams(dgHome));

		const paths = pathsOf(dgHome);
		expect(code).toBe(0);
		expect(readStamp(paths)).toEqual({ version: DG_DAEMON_PACKAGE_VERSION, schema: CURRENT_SCHEMA_VERSION });
		expect(prestartStampPath(paths)).toBe(join(paths.daemonDir, NATIVE_PRESTART_FILE));
		expect(statSync(prestartStampPath(paths)).mode & 0o777).toBe(0o600);
		expect(readdirSync(paths.daemonDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});

	it("leaves the stamp as complete JSON at every read while it runs again over an existing stamp", async () => {
		const dgHome = homeDir("rerun");
		await buildLegacyHome("fresh", dgHome);
		const seams = isolatedSeams(dgHome);
		await runPrestart(seams);
		const stampFile = prestartStampPath(seams.paths as DgPaths);
		const reads: unknown[] = [];
		let reading = true;
		const reader = (async () => {
			while (reading) {
				reads.push(JSON.parse(readFileSync(stampFile, "utf8")));
				await Bun.sleep(1);
			}
		})();

		await runPrestart(seams);
		reading = false;
		await reader;

		expect(reads.length).toBeGreaterThan(0);
		for (const read of reads) expect(read).toEqual({ version: DG_DAEMON_PACKAGE_VERSION, schema: CURRENT_SCHEMA_VERSION });
	});
	it("replaces a world-readable stamp with one at mode 0600 and leaves no temp file", async () => {
		const dgHome = homeDir("loose-stamp");
		await buildLegacyHome("fresh", dgHome);
		const paths = pathsOf(dgHome);
		mkdirSync(paths.daemonDir, { recursive: true });
		writeFileSync(prestartStampPath(paths), '{"version":"0.0.1","schema":1}', { mode: 0o644 });
		chmodSync(prestartStampPath(paths), 0o644);

		await runPrestart(isolatedSeams(dgHome));

		expect(statSync(prestartStampPath(paths)).mode & 0o777).toBe(0o600);
		expect(readStamp(paths)).toEqual({ version: DG_DAEMON_PACKAGE_VERSION, schema: CURRENT_SCHEMA_VERSION });
		expect(readdirSync(paths.daemonDir).filter((name) => name.includes("native-prestart") && name !== NATIVE_PRESTART_FILE)).toEqual([]);
	});

	it("keeps an existing stamp byte for byte when the run ends with the layout block code", async () => {
		const dgHome = homeDir("blocked-keeps-stamp");
		const paths = pathsOf(dgHome);
		for (const folder of [join(paths.legacyHome, "daemon"), paths.daemonDir]) {
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "key"), "k");
		}
		const old = '{"version":"0.0.1","schema":1}';
		writeFileSync(prestartStampPath(paths), old);

		const { code } = await runMain(dgHome);

		expect(code).toBe(78);
		expect(readFileSync(prestartStampPath(paths), "utf8")).toBe(old);
	});

	it("holds the stamp schema equal to the schema version constant of the native Open", () => {
		const source = readFileSync(join(import.meta.dir, "..", "..", "..", "native", "src", "Dg.Daemon", "Store", "DaemonDb.cs"), "utf8");
		const native = Number(/public const int SchemaVersion = (\d+);/.exec(source)?.[1]);

		expect(native).toBe(CURRENT_SCHEMA_VERSION);
	});
});

describe("daemon __prestart word", () => {
	it("is hidden from the help and the completion tree", async () => {
		const program = await buildProgram();
		const tree = readFileSync(join(import.meta.dir, "..", "src", "completion-tree.json"), "utf8");

		expect(program.helpInformation()).not.toContain("__prestart");
		expect(tree).not.toContain("__prestart");
	});

	it("exits with the layout block code and prints the block text one time when the daemon folders are in use twice", async () => {
		const dgHome = homeDir("blocked");
		const paths = pathsOf(dgHome);
		for (const folder of [join(paths.legacyHome, "daemon"), paths.daemonDir]) {
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "key"), "k");
		}
		const { code, errors } = await runMain(dgHome);

		expect(code).toBe(78);
		const expected = `dg: two daemon folders hold data: ${join(paths.legacyHome, "daemon")} and ${paths.daemonDir}. dg does not choose one and does not merge them. Move the folder that you do not want to a different name, then run the command again`;
		expect(errors.filter((line) => line.includes(expected))).toHaveLength(1);
		expect(existsSync(prestartStampPath(paths))).toBe(false);
	});

	it("ends with exit 1 and the ForwardOnlyVersionError text for a daemon.db at user_version 17, and writes no stamp", async () => {
		const dgHome = homeDir("v17");
		const paths = pathsOf(dgHome);
		mkdirSync(paths.daemonDir, { recursive: true });
		const raw = new Database(paths.dbPath);
		raw.run("CREATE TABLE placeholder (id INTEGER PRIMARY KEY)");
		raw.run("PRAGMA user_version = 17");
		raw.close(true);
		const { code, errors } = await runMain(dgHome);

		expect(code).toBe(1);
		expect(errors.join("\n")).toContain(new ForwardOnlyVersionError(17, CURRENT_SCHEMA_VERSION).message);
		expect(existsSync(prestartStampPath(paths))).toBe(false);
	});
});

describe("runPrestart against each legacy home fixture", () => {
	for (const fixture of LEGACY_HOMES.filter((entry) => entry.name !== "fresh")) {
		it(`leaves the schema, the config and the credentials schema that a Bun serve start leaves for ${fixture.name}`, async () => {
			const viaPrestart = homeDir(`prestart-${fixture.name}`);
			const viaServe = homeDir(`serve-${fixture.name}`);
			await buildLegacyHome(fixture.name, viaPrestart);
			await buildLegacyHome(fixture.name, viaServe);

			expect(await runPrestart(isolatedSeams(viaPrestart))).toBe(0);
			await bunServeStart(viaServe);

			expect(snapshotOf(viaPrestart)).toEqual(snapshotOf(viaServe));
		}, 60_000);
	}
});

describe("runPrestart migrations", () => {
	it("brings daemon.db from user_version 12 to the current version and keeps its rows", async () => {
		const dgHome = homeDir("v12");
		const fixture = (await buildLegacyHome("schema-v12", dgHome)) as LegacyHome;

		expect(await runPrestart(isolatedSeams(dgHome))).toBe(0);

		const store = await ChatStore.open(pathsOf(dgHome), FILE_ONLY);
		try {
			expect(store.userVersion()).toBe(CURRENT_SCHEMA_VERSION);
			expect(store.loadSessions().map((session) => session.sessionId)).toEqual(expect.arrayContaining([...fixture.sessionIds]));
		} finally {
			store.close();
		}
	});

	it("imports the session files of a legacy sessions directory as rows of daemon.db", async () => {
		const dgHome = homeDir("session-files");
		await buildLegacyHome("session-files", dgHome);
		const paths = pathsOf(dgHome);

		expect(await runPrestart(isolatedSeams(dgHome))).toBe(0);

		const store = await ChatStore.open(paths, FILE_ONLY);
		try {
			const byId = new Map(store.loadSessions().map((session) => [session.sessionId, session]));
			expect(byId.get("file-1")?.token).toBe(sessionTokenOf("file-1"));
			expect(byId.get("file-2")?.token).toBe(sessionTokenOf("file-2"));
		} finally {
			store.close();
		}
		expect(readdirSync(paths.sessionsDir).filter((name) => name.endsWith(".json"))).toEqual([]);
	});

	it("moves scheduled rows and the services key into jobs and writes jobsVersion 2", async () => {
		const dgHome = homeDir("unmoved-jobs");
		await buildLegacyHome("unmoved-jobs", dgHome);
		const paths = pathsOf(dgHome);

		expect(await runPrestart(isolatedSeams(dgHome))).toBe(0);

		const config = JSON.parse(readFileSync(paths.daemonConfigPath, "utf8")) as Record<string, unknown>;
		expect(config.jobsVersion).toBeGreaterThanOrEqual(2);
		expect(Object.keys(config.jobs as Record<string, unknown>)).toEqual(expect.arrayContaining(["nightly-report", "legacy-svc"]));
		const store = await ChatStore.open(paths, FILE_ONLY);
		try {
			expect(store.listUnmovedJobs()).toEqual([]);
		} finally {
			store.close();
		}
	});

	it("migrates credentials.db so the stored credentials still read", async () => {
		const dgHome = homeDir("credentials");
		await buildLegacyHome("credentials", dgHome);
		const paths = pathsOf(dgHome);

		expect(await runPrestart(isolatedSeams(dgHome))).toBe(0);

		const store = await ChatStore.open(paths, FILE_ONLY);
		const credentials = await CredentialStore.open(paths, store.cryptoMeta(), FILE_ONLY);
		try {
			expect(credentials.getCredential("legacy-api")?.value).toBe(CREDENTIAL_PLAINTEXT);
		} finally {
			credentials.close();
			store.close();
		}
	});

	it("creates credentials.db at its schema version when the home has none", async () => {
		const dgHome = homeDir("no-credentials");
		await buildLegacyHome("fresh", dgHome);
		const paths = pathsOf(dgHome);

		expect(await runPrestart(isolatedSeams(dgHome))).toBe(0);

		expect(existsSync(paths.credentialsDbPath)).toBe(true);
		expect(readOnlySchema(paths.credentialsDbPath).userVersion).toBeGreaterThanOrEqual(1);
	});

	it("rewrites the login unit that runs the 6.3 bundle and keeps a backup", async () => {
		const dgHome = homeDir("autostart");
		await buildLegacyHome("fresh", dgHome);
		const paths = pathsOf(dgHome);
		const [program] = launcherCommand(paths.dataDir, "dg-daemon", ["serve"]);
		const userHome = join(root, "user-home");
		const unit = join(userHome, ".config", "systemd", "user", "dg-daemon.service");
		const old = `[Unit]\nDescription=dg-daemon\n\n[Service]\nExecStart="${join(paths.dataDir, "runtime", "current", "bun")}" "${join(paths.dataDir, "lib", "current", "dg.js")}" "dg-daemon" "serve"\nEnvironment="DG_HOME=${paths.legacyHome}"\n`;
		mkdirSync(dirname(unit), { recursive: true });
		writeFileSync(unit, old);
		const ran: string[][] = [];
		const deps = inertAutostart(dgHome, {
			homeDir: userHome,
			env: { DG_HOME: paths.legacyHome },
			writeFile: (path, data) => {
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, data);
			},
			fileExists: (path) => path === program || existsSync(path),
			run: async (argv) => {
				ran.push(argv);
				return { code: 0, stdout: "", stderr: "" };
			},
		});

		expect(await runPrestart(isolatedSeams(dgHome, { autostart: deps }))).toBe(0);

		expect(readFileSync(unit, "utf8")).toContain(`"${join(paths.dataDir, "bin", "current", "dg")}" "daemon" "serve"`);
		expect(readFileSync(`${unit}.pre-compiled`, "utf8")).toBe(old);
		expect(ran).toEqual([["systemctl", "--user", "daemon-reload"]]);
	});

	it("moves a key from the legacy keychain slot to the current slot and the same key still decrypts a row", async () => {
		const dgHome = homeDir("keychain");
		const paths = pathsOf(dgHome);
		const legacy = fakeKeychain(undefined, { label: "legacy" });
		const current = fakeKeychain(undefined, { label: "current" });
		const first = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "keychain" }, keychain: legacy.backend });
		first.saveSession({
			sessionId: "kc-1",
			token: "keychain-session-token",
			cwd: "/work/app",
			agentIdentity: "claude",
			role: "agent",
			state: "active",
			cliAttached: false,
			createdAt: 1_000,
			lastActivityAt: 1_000,
		});
		first.close();
		const key = legacy.value;
		expect(key).toBeDefined();

		const code = await runPrestart(
			isolatedSeams(dgHome, {
				env: { DG_HOME: dgHome, DG_KEY_SOURCE: "keychain", DG_PATH_FENCE: root },
				store: { env: { DG_KEY_SOURCE: "keychain" }, keychain: current.backend },
				hooks: { platform: "linux", env: { DG_KEY_SOURCE: "keychain" }, backends: () => ({ current: current.backend, legacy: legacy.backend }) },
			}),
		);

		expect(code).toBe(0);
		expect(current.value).toBe(key);
		expect(legacy.value).toBeUndefined();
		const reopened = await ChatStore.open(paths, { env: { DG_KEY_SOURCE: "keychain" }, keychain: current.backend });
		try {
			expect(reopened.loadSessions().find((session) => session.sessionId === "kc-1")?.token).toBe("keychain-session-token");
		} finally {
			reopened.close();
		}
	});
});

describe("runPrestart single-instance handling", () => {
	const recordOf = (other: DgPaths, overrides: Record<string, unknown> = {}) => ({
		pid: 4242,
		port: 47001,
		instanceId: "other-instance",
		home: other.legacyHome,
		stateDir: other.stateDir,
		version: "1.0.0",
		...overrides,
	});

	it("stops a live daemon of another home that no login unit manages and prints one line", async () => {
		const dgHome = homeDir("mine");
		const otherHome = homeDir("other");
		await buildLegacyHome("fresh", dgHome);
		const other = pathsOf(otherHome);
		const recordPath = join(root, "active-daemon.json");
		writeFileSync(recordPath, JSON.stringify(recordOf(other)));
		const stopped: string[] = [];
		const lines: string[] = [];

		const code = await runPrestart(
			isolatedSeams(dgHome, {
				single: {
					env: {},
					recordPath,
					isLive: async () => stopped.length === 0,
					stop: async (paths) => void stopped.push(paths.stateDir),
				},
				warn: (line) => lines.push(line),
			}),
		);

		expect(code).toBe(0);
		expect(stopped).toEqual([other.stateDir]);
		expect(lines).toEqual([`dg daemon: stopped the daemon of ${other.legacyHome} (pid 4242, port 47001) so only one runs`]);
	});

	it("leaves a daemon that a login unit manages running and warns with the Bun line", async () => {
		const dgHome = homeDir("mine-managed");
		const otherHome = homeDir("other-managed");
		await buildLegacyHome("fresh", dgHome);
		const other = pathsOf(otherHome);
		const recordPath = join(root, "active-daemon.json");
		writeFileSync(recordPath, JSON.stringify(recordOf(other)));
		const lines: string[] = [];

		const code = await runPrestart(
			isolatedSeams(dgHome, {
				single: {
					env: {},
					recordPath,
					isLive: async () => true,
					stop: async () => {
						throw new Error("must not fight the login unit");
					},
					autostart: inertAutostart(dgHome, { fileExists: () => true, readFile: () => `Environment="DG_HOME=${other.legacyHome}"` }),
				},
				warn: (line) => lines.push(line),
			}),
		);

		expect(code).toBe(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`the daemon of ${other.legacyHome} (pid 4242, port 47001) runs under a systemd login unit`);
	});
});

describe("runPrestart over a copy of a home", () => {
	it("runs twice with the same result", async () => {
		const first = homeDir("twice-a");
		const second = homeDir("twice-b");
		await buildLegacyHome("unmoved-jobs", first);
		cpSync(first, second, { recursive: true });

		await runPrestart(isolatedSeams(first));
		await runPrestart(isolatedSeams(first));
		await runPrestart(isolatedSeams(second));

		expect(snapshotOf(first)).toEqual(snapshotOf(second));
	});
});
