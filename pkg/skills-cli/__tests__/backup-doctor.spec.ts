import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dgDbPath, openDgDb, putMeta } from "@dg/dg-daemon/dgdb";
import { backupChecks } from "../src/backup/doctor";
import { createContext } from "../src/doctor/runner";
import { doctorWorld } from "./doctor-fixtures";

const RECIPIENT = `age1pq1${"q".repeat(60)}`;
const SECOND_RECIPIENT = `age1pq1${"p".repeat(60)}`;
const IDENTITY_TEXT = `AGE-SECRET-KEY-PQ-1${"Z".repeat(40)}`;

let world: ReturnType<typeof doctorWorld>;
let dgHome: string;

beforeEach(() => {
	world = doctorWorld();
	dgHome = join(world.home, ".dg");
	mkdirSync(dgHome, { recursive: true });
});

afterEach(() => world.cleanup());

function context(env: Record<string, string | undefined> = {}) {
	return createContext({ home: world.home, env: world.env({ DG_HOME: dgHome, ...env }) });
}

const check = (id: string) => {
	const found = backupChecks.find((item) => item.id === id);
	if (!found) throw new Error(`no backup check named ${id}`);
	return found;
};

function writeRecipients(...recipients: string[]): void {
	const ctx = context();
	mkdirSync(ctx.paths.configDir, { recursive: true });
	writeFileSync(join(ctx.paths.configDir, "age-recipients.txt"), recipients.join("\n") + "\n");
}

function withWrappedKey(): void {
	const ctx = context();
	const db = openDgDb(dgDbPath(ctx.paths));
	putMeta(db, "dek_wrapped", new Uint8Array([1, 2, 3]));
	db.close();
}

describe("backup doctor db-migration check", () => {
	test("reports the gate off, the home not live, no age and no identity on a bare home", async () => {
		const result = await check("db-migration").run(context());

		expect(result.status).toBe("info");
		expect(result.detail).toContain("db.migrate off");
		expect(result.detail).toContain("cred_live no");
		expect(result.detail).toContain("age not found");
		expect(result.detail).toContain("identity none");
	});

	test("reports the gate from the env var, from config.toml and the age version found", async () => {
		world.installTool("age", "1.4.0");
		const first = await check("db-migration").run(context({ DG_DB_MIGRATE: "1" }));
		expect(first.detail).toContain("db.migrate on");
		expect(first.detail).toContain("age 1.4.0");

		const ctx = context();
		mkdirSync(ctx.paths.configDir, { recursive: true });
		writeFileSync(ctx.paths.configTomlPath, "[db]\nmigrate = true\n");
		expect((await check("db-migration").run(context())).detail).toContain("db.migrate on");
		expect((await check("db-migration").run(context({ DG_DB_MIGRATE: "0" }))).detail).toContain("db.migrate off");
	});

	test("reports cred_live yes once dg.db holds the flag", async () => {
		const ctx = context();
		const db = openDgDb(dgDbPath(ctx.paths));
		db.run("INSERT INTO core_meta (key, value) VALUES ('cred_live', 1)");
		db.close();

		expect((await check("db-migration").run(context())).detail).toContain("cred_live yes");
	});

	test("warns, with a fix, when the gate is on and the home is not live and age is missing or too old", async () => {
		const missing = await check("db-migration").run(context({ DG_DB_MIGRATE: "1" }));
		expect(missing.status).toBe("warn");
		expect(missing.fix).toContain("age 1.4.0");

		world.installTool("age", "1.3.1");
		const old = await check("db-migration").run(context({ DG_DB_MIGRATE: "1" }));
		expect(old.status).toBe("warn");
		expect(old.detail).toContain("age 1.3.1");
	});

	test("takes age from DG_AGE_DIR before PATH", async () => {
		const dir = join(world.home, "age-dir");
		world.installTool("age", "1.4.1", dir);

		const result = await check("db-migration").run(context({ DG_AGE_DIR: dir }));

		expect(result.detail).toContain("age 1.4.1");
	});

	test("names where the identity is without reading it", async () => {
		const ctx = context();
		const file = join(ctx.paths.stateDir, "identity.agekey");
		mkdirSync(ctx.paths.stateDir, { recursive: true });
		writeFileSync(file, `${IDENTITY_TEXT}\n`, { mode: 0o000 });
		chmodSync(file, 0o000);
		const custom = join(world.home, "custom-identity");
		writeFileSync(custom, `${IDENTITY_TEXT}\n`, { mode: 0o644 });

		const fromFile = await check("db-migration").run(context());
		const fromEnv = await check("db-migration").run(context({ DG_AGE_IDENTITY: custom }));
		writeFileSync(join(ctx.paths.stateDir, "identity.in-keychain"), "marker\n");
		const fromKeychain = await check("db-migration").run(context());

		expect(fromFile.detail).toContain("identity file");
		expect(fromEnv.detail).toContain("identity DG_AGE_IDENTITY");
		expect(fromKeychain.detail).toContain("identity OS keychain");
		for (const result of [fromFile, fromEnv, fromKeychain]) {
			expect(JSON.stringify(result)).not.toContain(IDENTITY_TEXT);
			expect(JSON.stringify(result)).not.toContain("ZZZZ");
		}
	});

	test("turns an unreadable gate into a warning, not a crash", async () => {
		const result = await check("db-migration").run(context({ DG_DB_MIGRATE: "maybe" }));

		expect(result.status).toBe("warn");
		expect(result.detail).toContain("DG_DB_MIGRATE must be true or false");
	});
});

describe("backup doctor age-recipients check", () => {
	test("is ok when dg.db holds no data key yet", async () => {
		writeRecipients(RECIPIENT);

		expect((await check("age-recipients").run(context())).status).toBe("ok");
	});

	test("warns when dg.db holds a data key and the recipients file has one recipient", async () => {
		writeRecipients(RECIPIENT);
		withWrappedKey();

		const result = await check("age-recipients").run(context());

		expect(result.status).toBe("warn");
		expect(result.detail).toContain("one age recipient");
		expect(result.fix).toContain("age-recipients.txt");
		expect(result.fix).toContain("dg backup init");
	});

	test("is ok with a second recipient", async () => {
		writeRecipients(RECIPIENT, SECOND_RECIPIENT);
		withWrappedKey();

		expect((await check("age-recipients").run(context())).status).toBe("ok");
	});

	test("is ok with no recipients file, because age-key already says so", async () => {
		withWrappedKey();

		expect((await check("age-recipients").run(context())).status).toBe("ok");
	});
});
