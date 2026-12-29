import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Unread ids to leave unread. `--new` skips whatever was already unread when watch started. The default prints that backlog. */
export function watchSkipIds(existingUnreadIds: readonly string[], onlyNew: boolean): ReadonlySet<string> | undefined {
	if (!onlyNew) return undefined;
	return new Set(existingUnreadIds);
}

export const WATCH_CUTOFF_ENV = "DG_PHONE_WATCH_CUTOFF";

const HANDED_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const HANDED_TOKEN = /^v2:([0-9a-f]{32})$/;

/** The unread ids that the native watch saw at its start. It names a file in the phone folder as `v2:<token>`. The value is removed from `env` so no child inherits it, and the file is deleted. A value or file of another form is ignored. */
export function takeWatchCutoff(env: Record<string, string | undefined> | undefined, phoneRoot: string): ReadonlySet<string> | undefined {
	const value = env?.[WATCH_CUTOFF_ENV];
	if (env) delete env[WATCH_CUTOFF_ENV];
	const token = value === undefined ? undefined : HANDED_TOKEN.exec(value)?.[1];
	if (token === undefined) return undefined;
	const path = join(phoneRoot, `watch-cutoff-${token}`);
	try {
		const ids = readFileSync(path, "utf8").split("\n").filter((line) => line !== "");
		return ids.every((id) => HANDED_ID.test(id)) ? new Set(ids) : undefined;
	} catch {
		return undefined;
	} finally {
		rmSync(path, { force: true });
	}
}
