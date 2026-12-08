import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { statePath } from "@dg/common/node";
import { localDate } from "../src/spec/shared";
import { migrateChecklist } from "../src/stat/migrate-checklist";

let root: string;
let saved: string | undefined;
const NOW = Date.UTC(2026, 11, 8, 12);

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "stat-migrate-"));
	saved = process.env["AI_STATE_DIR"];
	process.env["AI_STATE_DIR"] = join(root, "state");
});
afterEach(() => {
	if (saved === undefined) delete process.env["AI_STATE_DIR"];
	else process.env["AI_STATE_DIR"] = saved;
	rmSync(root, { recursive: true, force: true });
});

function bucket(): string {
	const file = statePath("stat", "checklist.md", { cwd: root });
	mkdirSync(dirname(file), { recursive: true });
	return dirname(file);
}

describe("migrateChecklist", () => {
	test("renames checklist.md, deletes backups and keeps other files", () => {
		const dir = bucket();
		for (const name of ["checklist.md", "checklist.bak", "checklist.bak.1", "checklist-archive.md", "notes.txt"]) {
			writeFileSync(join(dir, name), name);
		}
		migrateChecklist(NOW, root);
		expect(readdirSync(dir).sort()).toEqual(
			[`checklist.migrated-${localDate(new Date(NOW))}.md`, "checklist-archive.md", "notes.txt"].sort(),
		);
	});

	test("a second migration on the same day keeps the first migrated file", () => {
		const dir = bucket();
		writeFileSync(join(dir, "checklist.md"), "first");
		migrateChecklist(NOW, root);
		writeFileSync(join(dir, "checklist.md"), "second");
		expect(() => migrateChecklist(NOW + 1, root)).not.toThrow();
		expect(readFileSync(join(dir, `checklist.migrated-${localDate(new Date(NOW))}.md`), "utf8")).toBe("first");
		expect(readFileSync(join(dir, `checklist.migrated-${localDate(new Date(NOW + 1))}-${NOW + 1}.md`), "utf8")).toBe("second");
	});

	test("does nothing when checklist.md is missing", () => {
		const dir = bucket();
		writeFileSync(join(dir, "notes.txt"), "x");
		migrateChecklist(NOW, root);
		expect(readdirSync(dir)).toEqual(["notes.txt"]);
		expect(existsSync(join(dir, "checklist.md"))).toBe(false);
	});
});
