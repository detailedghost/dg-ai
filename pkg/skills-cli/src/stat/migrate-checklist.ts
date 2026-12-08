import { existsSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { statePath } from "@dg/common/node";
import { localDate } from "../spec/shared";

function ignoreMissing(run: () => void): void {
	try {
		run();
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

export function migrateChecklist(now: number, cwd?: string): void {
	const file = statePath("stat", "checklist.md", cwd ? { cwd } : {});
	const dir = dirname(file);
	const dated = join(dir, `checklist.migrated-${localDate(new Date(now))}.md`);
	const target = existsSync(dated) ? join(dir, `checklist.migrated-${localDate(new Date(now))}-${now}.md`) : dated;
	ignoreMissing(() => renameSync(file, target));
	let names: string[] = [];
	ignoreMissing(() => {
		names = readdirSync(dir);
	});
	for (const name of names) {
		if (name.startsWith("checklist.bak")) ignoreMissing(() => unlinkSync(join(dir, name)));
	}
}
