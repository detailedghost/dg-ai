import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writePidFileAtomic } from "@dg/common/node";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { AgeError } from "../../src/dgdb/age";
import { listBackups, restoreBackup, verifyBackup } from "../../src/dgdb/backup";
import { dgDbPath } from "../../src/dgdb/db";
import { readRecipients, recipientsPath } from "../../src/dgdb/dek";
import { CRED_LIVE_KEY, CRED_MIGRATED_AT_KEY, credLiveAt } from "../../src/dgdb/domains/cred";
import { migrateCredentials, type MigrateCheckpoint } from "../../src/dgdb/migrate/cred";
import { openLegacyCredentials } from "../../src/store/credentials-store";
import { MIGRATE_CREDENTIALS } from "../fixtures/legacy-homes/homes";
import { fakeAge } from "./fake-age";
import { filesHolding, legacyHome, PLAINTEXTS, rawRows, readThroughStore, treeDigest, userVersionOf, type MigrateHome } from "./migrate-home";

const savedAiState = process.env["AI_STATE_DIR"];
beforeEach(() => {
	process.env["AI_STATE_DIR"] = join(makeTempDir("dg-migrate-ai-"), "ai-state");
});
afterEach(() => {
	if (savedAiState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedAiState;
	removeTempDirs();
});

const PREFIX = "dg daemon: dg.db migration ";
const FORWARD_ONLY =
	"database schema user_version 1001 is newer than this binary's supported version 1 — refusing to open a database written by a newer build";
const VERIFY_LINE = PREFIX + "stopped: the credentials copy did not verify; nothing was changed";
const oneRecipient = (home: MigrateHome): string =>
	`dg daemon: dg.db has one age recipient; add a recovery recipient to ${recipientsPath(home.paths)} and run dg backup init`;
const credentialsDb = (home: MigrateHome): string => home.paths.credentialsDbPath;

describe("migrateCredentials on a legacy home with 2 credentials and 1 grant", () => {
	it("moves every value, meta and grant hash so the store API reads the same, and fences the old file", async () => {
		const home = await legacyHome();
		const before = await readThroughStore(home);
		const rowsBefore = rawRows(credentialsDb(home), "credentials");
		const grantsBefore = rawRows(credentialsDb(home), "credential_grants");
		expect(before.credentials.map((item) => item.value)).toEqual([...MIGRATE_CREDENTIALS].map((item) => item.value).sort());
		expect(before.grantAccepted).toBe(true);

		const outcome = await migrateCredentials(home.paths, home.seams());

		expect(outcome).toBe("migrated");
		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(credentialsDb(home))).toBe(1001);
		expect(await readThroughStore(home)).toEqual(before);
		const db = new Database(dgDbPath(home.paths), { readonly: true });
		const moved = db.query("SELECT name, meta_json, created_at, updated_at FROM cred_credentials ORDER BY name").all();
		const grants = db.query("SELECT * FROM cred_grants ORDER BY prefix").all();
		const at = db.query("SELECT value, typeof(value) AS type FROM core_meta WHERE key = ?").get(CRED_MIGRATED_AT_KEY) as { value: number; type: string };
		const live = db.query("SELECT value, typeof(value) AS type FROM core_meta WHERE key = ?").get(CRED_LIVE_KEY);
		db.close();
		expect(moved).toEqual((rowsBefore as Array<Record<string, unknown>>).map(({ name, meta_json, created_at, updated_at }) => ({ name, meta_json, created_at, updated_at })));
		expect(grants).toEqual(grantsBefore);
		expect(at.type).toBe("integer");
		expect(at.value).toBeGreaterThan(Date.UTC(2026, 0, 1));
		expect(live).toEqual({ value: 1, type: "integer" });
	});

	it("keeps the old rows byte for byte in the fenced file", async () => {
		const home = await legacyHome();
		const rowsBefore = rawRows(credentialsDb(home), "credentials");
		await migrateCredentials(home.paths, home.seams());
		expect(rawRows(credentialsDb(home), "credentials")).toEqual(rowsBefore);
	});

	it("is refused by the credentials.db code with the forward-only text once fenced", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		await expect(openLegacyCredentials(home.paths, home.kek, home.seams().store)).rejects.toThrow(FORWARD_ONLY);
		expect(userVersionOf(credentialsDb(home))).toBe(1001);
	});

	it("writes a credentials backup that holds no plaintext and restores with the identity", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		const [backup, ...rest] = listBackups(home.paths);
		expect(rest).toEqual([]);
		expect(backup?.name).toBe("credentials");
		const bytes = readFileSync(backup!.file);
		expect(bytes.includes(Buffer.from("SQLite format 3"))).toBe(false);
		for (const text of PLAINTEXTS) expect(bytes.includes(Buffer.from(text))).toBe(false);
		await verifyBackup(home.run, backup!.file);
		const out = join(makeTempDir("dg-migrate-restore-"), "restored.db");
		await restoreBackup(home.run, home.paths, backup!.file, out, (await home.identity.read())!.identity);
		const restored = new Database(out, { readonly: true });
		expect(restored.query("SELECT count(*) AS n FROM credentials").get()).toEqual({ n: 2 });
		restored.close();
	});

	it("writes no plaintext value, no identity and no data key to any file or line", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		const identity = (await home.identity.read())!.identity;
		const db = new Database(dgDbPath(home.paths), { readonly: true });
		const dekId = (db.query("SELECT value FROM core_meta WHERE key = 'dek_id'").get() as { value: string }).value;
		db.close();
		for (const text of PLAINTEXTS) expect(filesHolding(home.paths.stateDir, text)).toEqual([]);
		const secrets = [...PLAINTEXTS, identity, dekId];
		for (const line of home.lines) for (const secret of secrets) expect(line.includes(secret)).toBe(false);
		expect(filesHolding(home.paths.configDir, identity)).toEqual([]);
	});

	it("prints one line about a recovery recipient when the recipients file has one", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		expect(home.lines).toEqual([oneRecipient(home)]);
	});

	it("prints no recovery line when the recipients file has a second recipient", async () => {
		const home = await legacyHome();
		const { ensureAgeKey } = await import("../../src/dgdb/dek");
		await ensureAgeKey(home.run, home.paths, home.identity);
		const extra = new TextDecoder().decode((await home.run("age-keygen", ["-pq"])).stdout).match(/age1pq1\w+/)![0];
		writeFileSync(recipientsPath(home.paths), readFileSync(recipientsPath(home.paths), "utf8") + extra + "\n");
		expect(readRecipients(recipientsPath(home.paths))).toHaveLength(2);

		expect(await migrateCredentials(home.paths, home.seams())).toBe("migrated");
		expect(home.lines).toEqual([]);
	});

	it("does nothing on a second run and prints no line", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		home.lines.length = 0;
		const digest = treeDigest(home.paths.stateDir);

		expect(await migrateCredentials(home.paths, home.seams())).toBe("live");

		expect(home.lines).toEqual([]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
	});

	it("fences an old file that has no fence on a live home and copies nothing", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		const db = new Database(credentialsDb(home));
		db.run("PRAGMA user_version = 1");
		db.close();
		const moved = rawRows(dgDbPath(home.paths), "cred_credentials");
		const backups = listBackups(home.paths).length;
		home.lines.length = 0;

		expect(await migrateCredentials(home.paths, home.seams())).toBe("fenced");

		expect(userVersionOf(credentialsDb(home))).toBe(1001);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual(moved);
		expect(listBackups(home.paths)).toHaveLength(backups);
		expect(home.lines).toEqual([oneRecipient(home)]);
	});

	it("gives a home with no credentials.db a live store and a fenced empty stub", async () => {
		const home = await legacyHome("fresh");
		expect(existsSync(credentialsDb(home))).toBe(false);

		expect(await migrateCredentials(home.paths, home.seams())).toBe("migrated");

		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(credentialsDb(home))).toBe(1001);
		expect(statSync(credentialsDb(home)).mode & 0o777).toBe(0o600);
		expect(listBackups(home.paths)).toEqual([]);
		const store = await (await import("../../src/store/credentials-store")).CredentialStore.open(home.paths, home.kek, home.seams().store);
		store.setCredential("svc/provider/new", "fresh-value");
		expect(store.getCredential("svc/provider/new")?.value).toBe("fresh-value");
		store.close();
	});
});

