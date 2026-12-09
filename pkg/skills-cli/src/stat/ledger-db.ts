import { Database } from "bun:sqlite";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import {
	applyConnectionPragmas,
	runMigrations,
	statePath,
} from "@dg/common/node";
import { SCHEMA_STEPS } from "./schema";

export type LedgerMode = "read" | "write";

export function ledgerPath(): string {
	return statePath("stat", "stat.db", { cwdScope: false });
}

export function openLedger(mode: "write", path?: string): Database;
export function openLedger(mode: "read", path?: string): Database | null;
export function openLedger(
	mode: LedgerMode,
	path: string = ledgerPath(),
): Database | null {
	if (mode === "read" && !existsSync(path)) return null;
	if (mode === "write") {
		writeFileSync(path, "", { mode: 0o600, flag: "a" });
		chmodSync(path, 0o600);
	}
	const db = new Database(path, { strict: true, create: mode === "write", readwrite: true });
	try {
		applyConnectionPragmas(db);
		runMigrations(db, SCHEMA_STEPS);
	} catch (err) {
		db.close(true);
		throw err;
	}
	return db;
}

export function withWrite<T>(db: Database, fn: () => T): T {
	return db.transaction(fn).immediate();
}
