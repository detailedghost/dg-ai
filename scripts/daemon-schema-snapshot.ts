import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

type Step = { version: number; run: (db: Database) => void };
type SchemaModule = { SCHEMA_STEPS: Step[] };

const ROOT = join(import.meta.dir, "..");
const DEFAULT_SCHEMA = join(ROOT, "pkg", "common", "src", "node", "daemon-schema.ts");
const DATA_DIR = join(ROOT, "pkg", "common", "data");

type MasterRow = { type: string; name: string; sql: string };

function optionValue(name: string): string | undefined {
	const at = process.argv.indexOf(name);
	return at >= 0 ? process.argv[at + 1] : undefined;
}

export async function renderSnapshot(schemaPath: string): Promise<{ version: number; text: string }> {
	const { SCHEMA_STEPS } = (await import(resolve(schemaPath))) as SchemaModule;
	const db = new Database(":memory:", { strict: true });
	try {
		for (const step of SCHEMA_STEPS) {
			step.run(db);
			db.run(`PRAGMA user_version = ${step.version}`);
		}
		const rows = db
			.query("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name <> 'sqlite_sequence' ORDER BY rowid")
			.all() as MasterRow[];
		const version = SCHEMA_STEPS[SCHEMA_STEPS.length - 1].version;
		const statements = rows.map((row) => `${row.sql};\n`).join("");
		return { version, text: `${statements}PRAGMA user_version = ${version};\n` };
	} finally {
		db.close();
	}
}

if (import.meta.main) {
	const check = process.argv.includes("--check");
	const { version, text } = await renderSnapshot(optionValue("--schema") ?? DEFAULT_SCHEMA);
	const target = optionValue("--snapshot") ?? join(DATA_DIR, `daemon-schema-v${version}.sql`);
	if (check) {
		const current = existsSync(target) ? readFileSync(target, "utf8") : undefined;
		if (current !== text) {
			console.error(`stale schema snapshot: ${target}; run bun scripts/daemon-schema-snapshot.ts`);
			process.exit(1);
		}
		console.log("daemon schema snapshot up to date");
	} else {
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, text);
	}
}
