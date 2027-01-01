import { AsyncLocalStorage } from "node:async_hooks";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "@dg/common/node";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export type FilePayload = { name: string; mimeType: string; buffer: Buffer };

export const inputPath = (cwd: string, file: string): string =>
	path.resolve(cwd, file);

export async function readInput(cwd: string, file: string): Promise<string> {
	const resolved = inputPath(cwd, file);
	const handle = Bun.file(resolved);
	if (!(await handle.exists())) throw new Error(`File not found: ${resolved}`);
	return handle.text();
}

export const DROPPED_WRITE_ERROR = "The reply of this verb was dropped, so it writes no file.";

type Journal = { open: boolean; kept: boolean; valid(): boolean; made: Set<string>; replaced: Map<string, string> };
const journals = new AsyncLocalStorage<Journal>();

/** Notes a file that the running verb is about to write, and keeps the old content of one that exists. */
function claim(file: string): void {
	const journal = journals.getStore();
	if (!journal) return;
	if (!journal.open || !journal.valid()) throw new Error(DROPPED_WRITE_ERROR);
	if (journal.kept || journal.made.has(file) || journal.replaced.has(file)) return;
	const existing = lstatSync(file, { throwIfNoEntry: false });
	if (!existing) return void journal.made.add(file);
	const backup = stagingPathFor(file);
	try {
		linkSync(file, backup);
	} catch {
		if (existing.isSymbolicLink()) symlinkSync(readlinkSync(file), backup);
		else copyFileSync(file, backup);
	}
	journal.replaced.set(file, backup);
}

export type WriteJournal = {
	run<T>(work: () => Promise<T>): Promise<T>;
	keep(): void;
	/** Deletes each file that the verb made, puts back each file that it replaced, and refuses a write that comes later. It returns the count and the files that it could not undo. */
	undo(): { undone: number; left: string[] };
};

export function trackWrites(valid: () => boolean = () => true): WriteJournal {
	const journal: Journal = { open: true, kept: false, valid, made: new Set(), replaced: new Map() };
	const forgetBackup = (backup: string): void => rmSync(path.dirname(backup), { recursive: true, force: true });
	return {
		run: (work) => journals.run(journal, work),
		keep() {
			journal.kept = true;
			for (const backup of journal.replaced.values()) forgetBackup(backup);
			journal.replaced.clear();
		},
		undo() {
			journal.open = false;
			const left: string[] = [];
			const attempt = (file: string, undo: () => void): void => {
				try {
					undo();
				} catch {
					left.push(file);
				}
			};
			for (const file of journal.made) attempt(file, () => rmSync(file, { force: true }));
			for (const [file, backup] of journal.replaced)
				attempt(file, () => {
					renameSync(backup, file);
					forgetBackup(backup);
				});
			return { undone: journal.made.size + journal.replaced.size - left.length, left };
		},
	};
}

const savedRecorders = new Set<Set<string>>();

export function noteSaved(file: string): void {
	for (const saved of savedRecorders) saved.add(file);
}

/** Collects the path of each file that pw saves until `stop`. */
export function recordSaved(): { files(): string[]; stop(): void } {
	const saved = new Set<string>();
	savedRecorders.add(saved);
	return { files: () => [...saved].filter((file) => existsSync(file)), stop: () => void savedRecorders.delete(saved) };
}

export function restrictFile(file: string): void {
	chmodSync(file, 0o600);
}

export function writePrivate(file: string, data: string): void {
	claim(file);
	writeFileAtomic(file, data, 0o600);
	noteSaved(file);
	restrictFile(file);
}

/** A 0700 staging dir beside the target, holding a file with the target's name. */
export function stagingPathFor(file: string): string {
	return path.join(
		mkdtempSync(path.join(path.dirname(file), ".pw-")),
		path.basename(file),
	);
}

/** Sets 0600 on a staged file, renames it over the target, and removes its staging dir. */
export function publishStaged(staging: string, file: string): void {
	try {
		claim(file);
		restrictFile(staging);
		renameSync(staging, file);
		noteSaved(file);
	} finally {
		rmSync(path.dirname(staging), { recursive: true, force: true });
	}
}

const leftovers = new Set<string>();

/** Tries again to delete each staged file that must not stay, and returns the ones that are still there. */
export function deleteLeftovers(): string[] {
	for (const staging of leftovers) {
		try {
			rmSync(path.dirname(staging), { recursive: true, force: true });
			leftovers.delete(staging);
		} catch {}
	}
	return [...leftovers];
}

/** Deletes a staged file that must not be saved. One that cannot be deleted stays on the list of `deleteLeftovers`. */
export function discardStaged(staging: string): void {
	leftovers.add(staging);
	deleteLeftovers();
}

/** Produces into a 0700 staging dir beside the target, then renames the 0600 result over it. */
export async function publishPrivate(
	file: string,
	produce: (staging: string) => Promise<unknown>,
): Promise<void> {
	const staging = stagingPathFor(file);
	try {
		await produce(staging);
	} catch (error) {
		discardStaged(staging);
		throw error;
	}
	publishStaged(staging, file);
}

export function ensurePrivateDir(dir: string): void {
	const firstCreated = mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (firstCreated === undefined) return;
	for (let current = dir; ; current = path.dirname(current)) {
		chmodSync(current, 0o700);
		if (current === firstCreated) return;
	}
}

export async function buildFilePayloads(
	files: readonly string[],
	cwd: string,
): Promise<FilePayload[]> {
	const payloads: FilePayload[] = [];
	for (const file of files) {
		const resolved = inputPath(cwd, file);
		let size: number;
		try {
			const stat = statSync(resolved);
			if (!stat.isFile()) throw new Error(`Not a file: ${resolved}`);
			size = stat.size;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT")
				throw new Error(`File not found: ${resolved}`);
			throw error;
		}
		if (size > MAX_UPLOAD_BYTES)
			throw new Error(`File ${resolved} is larger than 50 MB`);
		const handle = Bun.file(resolved);
		const mimeType = handle.type.split(";")[0] || "application/octet-stream";
		payloads.push({
			name: path.basename(resolved),
			mimeType,
			buffer: Buffer.from(await handle.arrayBuffer()),
		});
	}
	return payloads;
}
