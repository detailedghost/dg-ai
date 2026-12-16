import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmitter } from "../native/tests/fixture-support";
import { DgDbForwardOnlyError, openDgDb } from "../pkg/dg-daemon/src/dgdb/db";

export const DGDB_FIXTURE_DIR = join(import.meta.dir, "..", "pkg", "common", "fixtures", "dgdb");

type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };

export function coreFixture(): string {
	const home = mkdtempSync(join(tmpdir(), "dgdb-fixtures-"));
	try {
		const db = openDgDb(join(home, "state", "dg.db"), () => 0);
		try {
			const master = db.query("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").all() as MasterRow[];
			const pragma = (name: string): unknown => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];
			const forwardOnly = new DgDbForwardOnlyError("cred", 2, 1);
			return `${JSON.stringify(
				{
					coreVersion: 1,
					master,
					pragmas: {
						journal_mode: pragma("journal_mode"),
						busy_timeout: pragma("busy_timeout"),
						synchronous: pragma("synchronous"),
						foreign_keys: pragma("foreign_keys"),
					},
					forwardOnly: [
						{
							domain: forwardOnly.domain,
							recorded: forwardOnly.recorded,
							supported: forwardOnly.supported,
							message: forwardOnly.message,
						},
					],
				},
				null,
				"\t",
			)}\n`;
		} finally {
			db.close();
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const check = process.argv.includes("--check");
	const at = process.argv.indexOf("--dir");
	const dir = at >= 0 ? (process.argv[at + 1] ?? DGDB_FIXTURE_DIR) : DGDB_FIXTURE_DIR;
	if (!existsSync(dir)) {
		if (check) {
			console.error("stale fixtures: dgdb (missing); run bun scripts/dgdb-fixtures.ts");
			process.exit(1);
		}
		mkdirSync(dir, { recursive: true });
	}
	const emitter = createEmitter(dir, check, (name) => name.endsWith(".json"));
	emitter.emit("core.json", coreFixture());
	emitter.finish("run bun scripts/dgdb-fixtures.ts");
	if (check) console.log("dgdb fixtures up to date");
}
