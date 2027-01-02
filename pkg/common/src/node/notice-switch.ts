import { lstatSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { type DgPaths, resolveDgPaths } from "./dg-paths";
import { parseDgToml } from "./dg-toml";
import { type DesktopNotice, type NoticeResult, sendDesktopNotice } from "./notice";

const SWITCH_KEY = "plugins.notify.settings.enabled";
export const NOTICES_OFF_COMMAND = `dg config set ${SWITCH_KEY} false`;
export const NOTICES_ON_COMMAND = `dg config set ${SWITCH_KEY} true`;

function isAbsent(path: string): boolean {
	try {
		statSync(path);
		return false;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	for (let at = path; ; at = dirname(at)) {
		if (isBrokenLink(at)) throw Object.assign(new Error(`notify: ${at} is a broken link`), { code: "ENOENT" });
		if (dirname(at) === at) return true;
	}
}

function isBrokenLink(path: string): boolean {
	try {
		if (!lstatSync(path).isSymbolicLink()) return false;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
	try {
		statSync(path);
		return false;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
		throw error;
	}
}

export function noticesEnabled(
	env: Record<string, string | undefined> = process.env,
	paths: DgPaths = resolveDgPaths({ env }),
): boolean {
	const file = paths.configTomlPath;
	if (isAbsent(file)) return true;
	return parseDgToml(readFileSync(file, "utf8"), file).plugins.notify?.settings.enabled !== false;
}

export type AutomaticNoticeSeams = {
	env?: Record<string, string | undefined>;
	paths?: DgPaths;
	send?: (notice: DesktopNotice) => Promise<NoticeResult>;
};

function switchedOn(seams: AutomaticNoticeSeams): boolean {
	try {
		return noticesEnabled(seams.env, seams.paths);
	} catch {
		return false;
	}
}

/** Shows a notice that no person or skill asked for. An unreadable switch means off, and NODE_ENV=test shows nothing without a `send` seam. */
export async function sendAutomaticNotice(notice: DesktopNotice, seams: AutomaticNoticeSeams = {}): Promise<NoticeResult> {
	if ((seams.env ?? process.env).NODE_ENV === "test" && !seams.send) return "off";
	if (!switchedOn(seams)) return "off";
	return (seams.send ?? sendDesktopNotice)(notice);
}
