import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CURRENT_SCHEMA_VERSION } from "@dg/common/daemon-db";
import { writePidFileAtomic } from "@dg/common/node";
import { makeTempDir, removeTempDirs } from "../../common/__tests__/utils/temp-dirs";
import { dgDbPath } from "../src/dgdb/db";
import { credLiveAt } from "../src/dgdb/domains/cred";
import { type PrestartSeams, prestartStampPath, runPrestart } from "../src/prestart";
import { CredentialStore } from "../src/store/credentials-store";
import { listBackups } from "../src/dgdb/backup";
import { legacyHome, readThroughStore, treeDigest, userVersionOf, type MigrateHome } from "./dgdb/migrate-home";

const savedAiState = process.env["AI_STATE_DIR"];
beforeEach(() => {
	process.env["AI_STATE_DIR"] = join(makeTempDir("dg-prestart-ai-"), "ai-state");
});
afterEach(() => {
	if (savedAiState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedAiState;
	removeTempDirs();
});

const PREFIX = "dg daemon: dg.db migration ";

function seamsOf(home: MigrateHome, root: string, env: Record<string, string | undefined> = {}, extra: Partial<PrestartSeams> = {}): PrestartSeams {
	const dgHome = home.paths.legacyHome;
	return {
		paths: home.paths,
		env: { DG_HOME: dgHome, DG_KEY_SOURCE: "file", DG_DB_MIGRATE: "0", DG_PATH_FENCE: root, ...env },
		platform: "linux",
		store: home.seams().store,
		single: { env: { DG_PATH_FENCE: root }, recordPath: join(root, "active-daemon.json") },
		autostart: {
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
		},
		warn: (line) => void home.lines.push(line),
		...extra,
	};
}

const rootOf = (home: MigrateHome): string => home.paths.legacyHome;
const stamp = (home: MigrateHome): unknown => JSON.parse(readFileSync(prestartStampPath(home.paths), "utf8"));

describe("runPrestart and the credential move", () => {
	it("changes no store and prints no migration line when the gate is off", async () => {
		const home = await legacyHome();
		const before = treeDigest(home.paths.stateDir);

		expect(await runPrestart(seamsOf(home, rootOf(home)))).toBe(0);

		expect(existsSync(dgDbPath(home.paths))).toBe(false);
		expect(home.lines.filter((line) => line.includes("dg.db"))).toEqual([]);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
		expect(listBackups(home.paths)).toEqual([]);
		const after = treeDigest(home.paths.stateDir);
		for (const name of Object.keys(before)) if (name !== "daemon/daemon.db" && !name.endsWith("native-prestart.json")) expect([name, after[name]]).toEqual([name, before[name]]);
	});

	it("moves the credentials when no gate is set anywhere", async () => {
		const home = await legacyHome();

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
	});

	it("gives a fresh home a live store when no gate is set anywhere", async () => {
		const home = await legacyHome("fresh");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
	});

	it("moves nothing and prints no line when only [db] migrate = false is set", async () => {
		const home = await legacyHome();
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, "[db]\nmigrate = false\n");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(existsSync(dgDbPath(home.paths))).toBe(false);
		expect(home.lines.filter((line) => line.includes("dg.db"))).toEqual([]);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
	});

	it("skips with one line when the config.toml does not parse and no gate is set", async () => {
		const home = await legacyHome();
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, "[db]\nmigrate = \"yes\"\n");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(home.lines).toHaveLength(1);
		expect(home.lines[0]).toStartWith(PREFIX + "skipped: dg config: ");
		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it.skipIf(process.platform === "win32").each([
		["a link to itself", (file: string) => file],
		["a link to nothing", (file: string) => `${file}.missing`],
	])("skips with one line when the config.toml is %s and no gate is set", async (_name, target) => {
		const home = await legacyHome();
		mkdirSync(home.paths.configDir, { recursive: true });
		symlinkSync(target(home.paths.configTomlPath), home.paths.configTomlPath);

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(home.lines).toHaveLength(1);
		expect(home.lines[0]).toStartWith(PREFIX + "skipped: dg config: ");
		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it("moves the credentials when DG_DB_MIGRATE is 1, after the other stores, and writes its stamp", async () => {
		const home = await legacyHome();
		const view = await readThroughStore(home);

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }))).toBe(0);

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
		expect(await readThroughStore(home)).toEqual(view);
		expect(stamp(home)).toMatchObject({ schema: CURRENT_SCHEMA_VERSION });
		expect(home.lines.filter((line) => line.startsWith("dg daemon: dg.db has one age recipient"))).toHaveLength(1);
	});

	it("moves the credentials when config.toml says [db] migrate = true and the env var is unset", async () => {
		const home = await legacyHome();
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, "[db]\nmigrate = true\n");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: undefined }))).toBe(0);

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
	});

	it("lets DG_DB_MIGRATE=0 beat [db] migrate = true", async () => {
		const home = await legacyHome();
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(home.paths.configTomlPath, "[db]\nmigrate = true\n");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "0" }))).toBe(0);

		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it("skips with one line and exits 0 while a daemon holds the state folder", async () => {
		const home = await legacyHome();
		writePidFileAtomic(home.paths, { pid: process.pid, port: 1, instanceId: "i", versions: { package: "1.0.0", protocol: 1 } });

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }))).toBe(0);

		expect(home.lines).toEqual([PREFIX + `skipped: a daemon is running for this state folder (pid ${process.pid})`]);
		expect(existsSync(prestartStampPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
	});

	it("treats a DG_DB_MIGRATE that is not a boolean as off, with one line", async () => {
		const home = await legacyHome();

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "maybe" }))).toBe(0);

		expect(home.lines).toEqual([
			PREFIX + "skipped: dg config: DG_DB_MIGRATE must be true or false (or 1, 0, yes, no, on, off). Next: fix or unset DG_DB_MIGRATE.; credentials stay in credentials.db",
		]);
		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it("gives a fresh home a live store and a fenced stub that both accept a new credential", async () => {
		const home = await legacyHome("fresh");

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }))).toBe(0);

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
		const store = await CredentialStore.open(home.paths, home.kek, home.seams().store);
		store.setCredential("svc/provider/fresh", "fresh-value");
		expect(store.getCredential("svc/provider/fresh")?.value).toBe("fresh-value");
		store.close();
	});

	it("still exits 1 on a live home whose data key cannot be read", async () => {
		const home = await legacyHome();
		await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }));
		const seams = seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" });
		const lost = { read: async () => undefined, write: async () => "file" as const };

		await expect(runPrestart({ ...seams, store: { ...seams.store, credentials: { age: home.ops, identity: lost } } })).rejects.toThrow(
			"cannot open the dg.db data key: no age identity; run the install step first",
		);
	});

	it("leaves a migrated home as it is on the next run and prints no migration line", async () => {
		const home = await legacyHome();
		await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }));
		home.lines.length = 0;
		const digest = treeDigest(home.paths.stateDir);

		expect(await runPrestart(seamsOf(home, rootOf(home), { DG_DB_MIGRATE: "1" }))).toBe(0);

		expect(home.lines).toEqual([]);
		const after = treeDigest(home.paths.stateDir);
		for (const name of Object.keys(digest)) if (name !== "daemon/daemon.db" && !name.endsWith("native-prestart.json")) expect([name, after[name]]).toEqual([name, digest[name]]);
	});
});
