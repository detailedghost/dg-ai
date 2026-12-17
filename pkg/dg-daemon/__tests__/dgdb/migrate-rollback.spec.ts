import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir, removeTempDirs } from "../../../common/__tests__/utils/temp-dirs";
import { dgDbPath } from "../../src/dgdb/db";
import { credLiveAt } from "../../src/dgdb/domains/cred";
import { migrateCredentials } from "../../src/dgdb/migrate/cred";
import { legacyHome, readThroughStore, userVersionOf } from "./migrate-home";

const RUNBOOK = readFileSync(join(import.meta.dir, "..", "..", "..", "..", "docs", "runbooks", "dg-db.md"), "utf8");

function runbookSql(target: "credentials.db" | "dg.db"): string {
	const match = new RegExp("```sql " + target.replace(".", "\\.") + "\\n([\\s\\S]*?)```").exec(RUNBOOK);
	if (!match) throw new Error(`the runbook has no sql block for ${target}`);
	return match[1] as string;
}

const savedAiState = process.env["AI_STATE_DIR"];
beforeEach(() => {
	process.env["AI_STATE_DIR"] = join(makeTempDir("dg-rollback-ai-"), "ai-state");
});
afterEach(() => {
	if (savedAiState === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = savedAiState;
	removeTempDirs();
});

function run(path: string, sql: string): void {
	const db = new Database(path);
	db.exec(sql);
	db.close();
}

describe("the manual rollback of the runbook", () => {
	it("gives back the credentials of the migration time from credentials.db", async () => {
		const home = await legacyHome();
		const before = await readThroughStore(home);
		await migrateCredentials(home.paths, home.seams());
		const live = await readThroughStore(home);
		expect(live).toEqual(before);

		run(home.paths.credentialsDbPath, runbookSql("credentials.db"));
		run(dgDbPath(home.paths), runbookSql("dg.db"));

		expect(credLiveAt(dgDbPath(home.paths))).toBe(false);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1);
		expect(await readThroughStore(home)).toEqual(before);
		const db = new Database(dgDbPath(home.paths), { readonly: true });
		expect(db.query("SELECT count(*) AS n FROM cred_credentials").get()).toEqual({ n: 0 });
		expect(db.query("SELECT count(*) AS n FROM cred_grants").get()).toEqual({ n: 0 });
		db.close();
	});

	it("loses a credential written after the cutover, as the runbook says", async () => {
		const home = await legacyHome();
		await migrateCredentials(home.paths, home.seams());
		const { CredentialStore } = await import("../../src/store/credentials-store");
		const store = await CredentialStore.open(home.paths, home.kek, home.seams().store);
		store.setCredential("svc/provider/after", "written-after-the-cutover");
		store.close();

		run(home.paths.credentialsDbPath, runbookSql("credentials.db"));
		run(dgDbPath(home.paths), runbookSql("dg.db"));

		expect((await readThroughStore(home)).credentials.map((item) => item.name)).not.toContain("svc/provider/after");
		expect(RUNBOOK).toContain("loses every credential and grant written after the move");
	});

	it("lets the next gated run move the credentials again", async () => {
		const home = await legacyHome();
		const before = await readThroughStore(home);
		await migrateCredentials(home.paths, home.seams());
		run(home.paths.credentialsDbPath, runbookSql("credentials.db"));
		run(dgDbPath(home.paths), runbookSql("dg.db"));

		expect(await migrateCredentials(home.paths, home.seams())).toBe("migrated");

		expect(await readThroughStore(home)).toEqual(before);
		expect(userVersionOf(home.paths.credentialsDbPath)).toBe(1001);
	});
});