describe("migrateCredentials skips and stops", () => {
	it("skips with one line when age is not found and changes no file", async () => {
		const home = await legacyHome();
		const digest = treeDigest(home.paths.stateDir);
		const configDigest = treeDigest(home.paths.configDir);
		const noAge = async (): Promise<never> => {
			throw new AgeError("could not run age; install age 1.4.0 or later");
		};

		const outcome = await migrateCredentials(home.paths, home.seams({ store: { ...home.seams().store, credentials: { age: noAge, identity: home.identity } } }));

		expect(outcome).toBe("skipped");
		expect(home.lines).toEqual([PREFIX + "skipped: age 1.4.0 or later was not found; credentials stay in credentials.db"]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
		expect(treeDigest(home.paths.configDir)).toEqual(configDigest);
		expect((await readThroughStore(home)).credentials).toHaveLength(2);
	});

	it("skips the same way when age is older than 1.4.0", async () => {
		const home = await legacyHome();
		const digest = treeDigest(home.paths.stateDir);

		await migrateCredentials(home.paths, home.seams({ store: { ...home.seams().store, credentials: { age: fakeAge("v1.3.1"), identity: home.identity } } }));

		expect(home.lines).toEqual([PREFIX + "skipped: age 1.4.0 or later was not found; credentials stay in credentials.db"]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
	});

	it("skips when a recipient exists and its identity is missing", async () => {
		const home = await legacyHome();
		const recipient = new TextDecoder().decode((await home.run("age-keygen", ["-pq"])).stdout).match(/age1pq1\w+/)![0];
		mkdirSync(home.paths.configDir, { recursive: true });
		writeFileSync(recipientsPath(home.paths), recipient + "\n");
		const digest = treeDigest(home.paths.stateDir);

		expect(await migrateCredentials(home.paths, home.seams())).toBe("skipped");

		expect(home.lines).toEqual([
			PREFIX +
				"skipped: an age recipient exists but its identity is missing; restore it from your backup or set DG_AGE_IDENTITY; credentials stay in credentials.db",
		]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it("skips when a daemon holds the state folder, and the line names its pid", async () => {
		const home = await legacyHome();
		writePidFileAtomic(home.paths, { pid: 4242, port: 1, instanceId: "i", versions: { package: "1.0.0", protocol: 1 } });
		const digest = treeDigest(home.paths.stateDir);

		expect(await migrateCredentials(home.paths, home.seams({ pidAlive: (pid) => pid === 4242 }))).toBe("skipped");

		expect(home.lines).toEqual([PREFIX + "skipped: a daemon is running for this state folder (pid 4242)"]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
	});

	it("goes on when the pid file names a process that is gone", async () => {
		const home = await legacyHome();
		writePidFileAtomic(home.paths, { pid: 4242, port: 1, instanceId: "i", versions: { package: "1.0.0", protocol: 1 } });

		expect(await migrateCredentials(home.paths, home.seams({ pidAlive: () => false }))).toBe("migrated");
	});

	it("skips with the key text and changes nothing when the old data key does not resolve", async () => {
		const home = await legacyHome();
		writeFileSync(home.paths.keyPath, Buffer.alloc(32, 7), { mode: 0o600 });
		const reason = await openLegacyCredentials(home.paths, home.kek, home.seams().store).then(
			() => "",
			(error: Error) => error.message,
		);
		expect(reason).not.toBe("");
		const digest = treeDigest(home.paths.stateDir);

		expect(await migrateCredentials(home.paths, home.seams())).toBe("skipped");

		expect(home.lines).toEqual([PREFIX + `skipped: ${reason}; credentials stay in credentials.db`]);
		expect(treeDigest(home.paths.stateDir)).toEqual(digest);
		expect(existsSync(dgDbPath(home.paths))).toBe(false);
	});

	it("stops without a fence and leaves the home on credentials.db when the copy does not verify", async () => {
		const tamper: Record<string, string> = {
			meta: "UPDATE cred_credentials SET meta_json = '{}' WHERE name = 'legacy-api'",
			ciphertext: "UPDATE cred_credentials SET value_ciphertext = zeroblob(length(value_ciphertext)) WHERE name = 'legacy-api'",
			row: "DELETE FROM cred_grants",
		};
		for (const [name, sql] of Object.entries(tamper)) {
			const home = await legacyHome();
			const before = await readThroughStore(home);
			const checkpoint = (point: MigrateCheckpoint): void => {
				if (point !== "dgdb-committed") return;
				const db = new Database(dgDbPath(home.paths));
				db.run(sql);
				db.close();
			};

			const outcome = await migrateCredentials(home.paths, home.seams({ checkpoint }));

			expect([name, outcome]).toEqual([name, "stopped"]);
			expect(home.lines).toEqual([VERIFY_LINE]);
			expect(userVersionOf(credentialsDb(home))).toBe(1);
			expect(credLiveAt(dgDbPath(home.paths))).toBe(false);
			expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual([]);
			expect(rawRows(dgDbPath(home.paths), "cred_grants")).toEqual([]);
			const keys = new Database(dgDbPath(home.paths), { readonly: true }).query("SELECT key FROM core_meta WHERE key LIKE 'cred_%'").all();
			expect(keys).toEqual([]);
			expect(await readThroughStore(home)).toEqual(before);
		}
	});

	it("stops with one line and no fence when reading or sealing a row fails", async () => {
		const home = await legacyHome();
		const db = new Database(credentialsDb(home));
		db.run("UPDATE credentials SET value_tag = zeroblob(16) WHERE name = 'legacy-api'");
		db.close();

		expect(await migrateCredentials(home.paths, home.seams())).toBe("stopped");

		expect(home.lines).toHaveLength(1);
		expect(home.lines[0]).toStartWith(PREFIX + "stopped: ");
		expect(home.lines[0]).toEndWith("; credentials stay in credentials.db");
		expect(userVersionOf(credentialsDb(home))).toBe(1);
		expect(credLiveAt(dgDbPath(home.paths))).toBe(false);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual([]);
	});

	it("stays live and says so when the fence step fails, and the next run fences", async () => {
		const home = await legacyHome();
		const checkpoint = (point: MigrateCheckpoint): void => {
			if (point === "verified") throw new Error("disk full");
		};

		expect(await migrateCredentials(home.paths, home.seams({ checkpoint }))).toBe("migrated");

		expect(home.lines).toEqual([
			PREFIX + "finished, but credentials.db was not fenced: disk full; the next one-shot fences it",
			oneRecipient(home),
		]);
		expect(credLiveAt(dgDbPath(home.paths))).toBe(true);
		expect(userVersionOf(credentialsDb(home))).toBe(1);
		home.lines.length = 0;

		expect(await migrateCredentials(home.paths, home.seams())).toBe("fenced");
		expect(userVersionOf(credentialsDb(home))).toBe(1001);
	});

	it("reuses the credentials backup that an earlier attempt wrote in the same second", async () => {
		const home = await legacyHome();
		const sameSecond = () => new Date(Date.UTC(2026, 11, 16, 10, 0, 0));
		const seams = (extra = {}) => home.seams({ store: { ...home.seams().store, credentials: { age: home.run, identity: home.identity, now: sameSecond } }, ...extra });
		const failFirst = (point: MigrateCheckpoint): void => {
			if (point === "dgdb-written") throw new Error("power cut");
		};

		expect(await migrateCredentials(home.paths, seams({ checkpoint: failFirst }))).toBe("stopped");
		expect(await migrateCredentials(home.paths, seams())).toBe("migrated");

		expect(listBackups(home.paths)).toHaveLength(1);
	});

	it("lets one of two simultaneous runs migrate and the other find a live home", async () => {
		const home = await legacyHome();
		const before = await readThroughStore(home);

		const outcomes = await Promise.all([migrateCredentials(home.paths, home.seams()), migrateCredentials(home.paths, home.seams())]);

		expect([...outcomes].sort()).toEqual(["live", "migrated"]);
		expect(listBackups(home.paths)).toHaveLength(1);
		expect(await readThroughStore(home)).toEqual(before);
		expect(userVersionOf(credentialsDb(home))).toBe(1001);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toHaveLength(2);
	});

	it("copies again after a failed attempt and ends with no duplicate row", async () => {
		const home = await legacyHome();
		const failFirst = (point: MigrateCheckpoint): void => {
			if (point === "dgdb-written") throw new Error("power cut");
		};

		expect(await migrateCredentials(home.paths, home.seams({ checkpoint: failFirst }))).toBe("stopped");
		expect(credLiveAt(dgDbPath(home.paths))).toBe(false);
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toEqual([]);
		home.lines.length = 0;

		expect(await migrateCredentials(home.paths, home.seams())).toBe("migrated");
		expect(rawRows(dgDbPath(home.paths), "cred_credentials")).toHaveLength(2);
		expect(rawRows(dgDbPath(home.paths), "cred_grants")).toHaveLength(1);
	});

	it("replaces stale cred_ rows of a home that was never live", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		const db = new Database(dgDbPath(home.paths));
		db.run("DELETE FROM core_meta WHERE key IN ('cred_live', 'cred_migrated_at')");
		db.run("INSERT INTO cred_credentials (name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at) VALUES ('stale/row', x'00', zeroblob(12), zeroblob(16), '{}', 'x', 'x')");
		db.close();
		const reset = new Database(credentialsDb(home));
		reset.run("PRAGMA user_version = 1");
		reset.close();

		expect(await migrateCredentials(home.paths, home.seams())).toBe("migrated");

		const names = (rawRows(dgDbPath(home.paths), "cred_credentials") as Array<{ name: string }>).map((row) => row.name);
		expect(names).toEqual(MIGRATE_CREDENTIALS.map((item) => item.name).sort());
	});
});
