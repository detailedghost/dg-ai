import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SWEEP_MS = 500;
const owners = new Map<string, string>();

export function scratchDir(prefix: string): string {
	return freshTempDir(`${prefix}-test`);
}

export function freshTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
	owners.set(dir, Bun.main);
	return dir;
}

function remove(dir: string): void {
	owners.delete(dir);
	rmSync(dir, { recursive: true, force: true });
}

/** Removes the folders that one spec file made. */
export function removeScratchDirs(file = Bun.main): void {
	for (const [dir, owner] of [...owners]) if (owner === file) remove(dir);
}

/** Removes folders that earlier spec files left, for about `budgetMs`. */
export function sweepOtherFiles(budgetMs = SWEEP_MS, file = Bun.main): void {
	const deadline = performance.now() + budgetMs;
	for (const [dir, owner] of [...owners]) {
		if (performance.now() >= deadline) return;
		if (owner !== file) remove(dir);
	}
}

export function removeAllScratchDirs(): void {
	for (const dir of [...owners.keys()]) remove(dir);
}
