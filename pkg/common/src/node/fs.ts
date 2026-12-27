import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { dirname, posix, resolve, win32 } from "node:path";

function relativeUnder(root: string, target: string, platform: NodeJS.Platform): string | undefined {
	const path = platform === "win32" ? win32 : posix;
	const norm = (value: string) => {
		const resolved = path.resolve(value);
		return platform === "win32" ? resolved.toLowerCase() : resolved;
	};
	const rel = path.relative(norm(root), norm(target));
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : rel;
}

/** True when `dir` is `root` or lies under it, comparing case-insensitively on win32. */
export function withinRoot(root: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
	return relativeUnder(root, dir, platform) !== undefined;
}

/** True when `dir` lies strictly under `root`, comparing case-insensitively on win32. */
export function insideRoot(root: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
	const rel = relativeUnder(root, dir, platform);
	return rel !== undefined && rel !== "";
}

function realParentInsideRoot(root: string, target: string): boolean {
	let realRoot: string;
	let realParent: string;
	try {
		realRoot = realpathSync(root);
		realParent = realpathSync(dirname(target));
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
	return realParent === realRoot || insideRoot(realRoot, realParent);
}

/** Deletes `dir` only when it lies strictly inside `root`, also after links resolve; throws otherwise. */
export function removeInside(root: string, dir: string): void {
	const target = resolve(dir);
	if (!insideRoot(root, target) || !realParentInsideRoot(root, target)) {
		throw new Error(`refused to delete ${dir}: it is not inside ${root}`);
	}
	rmSync(target, { recursive: true, force: true });
}

export function ensurePrivateDir(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	chmodSync(path, 0o700);
}

export function writeFileAtomic(
	path: string,
	data: string | Buffer,
	mode?: number,
	rename: typeof renameSync = renameSync,
): void {
	const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
		if (mode !== undefined) chmodSync(tmp, mode);
		rename(tmp, path);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

/** The file a write should replace: the target of a symlink, the path itself when absent; a dangling link throws. */
export function writeTarget(path: string): string {
	try {
		return realpathSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	let link = false;
	try {
		link = lstatSync(path).isSymbolicLink();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (link)
		throw new Error(
			`${path} is a symlink to a missing file; fix the link and run the command again`,
		);
	return path;
}

/** The path with all symlinks resolved, or the path itself when it cannot be resolved. */
export function realpathOrSelf(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** Atomically replaces a file through its symlink, keeping the existing mode or using newMode for a new file. */
export function writeFilePreserving(
	path: string,
	data: string | Buffer,
	newMode: number,
): void {
	const target = writeTarget(path);
	const mode = existsSync(target) ? statSync(target).mode & 0o777 : newMode;
	writeFileAtomic(target, data, mode);
}

/** Copy-truncates so a writer holding the file open in append mode keeps logging to the same path. */
export function rotateLogIfLarge(logFile: string, maxBytes: number): void {
	if (!existsSync(logFile) || statSync(logFile).size <= maxBytes) return;
	copyFileSync(logFile, `${logFile}.1`);
	truncateSync(logFile, 0);
}
